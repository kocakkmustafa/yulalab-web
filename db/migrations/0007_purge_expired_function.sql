-- WEB-058 (K-H3): retention purge as a database function, so the deletion no
-- longer depends on the website being up. Mirrors /api/purge (attributions,
-- leads, data-request residue, outbox) one to one; the route and its TS
-- helpers are untouched in this change. Row retention dates live in the rows
-- (purge_at / retention_until), so no retention constant is duplicated here.
--
-- purge_expired(dry_run, as_of) -> (target, affected)
--   dry_run (default TRUE): counts only, changes nothing.
--   dry_run FALSE: deletes/expires exactly what the route would; a second run
--   with the same as_of returns zero everywhere (idempotent).
--   as_of defaults to now(); it exists so a test (and an operator) can pin the
--   clock. It is a timestamp value, never part of a SQL string. A real run
--   (dry_run FALSE) rejects an as_of more than 5 minutes ahead of now(): a
--   future clock would delete every row. Dry-run accepts any as_of.
--
-- Security: SECURITY INVOKER (the purge role already holds SELECT/DELETE on the
-- five tables and UPDATE on data_requests from 0004; DEFINER would add
-- privilege for no reason), search_path pinned to pg_catalog, pg_temp (0004's
-- postflight requires exactly that), every table reference schema-qualified,
-- no dynamic SQL inside the function. EXECUTE is revoked from PUBLIC and
-- granted to the purge role only.
--
-- Local candidate only; production application stays a separate founder gate
-- (not applied to any live database by this change). Applying needs
-- yulalab.purge_role (same setting 0004 uses); without it this migration fails
-- closed instead of leaving the function callable by nobody-knows-whom.
--
-- Re-applying 0004 afterwards revokes the function grant from the purge role
-- (its REVOKE ALL ON ALL FUNCTIONS); re-apply this file to restore it.
--
-- Rollback: DROP FUNCTION <schema>.purge_expired(boolean, timestamptz);
BEGIN;

DO $$
DECLARE
    target_schema text := current_schema();
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe purge-function target schema';
    END IF;
    PERFORM set_config(
        'search_path',
        format('%I, pg_catalog, pg_temp', target_schema),
        true
    );
END
$$;

-- The function body must name its schema (its own search_path has none), so
-- the CREATE is generated once here with quote_ident-safe %I; the function it
-- creates contains no dynamic SQL.
DO $mig$
DECLARE
    target_schema text := current_schema();
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
BEGIN
    IF purge_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.purge_role must be set to apply the purge function';
    END IF;
    IF to_regrole(purge_role) IS NULL THEN
        RAISE EXCEPTION 'purge role does not exist';
    END IF;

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
BEGIN
    IF dry_run IS NULL OR as_of IS NULL THEN
        RAISE EXCEPTION 'purge_expired arguments must not be null';
    END IF;
    -- A real run with a future clock would treat every row as expired and wipe
    -- live data (a typo such as year 2036). Counting (dry_run) with any as_of is
    -- harmless; deleting is only allowed for a clock that is not ahead of the
    -- database by more than 5 minutes (tolerance for clock skew).
    IF NOT dry_run AND as_of > now() + interval '5 minutes' THEN
        RAISE EXCEPTION 'purge_expired: as_of must not be in the future for a real run (dry_run => false)';
    END IF;
    -- Do not queue behind a mail worker that holds an outbox row; skip instead.
    PERFORM set_config('lock_timeout', '5s', true);

    IF dry_run THEN
        SELECT count(*) INTO n_attributions FROM %1$I.attributions WHERE purge_at <= as_of;
        SELECT count(*) INTO n_leads FROM %1$I.leads WHERE retention_until <= as_of;
        SELECT count(DISTINCT request.id) INTO n_expired
          FROM %1$I.event_outbox AS outbox
          JOIN %1$I.data_requests AS request ON request.id = outbox.aggregate_id
         WHERE outbox.event_type = 'data_request_verification'
           AND request.verification_state = 'pending'
           AND (
                request.purge_at <= as_of
                OR (request.verification_sent_at IS NULL AND request.verification_queue_expires_at <= as_of)
                OR (request.verification_sent_at IS NOT NULL AND request.verification_expires_at <= as_of)
           );
        SELECT count(*) INTO n_deleted FROM %1$I.data_requests WHERE purge_at <= as_of;
        SELECT count(*) INTO n_outbox
          FROM %1$I.event_outbox AS outbox
         WHERE outbox.purge_at <= as_of
           AND NOT (
                outbox.event_type = 'data_request_verification'
                AND outbox.aggregate_id IN (
                    SELECT request.id FROM %1$I.data_requests AS request WHERE request.purge_at <= as_of
                )
           );
    ELSE
        WITH removed AS (
            DELETE FROM %1$I.attributions WHERE purge_at <= as_of RETURNING 1
        )
        SELECT count(*) INTO n_attributions FROM removed;

        -- lead_consents follow by cascade, as in the route.
        WITH removed AS (
            DELETE FROM %1$I.leads WHERE retention_until <= as_of RETURNING 1
        )
        SELECT count(*) INTO n_leads FROM removed;

        -- Data-request residue, same two steps as purgeDataRequestResidue():
        -- 1) expire pending requests whose window closed (only those that
        --    still have a verification outbox row), clearing the token hash;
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

        -- 2) delete requests past purge_at together with their verification
        --    outbox rows (with or without such a row).
        WITH due AS (
            SELECT request.id FROM %1$I.data_requests AS request WHERE request.purge_at <= as_of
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
    END IF;

    RETURN QUERY VALUES
        ('attributions'::text, n_attributions),
        ('leads'::text, n_leads),
        ('data_requests_expired'::text, n_expired),
        ('data_requests_deleted'::text, n_deleted),
        ('event_outbox'::text, n_outbox);
END
$body$
$fn$, target_schema);

    EXECUTE format('REVOKE ALL ON FUNCTION %I.purge_expired(boolean, timestamptz) FROM PUBLIC', target_schema);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.purge_expired(boolean, timestamptz) TO %I', target_schema, purge_role);
END
$mig$;

-- Remove any other EXECUTE grantee (the schema default privileges could have
-- added one) and fail before commit if the boundary is weaker than intended.
DO $$
DECLARE
    target_schema text := current_schema();
    grantee_name text;
    purge_role text := current_setting('yulalab.purge_role');
BEGIN
    FOR grantee_name IN
        SELECT role.rolname
          FROM pg_proc proc
          CROSS JOIN LATERAL aclexplode(
              coalesce(proc.proacl, acldefault('f', proc.proowner))
          ) acl
          JOIN pg_roles role ON role.oid = acl.grantee
         WHERE proc.pronamespace = target_schema::regnamespace
           AND proc.proname = 'purge_expired'
           AND acl.grantee <> proc.proowner
           AND acl.privilege_type = 'EXECUTE'
           AND role.rolname <> purge_role
    LOOP
        EXECUTE format(
            'REVOKE ALL ON FUNCTION %I.purge_expired(boolean, timestamptz) FROM %I',
            target_schema, grantee_name
        );
    END LOOP;

    IF EXISTS (
        SELECT 1
          FROM pg_proc proc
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

COMMENT ON FUNCTION purge_expired(boolean, timestamptz)
    IS 'yulalab:migration=0007:purge-expired-function';

COMMIT;
