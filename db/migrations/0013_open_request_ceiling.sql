-- WEB-206 (founder decision WEB-205): a retention ceiling for a data request that is verified but never completed.
--
-- 0012 keeps a verified request with completed_at IS NULL for as long as nobody completes it. This file puts a
-- ceiling on that: such a request is kept until created_at + open_request_max_days (90, the line marked below) and
-- is deleted like any other request once purge_at has passed AND the ceiling is reached. The TypeScript constant
-- VERIFIED_OPEN_REQUEST_MAX_DAYS (src/server/data-requests.ts) must carry the same number; a test compares them.
--
--   1. purge_due_schedule  REPLACED (CREATE OR REPLACE, same columns, owner and grants as 0012): the
--      'data_requests_deleted' due date of an open verified request is greatest(purge_at, created_at + ceiling)
--      instead of "never"; the verification outbox row of such a request is counted with the request from that
--      moment on (before it, as an outbox row of its own, as in 0012).
--   2. purge_expired(dry_run, as_of)  REPLACED (CREATE OR REPLACE, same signature, same ACL: purge role only). The
--      only change from 0012 is the delete step: an open verified request is protected only while
--      created_at + ceiling > as_of. The dry run counts from the same view, so it matches the real run.
--
-- What this file does NOT do: it deletes nothing at apply time, updates nothing, drops nothing, changes no grant.
-- It needs 0012 (the "open" notion and the view shape come from it).
--
-- Settings, view-owner membership, lock timeout and postflight: exactly as 0012 (five yulalab.* settings; the
-- migration role takes SET-without-INHERIT on the view owner for this transaction only and gives it back).
--
-- APPLY ORDER: ... 0010 -> 0011 -> 0012 -> 0013. After 0013 do NOT re-run 0007, 0010 or 0012: they would put a
-- purge function back that has no ceiling (0012: keeps an open request forever). Re-running 0013 itself is safe.
-- Changing the number: edit the open_request_max_days line below and in the TypeScript constant, apply 0013 again.
--
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here.
--
-- Rollback (manual, a founder/ops step; nothing in the code does it): re-run 0012 (it puts back the function and
-- view without the ceiling). Nothing was changed in the data.

DO $$
DECLARE
    target_schema text := current_schema();
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe open-request-ceiling target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
END
$$;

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
    IF count_role IS NULL OR purge_role IS NULL OR view_owner IS NULL OR intake_role IS NULL OR mail_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.intake_role, mail_role, purge_role, count_role and view_owner_role must be set';
    END IF;
    IF to_regrole(intake_role) IS NULL OR to_regrole(mail_role) IS NULL
       OR to_regrole(count_role) IS NULL OR to_regrole(purge_role) IS NULL OR to_regrole(view_owner) IS NULL THEN
        RAISE EXCEPTION 'a role named in the settings does not exist';
    END IF;
    IF open_request_max_days IS NULL OR open_request_max_days < 31 THEN
        RAISE EXCEPTION 'the open-request ceiling must be at least 31 days (longer than the 30-day request retention)';
    END IF;
    IF to_regclass(format('%I.purge_due_schedule', target_schema)) IS NULL
       OR to_regprocedure(format('%I.purge_expired(boolean, timestamptz)', target_schema)) IS NULL
       OR NOT EXISTS (
            SELECT 1 FROM pg_class c
             WHERE c.oid = to_regclass(format('%I.purge_due_schedule', target_schema))
               AND c.relowner = view_owner::regrole
       )
       OR NOT EXISTS (
            SELECT 1 FROM pg_attribute a
             WHERE a.attrelid = format('%I.data_requests', target_schema)::regclass
               AND a.attname = 'assigned_to' AND NOT a.attisdropped
       ) THEN
        RAISE EXCEPTION 'apply 0012 (with this view owner) before 0013';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_class c
         WHERE c.oid = format('%I.data_requests', target_schema)::regclass AND c.relowner = owner_name::regrole
    ) THEN
        RAISE EXCEPTION 'apply this file as the owner of %.data_requests', target_schema;
    END IF;

    PERFORM set_config('lock_timeout', '5s', true);

    -- The right to SET ROLE to the view owner is taken for this transaction only (see 0010 for the set-up).
    IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = view_owner::regrole) THEN
        RAISE EXCEPTION 'the view owner must not be a member of any other role';
    END IF;
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0013', 'on', true);
    END IF;

    -- 1. the schedule view (the view owner may create it only while this file runs).
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);

    EXECUTE format($view$
CREATE OR REPLACE VIEW %1$I.purge_due_schedule WITH (security_barrier = true) AS
SELECT 'attributions'::text AS target, a.purge_at AS due_from, NULL::timestamptz AS due_until
  FROM %1$I.attributions AS a
UNION ALL
SELECT 'leads'::text, l.retention_until, NULL::timestamptz
  FROM %1$I.leads AS l
UNION ALL
SELECT 'data_requests_expired'::text,
       least(r.purge_at,
             CASE WHEN r.verification_sent_at IS NULL THEN r.verification_queue_expires_at
                  ELSE r.verification_expires_at END),
       NULL::timestamptz
  FROM %1$I.data_requests AS r
 WHERE r.verification_state = 'pending'
   AND EXISTS (
        SELECT 1 FROM %1$I.event_outbox AS o
         WHERE o.event_type = 'data_request_verification' AND o.aggregate_id = r.id
   )
UNION ALL
SELECT 'data_requests_deleted'::text,
       CASE WHEN r.verification_state = 'verified' AND r.completed_at IS NULL
            THEN greatest(r.purge_at, r.created_at + interval '1 day' * %2$s)
            ELSE r.purge_at END,
       NULL::timestamptz
  FROM %1$I.data_requests AS r
UNION ALL
SELECT 'event_outbox'::text, o.purge_at,
       CASE WHEN o.event_type = 'data_request_verification'
            THEN (SELECT CASE WHEN r.verification_state = 'verified' AND r.completed_at IS NULL
                              THEN greatest(r.purge_at, r.created_at + interval '1 day' * %2$s)
                              ELSE r.purge_at END
                    FROM %1$I.data_requests AS r
                   WHERE r.id = o.aggregate_id)
       END
  FROM %1$I.event_outbox AS o
UNION ALL
SELECT 'request_gate_buckets'::text, b.expires_at, NULL::timestamptz
  FROM %1$I.request_gate_buckets AS b
UNION ALL
SELECT 'request_gate_salts'::text, ((s.day + 2)::timestamp AT TIME ZONE 'UTC'), NULL::timestamptz
  FROM %1$I.request_gate_salts AS s
$view$, target_schema, open_request_max_days);
    EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, 'yulalab:migration=0013:purge-due-schedule');

    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    -- 2. the purge function: 0012's body, with the ceiling in the delete step.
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

    WITH removed AS (
        DELETE FROM %1$I.attributions WHERE purge_at <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_attributions FROM removed;

    WITH removed AS (
        DELETE FROM %1$I.leads WHERE retention_until <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_leads FROM removed;

    -- 1) expire pending requests whose window closed (unchanged from 0010).
    WITH due AS (
        SELECT DISTINCT request.id
          FROM %1$I.event_outbox AS outbox
          JOIN %1$I.data_requests AS request ON request.id = outbox.aggregate_id
         WHERE outbox.event_type = 'data_request_verification'
           AND (
                request.purge_at <= as_of
                OR (request.verification_state = 'pending' AND request.verification_sent_at IS NULL
                    AND request.verification_queue_expires_at <= as_of)
                OR (request.verification_state = 'pending' AND request.verification_sent_at IS NOT NULL
                    AND request.verification_expires_at <= as_of)
           )
    ), updated AS (
        UPDATE %1$I.data_requests AS request
           SET verification_state = 'expired', verification_token_hash = NULL
          FROM due
         WHERE request.id = due.id AND request.verification_state = 'pending'
     RETURNING request.id
    )
    SELECT count(*) INTO n_expired FROM updated;

    -- 2) delete requests past purge_at together with their verification outbox rows, EXCEPT a request that is
    --    verified, not completed yet and still inside the ceiling (WEB-206): it stays until it is completed or
    --    the ceiling is reached.
    WITH due AS (
        SELECT request.id FROM %1$I.data_requests AS request
         WHERE request.purge_at <= as_of
           AND NOT (request.verification_state = 'verified' AND request.completed_at IS NULL
                    AND request.created_at + interval '1 day' * %2$s > as_of)
    ), gone_outbox AS (
        DELETE FROM %1$I.event_outbox AS outbox
         WHERE outbox.event_type = 'data_request_verification'
           AND outbox.aggregate_id IN (SELECT id FROM due)
     RETURNING 1
    ), gone_requests AS (
        DELETE FROM %1$I.data_requests AS request
         WHERE request.id IN (SELECT id FROM due)
     RETURNING 1
    )
    SELECT count(*) INTO n_deleted FROM gone_requests;

    WITH removed AS (
        DELETE FROM %1$I.event_outbox WHERE purge_at <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_outbox FROM removed;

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

    EXECUTE format('REVOKE ALL ON FUNCTION %I.purge_expired(boolean, timestamptz) FROM PUBLIC', target_schema);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.purge_expired(boolean, timestamptz) TO %I', target_schema, purge_role);
    EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema,
                   'yulalab:migration=0013:purge-expired-open-request-ceiling');
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (same checks as 0012).
DO $$
DECLARE
    target_schema text := current_schema();
    count_role text := current_setting('yulalab.count_role');
    purge_role text := current_setting('yulalab.purge_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    mail_role text := current_setting('yulalab.mail_role');
    intake_role text := current_setting('yulalab.intake_role');
    schedule_oid oid := format('%I.purge_due_schedule', current_schema())::regclass;
BEGIN
    IF (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = schedule_oid) <> view_owner
       OR pg_relation_is_updatable(schedule_oid, false) <> 0
       OR NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = schedule_oid AND c.reloptions @> ARRAY['security_barrier=true']::text[])
       OR EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = schedule_oid AND c.reloptions::text ~ 'security_invoker=(true|on)') THEN
        RAISE EXCEPTION 'purge schedule view ownership or options check failed';
    END IF;
    IF NOT has_table_privilege(purge_role, schedule_oid, 'SELECT')
       OR has_table_privilege(count_role, schedule_oid, 'SELECT')
       OR has_table_privilege(intake_role, schedule_oid, 'SELECT')
       OR has_table_privilege(mail_role, schedule_oid, 'SELECT') THEN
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
         WHERE proc.pronamespace = target_schema::regnamespace
           AND proc.proname = 'purge_expired'
           AND (
               proc.prosecdef
               OR proc.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[]
               OR NOT has_function_privilege(purge_role, proc.oid, 'EXECUTE')
               OR EXISTS (
                   SELECT 1
                     FROM aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) acl
                     JOIN pg_roles role ON role.oid = acl.grantee
                    WHERE acl.grantee <> proc.proowner
                      AND acl.privilege_type = 'EXECUTE'
                      AND role.rolname <> purge_role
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
    IF current_setting('yulalab.took_membership_0013', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0013', 'off', true);
    END IF;
END
$$;
