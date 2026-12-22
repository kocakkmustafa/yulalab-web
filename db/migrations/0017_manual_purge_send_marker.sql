-- YL-061e: the manual purge_expired() follows the same rule and takes its locks in the same order as /api/purge.
--
-- Before this file purge_expired(false) did not know the send marker of 0015, so it deleted the row of a mail that was
-- leaving, together with its request, and it locked requests before mails (the route and the mail drain: mails first),
-- so it could deadlock with both. Two objects are REPLACED (same signature, columns, owner and rights; nobody gets a
-- new right) and nothing is deleted, updated or dropped by applying the file:
--   1. purge_due_schedule  A mail whose marker is younger than two minutes and that has no delivered_at is not due at
--      any finite clock (MAIL_LEAVING in src/server/leads.ts). A request falls due with the last of its own verification mails,
--      because the run leaves a request whose mail stays. One without purge_at (old rows only) is never due, as in the run.
--   2. purge_expired(dry_run, as_of)  First the advisory lock of the route's request step (one of the two at a time; each
--      single lock wait here ends after 5 s), then every due mail, then the requests. It counts what that one run did, so the dry run,
--      which reads the view, gives the same seven numbers. A mail is counted with its request when both go.
-- Limits are unchanged: 30 days, 180 days for leads, and created_at + open_request_max_days (90, the line marked below)
-- for a verified request nobody completed. That line must equal 0013 and VERIFIED_OPEN_REQUEST_MAX_DAYS; a test compares.
--
-- APPLY ORDER: ... 0014 -> 0015 -> 0016 -> 0017, then the site code. Settings and view-owner membership exactly as
-- 0013. Running it again is safe. Never run 0007, 0010, 0012 or 0013 after it: each puts an older function back.
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here:
-- psql needs --single-transaction, or each block commits alone and the view-owner membership is never given back.
-- Rollback (manual, a founder/ops step): run 0013 again, which puts its function and view back; no data changes. After
-- that do not run purge_expired(false) next to the route or while mails go out. Before a rollback of 0015 (it drops the
-- marker column the view reads) this one comes first.

DO $mig$
DECLARE
    target_schema text := current_schema();
    owner_name text := current_user;
    open_request_max_days int := 90; -- THE ceiling in days; keep equal to VERIFIED_OPEN_REQUEST_MAX_DAYS
    count_role text := nullif(current_setting('yulalab.count_role', true), '');
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    intake_role text := nullif(current_setting('yulalab.intake_role', true), '');
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe manual-purge target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '5s', true);
    IF count_role IS NULL OR purge_role IS NULL OR view_owner IS NULL OR intake_role IS NULL OR mail_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.intake_role, mail_role, purge_role, count_role and view_owner_role must be set';
    END IF;
    IF to_regrole(quote_ident(intake_role)) IS NULL OR to_regrole(quote_ident(mail_role)) IS NULL
       OR to_regrole(quote_ident(count_role)) IS NULL OR to_regrole(quote_ident(purge_role)) IS NULL
       OR to_regrole(quote_ident(view_owner)) IS NULL THEN
        RAISE EXCEPTION 'a role named in the settings does not exist';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_class c
         WHERE c.oid = to_regclass(format('%I.purge_due_schedule', target_schema))
           AND c.relowner = to_regrole(quote_ident(view_owner))
           AND obj_description(c.oid, 'pg_class') ~ '^yulalab:migration=(0013|0017):'
    ) THEN
        RAISE EXCEPTION 'apply 0013 (with this view owner) before 0017';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = to_regclass(format('%I.event_outbox', target_schema))
           AND attname = 'send_started_at' AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'apply 0015 before 0017';
    END IF;
    -- The replaced function keeps its rights, so it must already be the purge role's; no other role gets it here.
    IF NOT has_function_privilege(purge_role, format('%I.purge_expired(boolean, timestamptz)', target_schema), 'EXECUTE') THEN
        RAISE EXCEPTION 'yulalab.purge_role does not name the purge role of 0013 (no EXECUTE on purge_expired)';
    END IF;

    -- The right to SET ROLE to the view owner is taken for this transaction only (see 0010 for the set-up).
    IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = to_regrole(quote_ident(view_owner))) THEN
        RAISE EXCEPTION 'the view owner must not be a member of any other role';
    END IF;
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0017', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);

    EXECUTE format($view$
CREATE OR REPLACE VIEW %1$I.purge_due_schedule WITH (security_barrier = true) AS
WITH mail AS (
    SELECT o.event_type, o.aggregate_id,
           CASE WHEN o.delivered_at IS NULL AND o.send_started_at > now() - interval '2 minutes'
                THEN 'infinity'::timestamptz ELSE o.purge_at END AS due_from
      FROM %1$I.event_outbox AS o
), request AS (
    SELECT r.id, r.verification_state, r.purge_at, m.first_due,
           CASE WHEN r.verification_sent_at IS NULL THEN r.verification_queue_expires_at
                ELSE r.verification_expires_at END AS window_end,
           -- greatest() skips a NULL: no ceiling for this row, or no mail.
           CASE WHEN r.purge_at IS NOT NULL THEN greatest(r.purge_at, m.last_due,
                CASE WHEN r.verification_state = 'verified' AND r.completed_at IS NULL
                     THEN r.created_at + interval '1 day' * %2$s END) END AS gone_from
      FROM %1$I.data_requests AS r
      LEFT JOIN (SELECT aggregate_id, min(due_from) AS first_due, max(due_from) AS last_due
                   FROM mail WHERE event_type = 'data_request_verification' GROUP BY aggregate_id) AS m
        ON m.aggregate_id = r.id
)
SELECT 'attributions'::text AS target, a.purge_at AS due_from, NULL::timestamptz AS due_until
  FROM %1$I.attributions AS a
UNION ALL
SELECT 'leads'::text, l.retention_until, NULL::timestamptz
  FROM %1$I.leads AS l
UNION ALL
SELECT 'data_requests_expired'::text,
       least(request.window_end,
             CASE WHEN request.purge_at IS NOT NULL THEN greatest(request.purge_at, request.first_due) END),
       NULL::timestamptz
  FROM request
 WHERE request.verification_state = 'pending' AND request.first_due < 'infinity'
UNION ALL
SELECT 'data_requests_deleted'::text, request.gone_from, NULL::timestamptz
  FROM request
UNION ALL
SELECT 'event_outbox'::text, mail.due_from, request.gone_from
  FROM mail
  LEFT JOIN request ON mail.event_type = 'data_request_verification' AND request.id = mail.aggregate_id
UNION ALL
SELECT 'request_gate_buckets'::text, b.expires_at, NULL::timestamptz
  FROM %1$I.request_gate_buckets AS b
UNION ALL
SELECT 'request_gate_salts'::text, ((s.day + 2)::timestamp AT TIME ZONE 'UTC'), NULL::timestamptz
  FROM %1$I.request_gate_salts AS s
$view$, target_schema, open_request_max_days);
    EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, 'yulalab:migration=0017:purge-due-schedule');

    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    EXECUTE format($fn$
CREATE OR REPLACE FUNCTION %1$I.purge_expired(
    dry_run boolean DEFAULT true,
    as_of timestamptz DEFAULT now()
) RETURNS TABLE (target text, affected bigint)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
    n_attributions bigint := 0;
    n_leads bigint := 0;
    n_expired bigint := 0;
    n_deleted bigint := 0;
    n_outbox bigint := 0;
    n_buckets bigint := 0;
    n_salts bigint := 0;
    mailed uuid[];  -- requests whose verification mail this run deleted
    removed_ids uuid[];
BEGIN
    IF dry_run IS NULL OR as_of IS NULL THEN
        RAISE EXCEPTION 'purge_expired arguments must not be null';
    END IF;
    IF NOT dry_run AND as_of > now() + interval '5 minutes' THEN
        RAISE EXCEPTION 'purge_expired: as_of must not be in the future for a real run (dry_run => false)';
    END IF;
    PERFORM set_config('lock_timeout', '5s', true);

    IF dry_run THEN
        RETURN QUERY
        SELECT t.name,
               (SELECT count(*)
                  FROM %1$I.purge_due_schedule AS d
                 WHERE d.target = t.name
                   AND d.due_from <= as_of
                   AND (d.due_until IS NULL OR as_of < d.due_until))
          FROM (VALUES ('attributions'::text), ('leads'), ('data_requests_expired'), ('data_requests_deleted'),
                       ('event_outbox'), ('request_gate_buckets'), ('request_gate_salts')) AS t(name);
        RETURN;
    END IF;

    -- The same key as purgeDataRequestResidue(), before any row is locked.
    PERFORM pg_advisory_xact_lock(hashtextextended('yulalab:purge-data-requests', 0));

    WITH removed AS (
        DELETE FROM %1$I.attributions WHERE purge_at <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_attributions FROM removed;

    WITH removed AS (
        DELETE FROM %1$I.leads WHERE retention_until <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_leads FROM removed;

    -- 1) Every due mail, before any request is locked. A row the drain holds is waited for, and its condition is
    --    checked again on the version the drain leaves behind.
    WITH removed AS (
        DELETE FROM %1$I.event_outbox AS outbox
         WHERE outbox.purge_at <= as_of
           AND NOT coalesce(outbox.delivered_at IS NULL AND outbox.send_started_at > now() - interval '2 minutes', false)
     RETURNING outbox.event_type, outbox.aggregate_id
    )
    SELECT count(*), coalesce(array_agg(aggregate_id) FILTER (WHERE event_type = 'data_request_verification'), '{}')
      INTO n_outbox, mailed FROM removed;

    -- 2) Expire a pending request whose window closed or that goes in step 3, unless its mail is leaving
    --    (the site queues one verification mail per request).
    WITH updated AS (
        UPDATE %1$I.data_requests AS request
           SET verification_state = 'expired', verification_token_hash = NULL
         WHERE request.verification_state = 'pending'
           AND (CASE WHEN request.verification_sent_at IS NULL THEN request.verification_queue_expires_at
                     ELSE request.verification_expires_at END <= as_of
                OR (request.purge_at <= as_of AND request.id = ANY (mailed)))
           AND (request.id = ANY (mailed) OR EXISTS (
                SELECT 1 FROM %1$I.event_outbox AS outbox
                 WHERE outbox.event_type = 'data_request_verification' AND outbox.aggregate_id = request.id
                   AND NOT coalesce(outbox.delivered_at IS NULL AND outbox.send_started_at > now() - interval '2 minutes', false)))
     RETURNING 1
    )
    SELECT count(*) INTO n_expired FROM updated;

    -- 3) Delete due requests that have no verification mail left, EXCEPT one that is verified, not completed yet and
    --    still inside the ceiling (WEB-206).
    WITH removed AS (
        DELETE FROM %1$I.data_requests AS request
         WHERE request.purge_at <= as_of
           AND NOT (request.verification_state = 'verified' AND request.completed_at IS NULL
                    AND request.created_at + interval '1 day' * %2$s > as_of)
           AND NOT EXISTS (
                SELECT 1 FROM %1$I.event_outbox AS outbox
                 WHERE outbox.event_type = 'data_request_verification' AND outbox.aggregate_id = request.id)
     RETURNING request.id
    )
    SELECT count(*), coalesce(array_agg(id), '{}') INTO n_deleted, removed_ids FROM removed;
    n_outbox := n_outbox - (SELECT count(*) FROM unnest(mailed) AS gone(id) WHERE gone.id = ANY (removed_ids));

    WITH removed AS (
        DELETE FROM %1$I.request_gate_buckets WHERE expires_at <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_buckets FROM removed;

    WITH removed AS (
        DELETE FROM %1$I.request_gate_salts
         WHERE day < (as_of AT TIME ZONE 'UTC')::date - 1 RETURNING 1
    )
    SELECT count(*) INTO n_salts FROM removed;

    RETURN QUERY VALUES
        ('attributions'::text, n_attributions),
        ('leads'::text, n_leads),
        ('data_requests_expired'::text, n_expired),
        ('data_requests_deleted'::text, n_deleted),
        ('event_outbox'::text, n_outbox),
        ('request_gate_buckets'::text, n_buckets),
        ('request_gate_salts'::text, n_salts);
END
$body$
$fn$, target_schema, open_request_max_days);
    EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema,
                   'yulalab:migration=0017:purge-expired-send-marker');
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (same checks as 0013).
DO $$
DECLARE
    target_schema text := current_schema();
    purge_role text := current_setting('yulalab.purge_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    schedule_oid oid := format('%I.purge_due_schedule', current_schema())::regclass;
BEGIN
    IF (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = schedule_oid) <> view_owner
       OR pg_relation_is_updatable(schedule_oid, false) <> 0
       OR NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = schedule_oid AND c.reloptions @> ARRAY['security_barrier=true']::text[])
       OR EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = schedule_oid AND c.reloptions::text ~ 'security_invoker=(true|on)') THEN
        RAISE EXCEPTION 'purge schedule view ownership or options check failed';
    END IF;
    IF NOT has_table_privilege(purge_role, schedule_oid, 'SELECT')
       OR has_table_privilege(current_setting('yulalab.count_role'), schedule_oid, 'SELECT')
       OR has_table_privilege(current_setting('yulalab.intake_role'), schedule_oid, 'SELECT')
       OR has_table_privilege(current_setting('yulalab.mail_role'), schedule_oid, 'SELECT') THEN
        RAISE EXCEPTION 'purge schedule view privilege boundary check failed';
    END IF;
    IF has_schema_privilege(view_owner, target_schema, 'CREATE') THEN
        RAISE EXCEPTION 'the view owner must not hold CREATE on the schema';
    END IF;
    IF pg_has_role(current_user, view_owner, 'USAGE') THEN
        RAISE EXCEPTION 'the migration role must not inherit the view owner''s rights (GRANT ... WITH INHERIT FALSE)';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc proc
         WHERE proc.pronamespace = quote_ident(target_schema)::regnamespace
           AND proc.proname = 'purge_expired'
           AND (
               proc.prosecdef
               OR proc.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[]
               OR NOT has_function_privilege(purge_role, proc.oid, 'EXECUTE')
               OR EXISTS (
                   SELECT 1 FROM aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) acl
                    WHERE acl.privilege_type = 'EXECUTE'
                      AND acl.grantee NOT IN (proc.proowner, to_regrole(quote_ident(purge_role))) -- 0 is PUBLIC
               )
           )
    ) THEN
        RAISE EXCEPTION 'purge_expired function boundary check failed';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0017', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0017', 'off', true);
    END IF;
END
$$;
