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
-- RLS and the view owner: 0004 FORCEs row level security, so even the table owner (= the
-- migration role) sees no row without a policy, and this file keeps it that way. The view is
-- owned by its own NOLOGIN role (yulalab.view_owner_role), which gets SELECT on the four
-- tables and a FOR SELECT policy named yulalab_count_view_read on each; the policies are
-- TO that role only. Nobody logs in as it, the migration role does not inherit its rights,
-- and the counting role gets no policy and no membership.
--
-- Settings (like 0004/0007):  yulalab.count_role  the new, dedicated counting role (must exist,
--                                                 NOSUPERUSER NOBYPASSRLS, member of no role,
--                                                 CONNECTION LIMIT 1..5 and a role-level statement_timeout)
--                             yulalab.purge_role  the purge role (must exist, is not the counting role)
--                             yulalab.view_owner_role  the NOLOGIN view owner (must exist, NOSUPERUSER
--                                                 NOBYPASSRLS, member of no role). The migration role must be
--                                                 allowed to SET ROLE to it while this file runs, WITHOUT
--                                                 inheriting its rights. This file takes that membership
--                                                 (WITH INHERIT FALSE, SET TRUE; PostgreSQL 16+) inside its own
--                                                 transaction and gives it back; the founder gives the migration
--                                                 role ADMIN on the view owner only around the run
--                                                 (setup text: docs/operations/runbook.md section 6).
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
--   REVOKE SELECT ON <schema>.attributions, <schema>.leads, <schema>.event_outbox, <schema>.data_requests FROM <view_owner_role>;
--   REVOKE USAGE ON SCHEMA <schema> FROM <count_role>, <view_owner_role>;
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
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    table_name text;
BEGIN
    IF count_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.count_role must be set to apply the purge count view';
    END IF;
    IF purge_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.purge_role must be set to apply the purge count view';
    END IF;
    IF view_owner IS NULL THEN
        RAISE EXCEPTION 'yulalab.view_owner_role must be set to apply the purge count view';
    END IF;
    IF to_regrole(count_role) IS NULL OR to_regrole(purge_role) IS NULL OR to_regrole(view_owner) IS NULL THEN
        RAISE EXCEPTION 'count role, purge role or view owner role does not exist';
    END IF;
    IF view_owner IN (count_role, purge_role, owner_name) OR view_owner = 'public' THEN
        RAISE EXCEPTION 'the view owner must be a dedicated role (not the count role, the purge role, the migration role or PUBLIC)';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles r
         WHERE r.rolname = view_owner
           AND (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
    ) THEN
        RAISE EXCEPTION 'the view owner must be NOLOGIN and not superuser, bypassrls, createrole, createdb or replication';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = view_owner::regrole) THEN
        RAISE EXCEPTION 'the view owner must not be a member of any other role';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_auth_members m
         WHERE m.roleid = view_owner::regrole
           AND m.member NOT IN (current_user::regrole::oid, session_user::regrole::oid)
    ) THEN
        RAISE EXCEPTION 'only the migration role may be a member of the view owner (revoke every other membership)';
    END IF;
    -- The right to SET ROLE to the view owner is taken for this transaction only (same pattern as 0010): granted
    -- here, given back by the last statement of this file, rolled back with everything else on any failure. It
    -- needs ADMIN on the view owner, which the founder gives only around the run (PostgreSQL 16+). A membership
    -- the founder already made with SET TRUE is used as it is and left alone.
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0008', 'on', true);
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
    -- A leaked count secret must not be able to hold connections open or run a long query in a loop.
    IF NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = count_role AND r.rolconnlimit BETWEEN 1 AND 5) THEN
        RAISE EXCEPTION 'the count role needs CONNECTION LIMIT between 1 and 5 (ALTER ROLE ... CONNECTION LIMIT 2)';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) AS setting
         WHERE s.setrole = count_role::regrole
           AND setting LIKE 'statement_timeout=%' AND setting <> 'statement_timeout=0'
    ) THEN
        RAISE EXCEPTION 'the count role needs a role-level statement_timeout (ALTER ROLE ... SET statement_timeout = ''10s'')';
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
                       target_schema, table_name, view_owner);
        EXECUTE format('GRANT SELECT ON TABLE %I.%I TO %I', target_schema, table_name, view_owner);
    END LOOP;

    -- The view owner may create the view only while this file runs; CREATE is taken back below.
    EXECUTE format('GRANT USAGE, CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    -- A view from an earlier local run (owned by the migration role) is handed over first.
    IF EXISTS (
        SELECT 1 FROM pg_class c
         WHERE c.oid = to_regclass(format('%I.purge_pending_counts', target_schema)) AND c.relowner = owner_name::regrole
    ) THEN
        EXECUTE format('ALTER VIEW %I.purge_pending_counts OWNER TO %I', target_schema, view_owner);
    END IF;

    -- From here to the next SET ROLE the view owner acts: it owns the view, its grants and its comment.
    EXECUTE format('SET LOCAL ROLE %I', view_owner);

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

    EXECUTE format('REVOKE ALL ON TABLE %I.purge_pending_counts FROM PUBLIC', target_schema);
    EXECUTE format('REVOKE ALL ON TABLE %I.purge_pending_counts FROM %I', target_schema, count_role);
    EXECUTE format('GRANT SELECT ON TABLE %I.purge_pending_counts TO %I', target_schema, count_role);
    EXECUTE format('COMMENT ON VIEW %I.purge_pending_counts IS %L', target_schema, 'yulalab:migration=0008:purge-count-view');

    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', target_schema, count_role);
END
$mig$;

-- Postflight: fail before commit if the counting role can do anything beyond SELECT on the view.
DO $$
DECLARE
    target_schema text := current_schema();
    count_role text := current_setting('yulalab.count_role');
    view_oid oid := format('%I.purge_pending_counts', current_schema())::regclass;
    view_owner text := current_setting('yulalab.view_owner_role');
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

    -- Functions: every function in the schema, present now or added later (this check re-runs with every
    -- apply), must be out of the count role's reach by ANY route: an explicit grant, PUBLIC's default
    -- EXECUTE, or a role it belongs to. has_function_privilege covers all three.
    SELECT string_agg(p.proname, ', ') INTO leftover
      FROM pg_proc p
     WHERE p.pronamespace = target_schema::regnamespace
       AND has_function_privilege(count_role, p.oid, 'EXECUTE');
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'the count role can execute: %', leftover;
    END IF;

    -- The view owner: owns the view and nothing else, can only SELECT the four tables, cannot create anything,
    -- and the migration role does not inherit its rights (so the migration role stays blind under FORCE RLS).
    IF (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = view_oid) <> view_owner THEN
        RAISE EXCEPTION 'purge count view must be owned by the view owner role';
    END IF;
    -- WEB-111: the count role gets USAGE only. A leaked count secret must not be able to create objects in the
    -- schema, by ANY route: an explicit grant, PUBLIC's default CREATE (schema public before PostgreSQL 15) or a
    -- role it belongs to. has_schema_privilege covers all three. REVOKE CREATE ON SCHEMA ... FROM PUBLIC fixes it.
    -- Checked before the view owner's own CREATE check so that a PUBLIC grant names the count role first.
    IF has_schema_privilege(count_role, target_schema, 'CREATE') THEN
        RAISE EXCEPTION 'the count role must not hold CREATE on the schema (explicit grant, PUBLIC default or a role it belongs to; REVOKE CREATE ON SCHEMA ... FROM PUBLIC)';
    END IF;
    IF has_schema_privilege(view_owner, target_schema, 'CREATE') OR NOT has_schema_privilege(view_owner, target_schema, 'USAGE') THEN
        RAISE EXCEPTION 'the view owner must hold USAGE and not CREATE on the schema';
    END IF;
    SELECT string_agg(c.relname, ', ') INTO leftover
      FROM pg_class c
     WHERE c.relnamespace = target_schema::regnamespace
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND c.oid <> view_oid
       AND (
            pg_get_userbyid(c.relowner) = view_owner
            OR has_table_privilege(view_owner, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR (has_table_privilege(view_owner, c.oid, 'SELECT')
                AND c.relname NOT IN ('attributions', 'leads', 'event_outbox', 'data_requests'))
       );
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'the view owner holds more than SELECT on the four tables: %', leftover;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = target_schema::regnamespace AND p.proowner = view_owner::regrole) THEN
        RAISE EXCEPTION 'the view owner must not own a function';
    END IF;
    IF pg_has_role(current_user, view_owner, 'USAGE') THEN
        RAISE EXCEPTION 'the migration role must not inherit the view owner''s rights (GRANT ... WITH INHERIT FALSE)';
    END IF;

    -- Connection and temporary-table limits of the count role are set at role creation (runbook); the first two
    -- were required above, the third depends on the database-wide PUBLIC grant and is only reported.
    IF has_database_privilege(count_role, current_database(), 'TEMP') THEN
        RAISE WARNING 'the count role can create temporary tables (REVOKE TEMP ON DATABASE % FROM PUBLIC; see runbook)', current_database();
    END IF;

    -- The four owner policies exist exactly once, SELECT only, for the view owner only.
    IF (
        SELECT count(*) FROM pg_policy pol
          JOIN pg_class c ON c.oid = pol.polrelid
         WHERE pol.polname = 'yulalab_count_view_read'
           AND c.relnamespace = target_schema::regnamespace
           AND pol.polcmd = 'r'
           AND pol.polroles = ARRAY[view_owner::regrole::oid]
           AND c.relname IN ('attributions', 'leads', 'event_outbox', 'data_requests')
    ) <> 4 THEN
        RAISE EXCEPTION 'purge count view policy check failed (four SELECT policies, view owner only)';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0008', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0008', 'off', true);
    END IF;
END
$$;

