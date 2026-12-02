-- WEB-059 P2r2 (K-H3): the retention purge learns the two request-gate tables (0009), and
-- the counting view learns them with it. Without this the rows of a quiet site would stay
-- behind: the request path sweeps expired counters only while someone makes requests, and
-- the day salts are the one thing that must disappear on time (a salt older than two days
-- is what makes an old counter key unlinkable to an address, see 0009). The request-gate
-- flag (REQUEST_GATE_ENABLED) is opened only after this file is applied and tested.
--
-- What changes (nothing is deleted by applying this file; the function deletes only when called):
--   purge_due_schedule (target, due_from, due_until)   NEW view, the ONE place that says what is due.
--       A row per purgeable thing: due_from is when it falls due, due_until (nullable) is when it
--       stops counting as its own target (an outbox row whose request is itself due is deleted with
--       the request, so it is counted there, not twice). A row counts at clock T when
--       due_from <= T AND (due_until IS NULL OR T < due_until). Seven targets:
--         attributions, leads, data_requests_expired, data_requests_deleted, event_outbox  (as 0007/0008)
--         request_gate_buckets   expires_at                       (the window ended)
--         request_gate_salts     UTC midnight at the START of day + 2   (day < utc today - 1, the same
--                                bound 0009's intake delete policy uses; <= 48 h of life)
--   purge_expired(dry_run, as_of)   REPLACED (CREATE OR REPLACE, same signature, same ACL: purge role
--       only). The dry-run branch counts from purge_due_schedule; the real branch deletes with the same
--       predicates plus the two new targets and returns seven rows. Real-run rule from 0007 stays:
--       as_of may not be more than 5 minutes ahead of now().
--   purge_pending_counts   REPLACED (CREATE OR REPLACE): the WEB-108 counting view, now seven rows, read
--       from purge_due_schedule at now(). The count role is unchanged: SELECT on this one view, nothing else.
--
-- Why a view and not a shared function: the counting role must never be able to EXECUTE anything in
-- this schema, and a function called from a view is checked as the CALLER. A view is checked as its
-- owner, so the count role needs no new right at all. (Approved shape was purge_due_counts(as_of);
-- this is the same single source without the EXECUTE grant. Reported as a deviation in the PR.)
--
-- The views belong to the same NOLOGIN view owner as 0008 (yulalab.view_owner_role); it gets SELECT on
-- request_gate_buckets/request_gate_salts and a FOR SELECT policy yulalab_count_view_read for itself
-- only (FORCE ROW LEVEL SECURITY, 0009). purge_due_schedule is readable by the purge role (the function
-- is SECURITY INVOKER and reads it) and by nobody else; the migration role stays blind.
--
-- Settings (same three as 0008): yulalab.purge_role, yulalab.count_role, yulalab.view_owner_role.
-- The migration role takes the SET-without-INHERIT membership of the view owner for this transaction only
-- (granted at the start, revoked by the last statement, rolled back on any failure; it needs ADMIN OPTION
-- on the view owner, see the comment at the grant). The count role's temporary-table right must be closed
-- (REVOKE TEMPORARY ON DATABASE ... FROM PUBLIC): the postflight refuses otherwise.
-- statement_timeout of the count role: a login can always SET its own statement_timeout (it is a user-level
-- parameter PostgreSQL cannot lock per role), so the role-level value 0008 requires is a default, not a
-- barrier. The barriers are the connection limit, the view's small fixed cost, and that the secret is
-- manual-workflow only; a hard cap needs the connection pooler or proxy (founder set-up, runbook section 6).
-- APPLY ORDER: 0004 -> 0007 -> 0008 -> 0009 -> 0010. After 0010 do NOT re-run 0007, 0008 or 0009:
--   0007 would put the five-target function back, 0008 the five-row view (and its postflight refuses
--   the view owner's wider rights), 0009's postflight compares the exact policy list and refuses the two
--   extra yulalab_count_view_read policies. Re-running 0010 itself is safe. Use
--   db/operations/apply-0010-purge-request-gate.sql.
--
-- Local candidate only; production application stays a separate founder gate.
--
-- Rollback (removes only what this file added; the 0008 view and the 0007 function must then be re-created
-- by re-running 0008 and 0007 in a schema where 0009 policies are dropped, or restored from backup):
--   DROP POLICY yulalab_count_view_read ON <schema>.request_gate_buckets;  (and request_gate_salts)
--   REVOKE SELECT ON <schema>.request_gate_buckets, <schema>.request_gate_salts FROM <view_owner_role>;
--   DROP VIEW <schema>.purge_pending_counts, <schema>.purge_due_schedule;  then re-run 0008, 0007.
--
-- No BEGIN/COMMIT here: the runner opens the transaction and commits after the postflight.

DO $$
DECLARE
    target_schema text := current_schema();
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe purge-request-gate target schema';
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
    table_name text;
BEGIN
    IF count_role IS NULL OR purge_role IS NULL OR view_owner IS NULL THEN
        RAISE EXCEPTION 'yulalab.count_role, yulalab.purge_role and yulalab.view_owner_role must be set';
    END IF;
    -- The postflight proves that these two roles cannot read the schedule view; without the settings that proof
    -- would silently be skipped (a NULL role name makes has_table_privilege return NULL), so they are required.
    IF intake_role IS NULL OR mail_role IS NULL THEN
        RAISE EXCEPTION 'yulalab.intake_role and yulalab.mail_role must be set';
    END IF;
    IF to_regrole(intake_role) IS NULL OR to_regrole(mail_role) IS NULL THEN
        RAISE EXCEPTION 'intake role or mail role does not exist';
    END IF;
    IF to_regrole(count_role) IS NULL OR to_regrole(purge_role) IS NULL OR to_regrole(view_owner) IS NULL THEN
        RAISE EXCEPTION 'count role, purge role or view owner role does not exist';
    END IF;
    IF count_role IN (purge_role, owner_name, view_owner) OR view_owner IN (purge_role, owner_name)
       OR 'public' IN (count_role, view_owner) THEN
        RAISE EXCEPTION 'count role, purge role, view owner and migration role must be four different roles';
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
    -- The right to SET ROLE to the view owner is taken for this transaction only: granted here, given back
    -- by the last statement of this file, and rolled back with everything else when anything fails, so no
    -- membership survives a failed run. It needs the migration role to hold ADMIN OPTION on the view owner
    -- (founder step AROUND each run, never left standing: GRANT <view owner> TO <migration role> WITH ADMIN TRUE,
    -- INHERIT FALSE, SET FALSE before, REVOKE <view owner> FROM <migration role> after; PostgreSQL 16+). A standing
    -- ADMIN right would let the migration role give itself SET at any time and read the six tables, so the
    -- runbook carries an audit query that must return no row between runs. A membership the founder already made
    -- with SET TRUE is used as it is and left alone.
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0010', 'on', true);
    END IF;

    IF to_regclass(format('%I.request_gate_buckets', target_schema)) IS NULL
       OR to_regclass(format('%I.request_gate_salts', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0009 (request gate) before 0010';
    END IF;
    IF to_regprocedure(format('%I.purge_expired(boolean, timestamptz)', target_schema)) IS NULL
       OR NOT EXISTS (
            SELECT 1 FROM pg_class c
             WHERE c.oid = to_regclass(format('%I.purge_pending_counts', target_schema))
               AND c.relowner = view_owner::regrole
       ) THEN
        RAISE EXCEPTION 'apply 0007 and 0008 (with this view owner) before 0010';
    END IF;

    FOREACH table_name IN ARRAY ARRAY['request_gate_buckets', 'request_gate_salts'] LOOP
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

    -- The view owner may create the schedule view only while this file runs; CREATE is taken back below.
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
UNION ALL
SELECT 'event_outbox'::text, o.purge_at,
       CASE WHEN o.event_type = 'data_request_verification'
            THEN (SELECT r.purge_at FROM %1$I.data_requests AS r WHERE r.id = o.aggregate_id)
       END
  FROM %1$I.event_outbox AS o
UNION ALL
SELECT 'request_gate_buckets'::text, b.expires_at, NULL::timestamptz
  FROM %1$I.request_gate_buckets AS b
UNION ALL
SELECT 'request_gate_salts'::text, ((s.day + 2)::timestamp AT TIME ZONE 'UTC'), NULL::timestamptz
  FROM %1$I.request_gate_salts AS s
$view$, target_schema);
    EXECUTE format('REVOKE ALL ON TABLE %I.purge_due_schedule FROM PUBLIC', target_schema);
    EXECUTE format('REVOKE ALL ON TABLE %I.purge_due_schedule FROM %I', target_schema, count_role);
    EXECUTE format('GRANT SELECT ON TABLE %I.purge_due_schedule TO %I', target_schema, purge_role);
    EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, 'yulalab:migration=0010:purge-due-schedule');

    EXECUTE format($view$
CREATE OR REPLACE VIEW %1$I.purge_pending_counts WITH (security_barrier = true) AS
SELECT t.target,
       (SELECT count(*)
          FROM %1$I.purge_due_schedule AS d
         WHERE d.target = t.target
           AND d.due_from <= now()
           AND (d.due_until IS NULL OR now() < d.due_until)) AS affected
  FROM (VALUES ('attributions'::text), ('leads'), ('data_requests_expired'), ('data_requests_deleted'),
               ('event_outbox'), ('request_gate_buckets'), ('request_gate_salts')) AS t(target)
$view$, target_schema);
    EXECUTE format('COMMENT ON VIEW %I.purge_pending_counts IS %L', target_schema, 'yulalab:migration=0010:purge-count-view');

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
BEGIN
    IF dry_run IS NULL OR as_of IS NULL THEN
        RAISE EXCEPTION 'purge_expired arguments must not be null';
    END IF;
    -- A real run with a future clock would treat every row as expired and wipe live data. Counting
    -- (dry_run) with any as_of is harmless; deleting needs a clock not ahead of the database by more
    -- than 5 minutes (tolerance for clock skew).
    IF NOT dry_run AND as_of > now() + interval '5 minutes' THEN
        RAISE EXCEPTION 'purge_expired: as_of must not be in the future for a real run (dry_run => false)';
    END IF;
    -- Do not queue behind a mail worker that holds an outbox row: wait at most 5 s, then fail. The whole call
    -- rolls back (nothing is half-deleted) and the next scheduled run tries again.
    PERFORM set_config('lock_timeout', '5s', true);

    IF dry_run THEN
        -- The same schedule the counting view reads: what is due at as_of, per target.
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

    -- lead_consents follow by cascade, as in the route.
    WITH removed AS (
        DELETE FROM %1$I.leads WHERE retention_until <= as_of RETURNING 1
    )
    SELECT count(*) INTO n_leads FROM removed;

    -- Data-request residue, same two steps as purgeDataRequestResidue():
    -- 1) expire pending requests whose window closed (only those that still have a verification
    --    outbox row), clearing the token hash;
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

    -- 2) delete requests past purge_at together with their verification outbox rows.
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

    -- Request gate (0009): counters whose window has ended, and day salts two days old
    -- (day < UTC date of as_of - 1, the bound of 0009's intake delete policy).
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
                   'yulalab:migration=0010:purge-expired-request-gate');
END
$mig$;

-- Postflight: fail before commit if any boundary is weaker than intended.
DO $$
DECLARE
    target_schema text := current_schema();
    count_role text := current_setting('yulalab.count_role');
    purge_role text := current_setting('yulalab.purge_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    counts_oid oid := format('%I.purge_pending_counts', current_schema())::regclass;
    schedule_oid oid := format('%I.purge_due_schedule', current_schema())::regclass;
    view_oid oid;
    grantee_name text;
    leftover text;
BEGIN
    -- Both views: owned by the view owner, security_barrier, not security_invoker, not updatable.
    FOREACH view_oid IN ARRAY ARRAY[counts_oid, schedule_oid] LOOP
        IF (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = view_oid) <> view_owner THEN
            RAISE EXCEPTION 'purge views must be owned by the view owner role';
        END IF;
        IF pg_relation_is_updatable(view_oid, false) <> 0 THEN
            RAISE EXCEPTION 'purge views must not be updatable';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = view_oid AND c.reloptions @> ARRAY['security_barrier=true']::text[])
           OR EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = view_oid AND c.reloptions::text ~ 'security_invoker=(true|on)') THEN
            RAISE EXCEPTION 'purge views must be security_barrier and not security_invoker';
        END IF;
    END LOOP;

    -- Count role: SELECT on the counting view only; not the schedule view, no write on the view.
    IF NOT has_table_privilege(count_role, counts_oid, 'SELECT')
       OR has_table_privilege(count_role, counts_oid, 'INSERT')
       OR has_table_privilege(count_role, counts_oid, 'UPDATE')
       OR has_table_privilege(count_role, counts_oid, 'DELETE')
       OR has_table_privilege(count_role, counts_oid, 'TRUNCATE')
       OR has_table_privilege(count_role, counts_oid, 'REFERENCES')
       OR has_table_privilege(count_role, counts_oid, 'TRIGGER') THEN
        RAISE EXCEPTION 'purge count view privilege boundary check failed (view)';
    END IF;
    SELECT string_agg(c.relname, ', ') INTO leftover
      FROM pg_class c
     WHERE c.relnamespace = target_schema::regnamespace
       AND c.oid <> counts_oid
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
    SELECT string_agg(p.proname, ', ') INTO leftover
      FROM pg_proc p
     WHERE p.pronamespace = target_schema::regnamespace
       AND has_function_privilege(count_role, p.oid, 'EXECUTE');
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'the count role can execute: %', leftover;
    END IF;

    -- Schedule view: the purge role reads it (the function is SECURITY INVOKER), the intake and mail roles do not.
    IF NOT has_table_privilege(purge_role, schedule_oid, 'SELECT')
       OR has_table_privilege(purge_role, schedule_oid, 'INSERT')
       OR has_table_privilege(purge_role, schedule_oid, 'UPDATE')
       OR has_table_privilege(purge_role, schedule_oid, 'DELETE')
       OR has_table_privilege(purge_role, schedule_oid, 'TRUNCATE')
       OR has_table_privilege(current_setting('yulalab.intake_role'), schedule_oid, 'SELECT')
       OR has_table_privilege(current_setting('yulalab.mail_role'), schedule_oid, 'SELECT') THEN
        RAISE EXCEPTION 'purge schedule view privilege boundary check failed';
    END IF;

    -- View owner: owns exactly the two views, SELECT (only) on the six tables, no CREATE, no function.
    IF has_schema_privilege(view_owner, target_schema, 'CREATE') OR NOT has_schema_privilege(view_owner, target_schema, 'USAGE') THEN
        RAISE EXCEPTION 'the view owner must hold USAGE and not CREATE on the schema';
    END IF;
    SELECT string_agg(c.relname, ', ') INTO leftover
      FROM pg_class c
     WHERE c.relnamespace = target_schema::regnamespace
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND c.oid NOT IN (counts_oid, schedule_oid)
       AND (
            pg_get_userbyid(c.relowner) = view_owner
            OR has_table_privilege(view_owner, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR (has_table_privilege(view_owner, c.oid, 'SELECT')
                AND c.relname NOT IN ('attributions', 'leads', 'event_outbox', 'data_requests',
                                      'request_gate_buckets', 'request_gate_salts'))
       );
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'the view owner holds more than SELECT on the six tables: %', leftover;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = target_schema::regnamespace AND p.proowner = view_owner::regrole) THEN
        RAISE EXCEPTION 'the view owner must not own a function';
    END IF;
    IF pg_has_role(current_user, view_owner, 'USAGE') THEN
        RAISE EXCEPTION 'the migration role must not inherit the view owner''s rights (GRANT ... WITH INHERIT FALSE)';
    END IF;

    -- Temporary tables: the count role must not be able to create them (a leaked secret could fill the disk).
    -- The right comes from PUBLIC on the database; the set-up closes it once for the whole database.
    IF has_database_privilege(count_role, current_database(), 'TEMP') THEN
        RAISE EXCEPTION 'the count role can create temporary tables: REVOKE TEMPORARY ON DATABASE % FROM PUBLIC (and GRANT it back to the roles that need it), see docs/operations/runbook.md', current_database();
    END IF;

    -- The six owner policies exist exactly once, SELECT only, for the view owner only.
    IF (
        SELECT count(*) FROM pg_policy pol
          JOIN pg_class c ON c.oid = pol.polrelid
         WHERE pol.polname = 'yulalab_count_view_read'
           AND c.relnamespace = target_schema::regnamespace
           AND pol.polcmd = 'r'
           AND pol.polroles = ARRAY[view_owner::regrole::oid]
           AND c.relname IN ('attributions', 'leads', 'event_outbox', 'data_requests',
                             'request_gate_buckets', 'request_gate_salts')
    ) <> 6 THEN
        RAISE EXCEPTION 'purge views policy check failed (six SELECT policies, view owner only)';
    END IF;

    -- purge_expired: invoker rights, pinned search_path, EXECUTE for the purge role only.
    FOR grantee_name IN
        SELECT role.rolname
          FROM pg_proc proc
          CROSS JOIN LATERAL aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) acl
          JOIN pg_roles role ON role.oid = acl.grantee
         WHERE proc.pronamespace = target_schema::regnamespace
           AND proc.proname = 'purge_expired'
           AND acl.grantee <> proc.proowner
           AND acl.privilege_type = 'EXECUTE'
           AND role.rolname <> purge_role
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %I.purge_expired(boolean, timestamptz) FROM %I', target_schema, grantee_name);
    END LOOP;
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
    IF current_setting('yulalab.took_membership_0010', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0010', 'off', true);
    END IF;
END
$$;
