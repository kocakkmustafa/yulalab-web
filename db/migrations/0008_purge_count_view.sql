-- WEB-108: a counting-only path for the retention purge. "How many rows are due?"
-- must not need the right to delete them, so it gets its own role and its own object.
-- Additive only: one view, four SELECT policies for the migration owner, grants for one
-- new role. No data, column, constraint or existing grant changes; nothing is deleted.
--
-- purge_pending_counts (target, affected)
--   The same five rows purge_expired(true, now()) returns (db/migrations/0007_purge_expired_
--   function.sql, dry-run branch), computed from the SAME retention columns the purge reads
--   (attributions.purge_at, leads.retention_until, data_requests.purge_at / verification_*,
--   event_outbox.purge_at). No retention period is written here: every row carries its own
--   expiry date, so the retention source stays the rows. The view has no as_of argument:
--   it counts at now(), like the function's default. tests/purge-count-view.test.ts pins
--   the two to equal results on every clock the function can be asked for with as_of = now().
--
-- Why a view and not a function: the counting role gets SELECT on this one view and
-- nothing else. It cannot call purge_expired (no EXECUTE), cannot DELETE/UPDATE/INSERT/
-- TRUNCATE anything, cannot read a row of any table. The view runs with its owner's
-- rights (not security_invoker), and it is not updatable (aggregates + UNION ALL).
--
-- RLS: 0004 FORCEs row level security, so even the table owner sees no row without a
-- policy. The view owner (= the role applying this file, who owns the four tables) gets a
-- FOR SELECT policy named yulalab_count_view_read on the four tables. The owner can create
-- and drop such policies anyway; the counting role itself gets no policy.
--
-- Settings (like 0004/0007):  yulalab.count_role  the new, dedicated counting role (must exist,
--                                                 NOSUPERUSER NOBYPASSRLS, member of no role)
--                             yulalab.purge_role  the purge role (must exist, is not the counting role)
-- Local candidate only; production application stays a separate founder gate.
-- APPLY ORDER: 0004 -> 0007 -> 0008. 0004 IS NOT RE-RUN AFTER 0008: its postflight compares the
-- exact policy list and refuses the four extra yulalab_count_view_read policies. (A schema that
-- must go through 0004 again is rebuilt in that order, or this file's policies and view are
-- dropped first with the rollback below.) Re-running 0008 itself is safe.
-- Use db/operations/apply-0008-purge-count-view.sql.
--
-- Rollback (removes only what this file added):
--   DROP VIEW <schema>.purge_pending_counts;
--   DROP POLICY yulalab_count_view_read ON <schema>.attributions;  (and leads, event_outbox, data_requests)
--   REVOKE USAGE ON SCHEMA <schema> FROM <count_role>;
--
-- Like 0004/0007-request-gate this file owns no transaction (no BEGIN/COMMIT): the runner
-- opens one, sets the two settings with set_config(..., true) and commits after the postflight.

DO $$
DECLARE
    target_schema text := current_schema();
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe purge-count target schema';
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
    table_name text;
BEGIN
    IF count_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.count_role must be set to apply the purge count view';
    END IF;
    IF purge_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.purge_role must be set to apply the purge count view';
    END IF;
    IF to_regrole(count_role) IS NULL OR to_regrole(purge_role) IS NULL THEN
        RAISE EXCEPTION 'count role or purge role does not exist';
    END IF;
    IF count_role IN (purge_role, owner_name) OR count_role = 'public' THEN
        RAISE EXCEPTION 'the count role must be a dedicated role (not the purge role, the owner or PUBLIC)';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles r
         WHERE r.rolname = count_role
           AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
    ) THEN
        RAISE EXCEPTION 'the count role must not be superuser, bypassrls, createrole, createdb or replication';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = count_role::regrole) THEN
        RAISE EXCEPTION 'the count role must not be a member of any other role (it would inherit their privileges)';
    END IF;

    FOREACH table_name IN ARRAY ARRAY['attributions', 'leads', 'event_outbox', 'data_requests'] LOOP
        IF to_regclass(format('%I.%I', target_schema, table_name)) IS NULL THEN
            RAISE EXCEPTION 'purge count view needs the 0001-0004 tables first (%)', table_name;
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM pg_class c
             WHERE c.oid = format('%I.%I', target_schema, table_name)::regclass AND c.relowner = owner_name::regrole
        ) THEN
            RAISE EXCEPTION 'apply this file as the owner of %.%', target_schema, table_name;
        END IF;
        EXECUTE format('DROP POLICY IF EXISTS yulalab_count_view_read ON %I.%I', target_schema, table_name);
        EXECUTE format('CREATE POLICY yulalab_count_view_read ON %I.%I AS PERMISSIVE FOR SELECT TO %I USING (true)',
                       target_schema, table_name, owner_name);
    END LOOP;

    -- Same predicates as the dry-run branch of purge_expired(), with as_of = now().
    EXECUTE format($view$
CREATE OR REPLACE VIEW %1$I.purge_pending_counts WITH (security_barrier = true) AS
SELECT 'attributions'::text AS target,
       (SELECT count(*) FROM %1$I.attributions WHERE purge_at <= now()) AS affected
UNION ALL
SELECT 'leads'::text,
       (SELECT count(*) FROM %1$I.leads WHERE retention_until <= now())
UNION ALL
SELECT 'data_requests_expired'::text,
       (SELECT count(DISTINCT request.id)
          FROM %1$I.event_outbox AS outbox
          JOIN %1$I.data_requests AS request ON request.id = outbox.aggregate_id
         WHERE outbox.event_type = 'data_request_verification'
           AND request.verification_state = 'pending'
           AND (
                request.purge_at <= now()
                OR (request.verification_sent_at IS NULL AND request.verification_queue_expires_at <= now())
                OR (request.verification_sent_at IS NOT NULL AND request.verification_expires_at <= now())
           ))
UNION ALL
SELECT 'data_requests_deleted'::text,
       (SELECT count(*) FROM %1$I.data_requests WHERE purge_at <= now())
UNION ALL
SELECT 'event_outbox'::text,
       (SELECT count(*)
          FROM %1$I.event_outbox AS outbox
         WHERE outbox.purge_at <= now()
           AND NOT (
                outbox.event_type = 'data_request_verification'
                AND outbox.aggregate_id IN (
                    SELECT request.id FROM %1$I.data_requests AS request WHERE request.purge_at <= now()
                )
           ))
$view$, target_schema);

    EXECUTE format('ALTER VIEW %I.purge_pending_counts OWNER TO %I', target_schema, owner_name);
    EXECUTE format('REVOKE ALL ON TABLE %I.purge_pending_counts FROM PUBLIC', target_schema);
    EXECUTE format('REVOKE ALL ON TABLE %I.purge_pending_counts FROM %I', target_schema, count_role);
    EXECUTE format('GRANT SELECT ON TABLE %I.purge_pending_counts TO %I', target_schema, count_role);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', target_schema, count_role);
END
$mig$;

-- Postflight: fail before commit if the counting role can do anything beyond SELECT on the view.
DO $$
DECLARE
    target_schema text := current_schema();
    count_role text := current_setting('yulalab.count_role');
    view_oid oid := format('%I.purge_pending_counts', current_schema())::regclass;
    leftover text;
BEGIN
    IF NOT has_table_privilege(count_role, view_oid, 'SELECT')
       OR has_table_privilege(count_role, view_oid, 'INSERT')
       OR has_table_privilege(count_role, view_oid, 'UPDATE')
       OR has_table_privilege(count_role, view_oid, 'DELETE')
       OR has_table_privilege(count_role, view_oid, 'TRUNCATE')
       OR has_table_privilege(count_role, view_oid, 'REFERENCES')
       OR has_table_privilege(count_role, view_oid, 'TRIGGER') THEN
        RAISE EXCEPTION 'purge count view privilege boundary check failed (view)';
    END IF;
    IF pg_relation_is_updatable(view_oid, false) <> 0 THEN
        RAISE EXCEPTION 'purge count view must not be updatable';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_class c WHERE c.oid = view_oid AND c.reloptions @> ARRAY['security_barrier=true']::text[]
    ) OR EXISTS (
        SELECT 1 FROM pg_class c WHERE c.oid = view_oid AND c.reloptions::text ~ 'security_invoker=(true|on)'
    ) THEN
        RAISE EXCEPTION 'purge count view must be security_barrier and must not be security_invoker';
    END IF;

    -- Nothing else in the schema: no table, view, sequence or partitioned table other than the one view.
    SELECT string_agg(c.relname, ', ') INTO leftover
      FROM pg_class c
     WHERE c.relnamespace = target_schema::regnamespace
       AND c.oid <> view_oid
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND (
            has_table_privilege(count_role, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR (c.relkind = 'S' AND has_sequence_privilege(count_role, c.oid, 'USAGE,SELECT,UPDATE'))
            OR EXISTS (
                SELECT 1 FROM pg_attribute a
                 WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                   AND has_column_privilege(count_role, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
            )
       );
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'the count role holds a privilege on: %', leftover;
    END IF;

    -- Functions: no explicit EXECUTE grant to the count role, and purge_expired in particular is out of reach.
    SELECT string_agg(p.proname, ', ') INTO leftover
      FROM pg_proc p
     CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
     WHERE p.pronamespace = target_schema::regnamespace
       AND acl.privilege_type = 'EXECUTE'
       AND acl.grantee = count_role::regrole;
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'the count role has an explicit EXECUTE grant on: %', leftover;
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p
         WHERE p.pronamespace = target_schema::regnamespace AND p.proname = 'purge_expired'
           AND has_function_privilege(count_role, p.oid, 'EXECUTE')
    ) THEN
        RAISE EXCEPTION 'the count role can execute purge_expired';
    END IF;

    -- The four owner policies exist exactly once, SELECT only, for the view owner only.
    IF (
        SELECT count(*) FROM pg_policy pol
          JOIN pg_class c ON c.oid = pol.polrelid
         WHERE pol.polname = 'yulalab_count_view_read'
           AND c.relnamespace = target_schema::regnamespace
           AND pol.polcmd = 'r'
           AND pol.polroles = ARRAY[current_user::regrole::oid]
           AND c.relname IN ('attributions', 'leads', 'event_outbox', 'data_requests')
    ) <> 4 THEN
        RAISE EXCEPTION 'purge count view policy check failed';
    END IF;
END
$$;

COMMENT ON VIEW purge_pending_counts
    IS 'yulalab:migration=0008:purge-count-view';
