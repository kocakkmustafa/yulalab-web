-- WEB-064: the life cycle of a data request. Three additive changes and one forward fix of the purge.
--
--   1. data_requests.assigned_to  NEW column, NULL. The internal id of the person who owns the request
--      (a short token such as 'staff-1'; the CHECK refuses anything with an '@' or a space, so an address or a
--      name cannot be stored by mistake). It is NOT personal data of the requester. completed_at already exists
--      (0002; only 'verified' rows may carry it); the server function completeDataRequest writes both.
--   2. event_outbox.event_type  gains 'data_request_staff_notice' (the CHECK is rewritten with the three old
--      values and the new one; every existing row still satisfies it). A verified request queues exactly one such
--      row (a partial unique index makes "once" a property of the table). The mail drain only claims the types
--      it has a template for, so this row waits in the queue (counted as unaddressable) until a template and a
--      recipient exist, and purge_at removes it after 30 days. No template id is invented here.
--   3. purge_due_schedule  REPLACED (CREATE OR REPLACE, same columns, same owner, same grants): a request that is
--      verified and not completed (completed_at IS NULL) is no longer scheduled as 'data_requests_deleted', and its
--      verification outbox row is counted as an outbox row of its own (due_until NULL) instead of "with the request".
--      purge_pending_counts reads this view and is unchanged.
--   4. purge_expired(dry_run, as_of)  REPLACED (CREATE OR REPLACE, same signature, same ACL: purge role only). The
--      only change from 0010 is the delete step for data_requests: a request that is verified and still has
--      completed_at IS NULL is NOT deleted, however long ago purge_at passed. A pending or expired request (it can
--      never be completed) and a completed one are deleted as before, so the retention promise for an unverified
--      address is unchanged. The dry run counts from the same view and therefore matches the real run.
--      The TypeScript route path (purgeDataRequestResidue, purgeExpiredVerifications) carries the same guard.
--
-- What this file does NOT do: it deletes nothing, updates nothing, drops no table or column. The CHECK rewrite
-- takes a short ACCESS EXCLUSIVE lock on event_outbox (bounded by lock_timeout below). Grants: none changed. The
-- intake role (table-level UPDATE on data_requests since 0004) reaches assigned_to; the mail role's column-level
-- UPDATE list does not include it (the postflight proves that), so mail cannot write it.
--
-- Settings (same five as 0010): yulalab.intake_role, mail_role, purge_role, count_role, view_owner_role. The
-- migration role takes the SET-without-INHERIT membership of the view owner for this transaction only, exactly as
-- 0010 does (needs ADMIN on the view owner around the run; the membership is given back by the last statement).
--
-- APPLY ORDER: ... 0010 -> 0011 -> 0012. After 0012 do NOT re-run 0007 or 0010: they would put the unguarded purge
-- function back and an open, verified request could be deleted. Re-running 0012 itself is safe.
--
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here: the
-- runner opens the transaction and commits after the postflight.
--
-- Rollback (manual, a founder/ops step; nothing in the code does it): re-create the 0010 function and schedule view
-- (re-run the two statements of 0010 that define them, as the view owner / table owner), then
--   DROP INDEX <schema>.event_outbox_staff_notice_once;
--   ALTER TABLE <schema>.event_outbox DROP CONSTRAINT event_outbox_event_type_check, ADD CONSTRAINT
--     event_outbox_event_type_check CHECK (event_type IN ('lead_receipt','lead_internal_route','data_request_verification'));
--     (only after deleting any 'data_request_staff_notice' rows);
--   ALTER TABLE <schema>.data_requests DROP COLUMN assigned_to;  (discards only the owner ids).

DO $$
DECLARE
    target_schema text := current_schema();
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe data-request-lifecycle target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
END
$$;

DO $mig$
DECLARE
    target_schema text := current_schema();
    owner_name text := current_user;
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
    IF to_regclass(format('%I.purge_due_schedule', target_schema)) IS NULL
       OR to_regprocedure(format('%I.purge_expired(boolean, timestamptz)', target_schema)) IS NULL
       OR NOT EXISTS (
            SELECT 1 FROM pg_class c
             WHERE c.oid = to_regclass(format('%I.purge_due_schedule', target_schema))
               AND c.relowner = view_owner::regrole
       ) THEN
        RAISE EXCEPTION 'apply 0010 (with this view owner) before 0012';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_class c
         WHERE c.oid = format('%I.data_requests', target_schema)::regclass AND c.relowner = owner_name::regrole
    ) THEN
        RAISE EXCEPTION 'apply this file as the owner of %.data_requests', target_schema;
    END IF;

    -- The CHECK rewrite and the new column need a brief ACCESS EXCLUSIVE lock: give up after 5 s rather than
    -- make intake wait behind a long transaction (nothing is applied then; run again).
    PERFORM set_config('lock_timeout', '5s', true);

    -- 1. owner of the request.
    EXECUTE format($sql$
ALTER TABLE %I.data_requests
    ADD COLUMN IF NOT EXISTS assigned_to text NULL
        CONSTRAINT data_requests_assigned_to_internal_id CHECK (assigned_to ~ '^[A-Za-z0-9_.:-]{1,64}$')
$sql$, target_schema);

    -- 2. the staff-notice event type, once per request.
    EXECUTE format('ALTER TABLE %I.event_outbox DROP CONSTRAINT IF EXISTS event_outbox_event_type_check', target_schema);
    EXECUTE format($sql$
ALTER TABLE %I.event_outbox ADD CONSTRAINT event_outbox_event_type_check CHECK (event_type IN
    ('lead_receipt', 'lead_internal_route', 'data_request_verification', 'data_request_staff_notice'))
$sql$, target_schema);
    EXECUTE format($sql$
CREATE UNIQUE INDEX IF NOT EXISTS event_outbox_staff_notice_once
    ON %I.event_outbox (aggregate_id) WHERE event_type = 'data_request_staff_notice'
$sql$, target_schema);

    -- The right to SET ROLE to the view owner is taken for this transaction only (see 0010 for the set-up).
    IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = view_owner::regrole) THEN
        RAISE EXCEPTION 'the view owner must not be a member of any other role';
    END IF;
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0012', 'on', true);
    END IF;

    -- 3. the schedule view (the view owner may create it only while this file runs).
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
SELECT 'data_requests_deleted'::text, r.purge_at, NULL::timestamptz
  FROM %1$I.data_requests AS r
 WHERE NOT (r.verification_state = 'verified' AND r.completed_at IS NULL)
UNION ALL
SELECT 'event_outbox'::text, o.purge_at,
       CASE WHEN o.event_type = 'data_request_verification'
            THEN (SELECT r.purge_at FROM %1$I.data_requests AS r
                   WHERE r.id = o.aggregate_id
                     AND NOT (r.verification_state = 'verified' AND r.completed_at IS NULL))
       END
  FROM %1$I.event_outbox AS o
UNION ALL
SELECT 'request_gate_buckets'::text, b.expires_at, NULL::timestamptz
  FROM %1$I.request_gate_buckets AS b
UNION ALL
SELECT 'request_gate_salts'::text, ((s.day + 2)::timestamp AT TIME ZONE 'UTC'), NULL::timestamptz
  FROM %1$I.request_gate_salts AS s
$view$, target_schema);
    EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, 'yulalab:migration=0012:purge-due-schedule');

    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    -- 4. the purge function: 0010's body, with the open-request guard in the delete step.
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
    --    verified and not completed yet (WEB-064): it stays until somebody completes it.
    WITH due AS (
        SELECT request.id FROM %1$I.data_requests AS request
         WHERE request.purge_at <= as_of
           AND NOT (request.verification_state = 'verified' AND request.completed_at IS NULL)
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
$fn$, target_schema);

    EXECUTE format('REVOKE ALL ON FUNCTION %I.purge_expired(boolean, timestamptz) FROM PUBLIC', target_schema);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.purge_expired(boolean, timestamptz) TO %I', target_schema, purge_role);
    EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema,
                   'yulalab:migration=0012:purge-expired-open-request-guard');
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended.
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
    -- Mail may not write the owner column; intake may.
    IF has_column_privilege(mail_role, format('%I.data_requests', target_schema), 'assigned_to', 'UPDATE')
       OR NOT has_column_privilege(intake_role, format('%I.data_requests', target_schema), 'assigned_to', 'UPDATE') THEN
        RAISE EXCEPTION 'assigned_to privilege boundary check failed';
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
    IF current_setting('yulalab.took_membership_0012', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0012', 'off', true);
    END IF;
END
$$;
