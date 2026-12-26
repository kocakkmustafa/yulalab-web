-- YL-092: counting visits and page speeds gets a login of its own (the tally role), and a day has room for a fixed number of visits.
--
-- 1) The tally role holds only what the two counting routes need: it adds rows to `attributions`, and reads, adds and raises the speed
--    counters of the running week. It reads no visit and reaches no other table. The form role loses both rights, so counting cannot
--    use the login of the forms even by mistake. The role is made before this file (db/operations/prepare-empty-target.sql, or
--    the text in docs/operations/visit-count.md) with a small CONNECTION LIMIT; without a limit from 1 to 10 this file stops.
-- 2) `visit_day_places` holds eight counters for each day in Istanbul. A trigger of `attributions` takes one place before a visit is stored.
--    It takes a counter that nobody holds at that moment (SKIP LOCKED), so visits do not queue behind each other; two exceptions:
--    the first visit of a day makes the eight rows, and when almost no place is left a visit waits for the one that may take the last.
--    Who waits holds no counter, so visits stored one in a transaction, as the site does, cannot block each other for good.
--    A place is counted up under its row lock and in the transaction that stores the visit. So a day never holds more visits than
--    `day_limit` below: exceeded by 0, whatever the number of servers. When no place is left the row is not stored and there is
--    no error (INSERT 0 0). THE NUMBER STANDS IN ONE PLACE, `day_limit` in take_visit_place(); a later file changes it there.
-- 3) `visit_full_days` tells the count role on which days, and from which minute in Istanbul, no place was left.
--
-- The table holds a day, the number of a counter, how many visits it took and when it became full: no address, no session value, nothing
-- of a visitor. The day is the one the report counts by (created_at in Istanbul). Rows older than 31 days go when the first visit
-- of a new day comes, so the purge does not know this table. Deleting visits gives no place back: their day is over long before.
-- Visits stored before this file ran are not counted: apply it before the visit count is switched on.
--
-- APPLY ORDER: ... 0024 -> 0027 (0025 and 0026 may be there or not), as the table owner, with the five yulalab.*_role settings, the sixth
-- yulalab.tally_role, and the view-owner membership exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). The site may be
-- running; it waits at most 400 ms for `attributions`, then stops with nothing changed: run it again. Running it again after success is
-- safe. After a rerun of 0020 or 0022 run this file again: they give the form role its old rights back, and 0022 removes the row rules
-- of the tally role (counting speeds is refused until then).
-- No BEGIN/COMMIT here: the runner owns the transaction, psql needs --single-transaction, and the file stops at once without it.
--
-- Rollback (manual, a founder/ops step; changes no visit). Counting switched off first; then as the table owner, in one transaction:
--   SET LOCAL lock_timeout = '400ms';
--   DROP TRIGGER attributions_take_place ON attributions; DROP FUNCTION take_visit_place();
--   DROP VIEW visit_full_days; DROP TABLE visit_day_places;
--   DROP POLICY yulalab_tally_insert ON attributions; DROP POLICY yulalab_tally_select ON field_speed_counts;
--   DROP POLICY yulalab_tally_insert ON field_speed_counts; DROP POLICY yulalab_tally_update ON field_speed_counts;
--   REVOKE ALL ON attributions, field_speed_counts FROM <tally role>; REVOKE USAGE ON SCHEMA <schema> FROM <tally role>;
-- Only a site older than this file counts with the login of the forms. For such a site also, as 0020 and 0022 had it:
--   GRANT INSERT (event_version, session_id_hash, event_name, product_slug, locale, source, medium, campaign, content, page_path, target_url,
--                 target_category, created_at, purge_at) ON attributions TO <intake role>;
--   GRANT SELECT, INSERT, UPDATE (hits) ON field_speed_counts TO <intake role>;
-- The runner's ledger still says "applied": delete its row for this file before applying it again with the runner
-- (docs/operations/migration-runner.md).

SELECT set_config('yulalab.one_transaction_0027', 'on', true);

DO $mig$
DECLARE
    target_schema text := current_schema();
    owner_name text := current_user;
    intake_role text := nullif(current_setting('yulalab.intake_role', true), '');
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
    count_role text := nullif(current_setting('yulalab.count_role', true), '');
    tally_role text := nullif(current_setting('yulalab.tally_role', true), '');
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    name text;
    running_week constant text := 'week = date_trunc(''week'', now() AT TIME ZONE ''UTC'')::date';
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe tally-login target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0027', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0027 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '400ms', true);
    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, tally_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = owner_name THEN
            RAISE EXCEPTION 'the five yulalab.*_role settings and yulalab.tally_role must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    IF to_regprocedure(format('%I.visit_totals(integer)', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0024 before 0027';
    END IF;
    IF (SELECT relowner FROM pg_class WHERE oid = to_regclass(format('%I.purge_pending_counts', target_schema))) IS DISTINCT FROM to_regrole(quote_ident(view_owner))::oid
       OR NOT has_any_column_privilege(intake_role, 'leads', 'INSERT')
       OR NOT has_any_column_privilege(mail_role, 'event_outbox', 'UPDATE')
       OR NOT has_table_privilege(purge_role, 'leads', 'DELETE')
       OR NOT has_table_privilege(count_role, 'purge_pending_counts', 'SELECT') THEN
        RAISE EXCEPTION 'a yulalab.*_role setting does not name the role of 0004 or 0008';
    END IF;
    IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = view_owner)
       OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = to_regrole(quote_ident(view_owner)) AND m.inherit_option)
       OR EXISTS (SELECT 1 FROM unnest(ARRAY[intake_role, mail_role, purge_role, count_role, tally_role]) AS login (role) WHERE pg_has_role(login.role, view_owner, 'MEMBER')) THEN
        RAISE EXCEPTION 'the view owner must have no login, no way past row security and no member that acts with its rights';
    END IF;
    -- The tally role: a plain login, none of the others, in no role, and with few connections. That number is what protects the forms.
    IF tally_role IN (intake_role, mail_role, purge_role, count_role, view_owner)
       OR NOT (SELECT rolcanlogin AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication) FROM pg_roles WHERE rolname = tally_role)
       OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = to_regrole(quote_ident(tally_role))) THEN
        RAISE EXCEPTION 'the tally role must be a plain login of its own, a member of no role';
    END IF;
    IF (SELECT rolconnlimit NOT BETWEEN 1 AND 10 FROM pg_roles WHERE rolname = tally_role) THEN
        RAISE EXCEPTION 'the tally role needs a CONNECTION LIMIT from 1 to 10';
    END IF;
    IF to_regclass(format('%I.visit_day_places', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.visit_day_places', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0027:' THEN
        RAISE EXCEPTION 'visit_day_places exists but is not the table of 0027';
    END IF;

    -- 1) Rights. The columns are the ones of 0020, the period is the one the form role had there.
    LOCK TABLE attributions, field_speed_counts IN SHARE ROW EXCLUSIVE MODE;
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', target_schema, tally_role);
    EXECUTE format('REVOKE ALL ON TABLE attributions, field_speed_counts FROM %I, %I', intake_role, tally_role);
    EXECUTE format('GRANT INSERT (event_version, session_id_hash, event_name, product_slug, locale, source, medium, campaign,
                                  content, page_path, target_url, target_category, created_at, purge_at) ON TABLE attributions TO %I', tally_role);
    DROP POLICY IF EXISTS yulalab_tally_insert ON attributions;
    EXECUTE format($policy$CREATE POLICY yulalab_tally_insert ON attributions FOR INSERT TO %I
                    WITH CHECK (created_at <= now() + interval '15 minutes' AND created_at >= now() - interval '48 hours' AND purge_at <= now() + interval '744 hours')$policy$, tally_role);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (hits) ON TABLE field_speed_counts TO %I', tally_role);
    DROP POLICY IF EXISTS yulalab_tally_select ON field_speed_counts;
    DROP POLICY IF EXISTS yulalab_tally_insert ON field_speed_counts;
    DROP POLICY IF EXISTS yulalab_tally_update ON field_speed_counts;
    EXECUTE format('CREATE POLICY yulalab_tally_select ON field_speed_counts FOR SELECT TO %I USING (%s)', tally_role, running_week);
    EXECUTE format('CREATE POLICY yulalab_tally_insert ON field_speed_counts FOR INSERT TO %I WITH CHECK (%s)', tally_role, running_week);
    EXECUTE format('CREATE POLICY yulalab_tally_update ON field_speed_counts FOR UPDATE TO %I USING (%s) WITH CHECK (%s)', tally_role, running_week, running_week);

    -- 2) The counters of a day. Only the view owner reaches them, through the function and the view below.
    CREATE TABLE IF NOT EXISTS visit_day_places (
        day date NOT NULL,
        place smallint NOT NULL,
        stored integer NOT NULL DEFAULT 0,
        full_at timestamptz,
        PRIMARY KEY (day, place),
        CONSTRAINT visit_day_places_stored_check CHECK (stored >= 0)
    );
    COMMENT ON TABLE visit_day_places IS 'yulalab:migration=0027:visit-day-places';
    ALTER TABLE visit_day_places ENABLE ROW LEVEL SECURITY;
    ALTER TABLE visit_day_places FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE visit_day_places FROM PUBLIC;
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', intake_role, mail_role, purge_role, count_role, tally_role, view_owner] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE visit_day_places FROM %I', name);
        END IF;
    END LOOP;
    EXECUTE format('GRANT SELECT, INSERT (day, place), UPDATE (stored, full_at), DELETE ON TABLE visit_day_places TO %I', view_owner);
    DROP POLICY IF EXISTS yulalab_view_owner_access ON visit_day_places;
    EXECUTE format('CREATE POLICY yulalab_view_owner_access ON visit_day_places FOR ALL TO %I USING (true) WITH CHECK (true)', view_owner);

    -- The function and the view, made by their owner (the right to SET ROLE is taken for this transaction only, as in 0017).
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0027', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format($create$
CREATE OR REPLACE FUNCTION %1$I.take_visit_place()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    day_limit constant integer := 20000; -- visits a day has room for, all servers together; a multiple of 8
    in_place constant integer := day_limit / 8;
    of_day constant date := (NEW.created_at AT TIME ZONE 'Europe/Istanbul')::date;
    mine smallint;
    taken integer;
    wait_for smallint; -- NULL: take a counter that nobody holds
    counters integer;
BEGIN
    LOOP
        -- A row that turns out to be full once it is locked stays locked, to the end of the transaction. A visit that got no place leaves
        -- this block by its own error, which gives such locks back: it waits only while it holds no counter, so two never wait for each other.
        BEGIN
            IF wait_for IS NULL THEN
                -- The emptiest one, so that all eight end together.
                SELECT p.place, p.stored INTO mine, taken FROM %1$I.visit_day_places AS p
                 WHERE p.day = of_day AND p.stored < in_place ORDER BY p.stored, p.place LIMIT 1 FOR UPDATE SKIP LOCKED;
            ELSE
                SELECT p.place, p.stored INTO mine, taken FROM %1$I.visit_day_places AS p WHERE p.day = of_day AND p.place = wait_for FOR UPDATE;
            END IF;
            IF taken < in_place THEN
                -- The row is held, and a new statement sees its newest version.
                UPDATE %1$I.visit_day_places AS p
                   SET stored = p.stored + 1, full_at = CASE WHEN p.stored + 1 >= in_place THEN clock_timestamp() END
                 WHERE p.day = of_day AND p.place = mine;
                RETURN NEW;
            END IF;
            RAISE EXCEPTION USING ERRCODE = 'YL027';
        EXCEPTION WHEN SQLSTATE 'YL027' THEN
            IF wait_for IS NOT NULL THEN
                wait_for := NULL; -- The one waited for is full: another may be free by now, so nobody queues at the next one.
                CONTINUE;
            END IF;
        END;
        -- Nothing was free.
        -- One question for both, so with one view of the table: another first visit may have made the counters since the question above.
        SELECT count(*), min(p.place) FILTER (WHERE p.stored < in_place) INTO counters, wait_for FROM %1$I.visit_day_places AS p WHERE p.day = of_day;
        IF counters > 0 AND wait_for IS NULL THEN
            RETURN NULL; -- Full: the visit is not stored, and that is no error.
        ELSIF counters = 0 THEN
            -- The first visit of the day. Old rows somebody else holds are left to them: a DELETE of several rows has no fixed order.
            DELETE FROM %1$I.visit_day_places AS p WHERE (p.day, p.place) IN (
                SELECT o.day, o.place FROM %1$I.visit_day_places AS o
                 WHERE o.day < (now() AT TIME ZONE 'Europe/Istanbul')::date - 31 AND o.day <> of_day FOR UPDATE SKIP LOCKED);
            INSERT INTO %1$I.visit_day_places (day, place) SELECT of_day, n FROM generate_series(1, 8) AS n ON CONFLICT DO NOTHING;
        END IF;
    END LOOP;
END
$fn$$create$, target_schema);
    EXECUTE format('COMMENT ON FUNCTION %I.take_visit_place() IS %L', target_schema, 'yulalab:migration=0027:take-visit-place');
    EXECUTE format('REVOKE ALL ON FUNCTION %I.take_visit_place() FROM PUBLIC', target_schema);
    -- 3) Full days. A counter that became full after its day had ended took nothing away from that day.
    EXECUTE format($view$CREATE OR REPLACE VIEW %1$I.visit_full_days WITH (security_barrier = true) AS
        SELECT p.day, to_char(max(p.full_at) AT TIME ZONE 'Europe/Istanbul', 'HH24:MI') AS full_from
          FROM %1$I.visit_day_places AS p
         GROUP BY p.day
        HAVING count(*) = count(p.full_at) AND (max(p.full_at) AT TIME ZONE 'Europe/Istanbul')::date <= p.day$view$, target_schema);
    EXECUTE format('COMMENT ON VIEW %I.visit_full_days IS %L', target_schema, 'yulalab:migration=0027:visit-full-days');
    EXECUTE format('REVOKE ALL ON TABLE %I.visit_full_days FROM PUBLIC', target_schema);
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', owner_name, intake_role, mail_role, purge_role, count_role, tally_role] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE %I.visit_full_days FROM %I', target_schema, name);
            EXECUTE format('REVOKE ALL ON FUNCTION %I.take_visit_place() FROM %I', target_schema, name);
        END IF;
    END LOOP;
    EXECUTE format('GRANT SELECT ON TABLE %I.visit_full_days TO %I', target_schema, count_role);
    -- Whoever makes the trigger must be allowed to call the function at that moment; taken back below.
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.take_visit_place() TO %I', target_schema, owner_name);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('CREATE OR REPLACE TRIGGER attributions_take_place BEFORE INSERT ON attributions FOR EACH ROW EXECUTE FUNCTION %I.take_visit_place()', target_schema);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %I.take_visit_place() FROM %I', target_schema, owner_name);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (a right may also come from another role or PUBLIC).
DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    count_role text := current_setting('yulalab.count_role');
    tally_role text := current_setting('yulalab.tally_role');
    view_owner text := current_setting('yulalab.view_owner_role');
BEGIN
    IF has_any_column_privilege(intake_role, 'attributions', 'SELECT, INSERT, UPDATE') OR has_any_column_privilege(intake_role, 'field_speed_counts', 'SELECT, INSERT, UPDATE') THEN
        RAISE EXCEPTION 'the form role can still count';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
                  AND c.relname NOT IN ('attributions', 'field_speed_counts')
                  AND (has_table_privilege(tally_role, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege(tally_role, c.oid, 'SELECT, INSERT, UPDATE')))
       OR has_any_column_privilege(tally_role, 'attributions', 'SELECT, UPDATE') OR has_table_privilege(tally_role, 'attributions', 'DELETE, TRUNCATE')
       OR has_table_privilege(tally_role, 'field_speed_counts', 'UPDATE, DELETE, TRUNCATE') OR has_column_privilege(tally_role, 'field_speed_counts', 'value', 'UPDATE')
       OR has_schema_privilege(tally_role, current_schema(), 'CREATE')
       OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = current_schema()::regnamespace AND p.prosecdef AND has_function_privilege(tally_role, p.oid, 'EXECUTE')) THEN
        RAISE EXCEPTION 'the tally role holds a wider right than it needs';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) acl WHERE c.oid = 'visit_day_places'::regclass AND acl.grantee NOT IN (c.relowner, to_regrole(quote_ident(view_owner))))
       OR NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'visit_day_places'::regclass) THEN
        RAISE EXCEPTION 'visit_day_places boundary check failed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_trigger t ON t.tgfoid = p.oid
         WHERE t.tgrelid = 'attributions'::regclass AND t.tgname = 'attributions_take_place' AND t.tgenabled = 'O'
           AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'] AND p.proowner = to_regrole(quote_ident(view_owner))
           AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl WHERE acl.grantee <> p.proowner)) THEN
        RAISE EXCEPTION 'the trigger of 0027 is not in place';
    END IF;
    IF (SELECT count(*) FROM pg_class c WHERE c.oid = 'visit_full_days'::regclass AND c.relkind = 'v' AND c.relowner = to_regrole(quote_ident(view_owner))
           AND c.reloptions = ARRAY['security_barrier=true']
           AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) acl
                            WHERE acl.grantee <> c.relowner AND (acl.grantee <> to_regrole(quote_ident(count_role)) OR acl.privilege_type <> 'SELECT'))) <> 1
       OR NOT has_table_privilege(count_role, 'visit_full_days', 'SELECT') OR has_schema_privilege(view_owner, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'visit_full_days boundary check failed';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0027', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0027', 'off', true);
    END IF;
END
$$;
