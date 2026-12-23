-- YL-103: how often each measured page speed was seen, per week, kind of device and kind of page.
-- Only counts: no visitor, no address, no exact page, no version, no time of day, and the checks below refuse anything
-- finer. Of one page load the site counts ONE value (src/server/field-speed.ts), so no two counts belong to the same visit.
-- Description and limits: docs/operations/field-speed.md. The measurement stays switched off; without this table the
-- site behaves as before.
--
-- Rights: the form role reaches the RUNNING week alone; there it reads, adds a row and changes only the number of hits. The
-- mail role gets nothing. The purge role sees and deletes only weeks that began more than 91 days ago (13 weeks from the
-- start of the week), and reads the week alone; purge_due_schedule shows it the due date of every row, running week included.
-- The numbers leave the table through one view, field_speed_report, for the count role of 0008: the 75th percentile and the
-- sample size in tens, and only where at least 100 values were counted. Smaller counts are not in it, not even as a number,
-- and neither is the running week.
--
-- The deletion is part of the same file, so that the table is never without one: purge_expired(), purge_due_schedule and
-- purge_pending_counts get one more target, `field_speed_counts`. Their definitions are changed in place, each text exactly once or
-- the file stops (as 0018 does), so that the retention periods of the other tables stay written in 0017 alone. The clock
-- of the caller is never ahead of the database's, in the dry run too (a forecast more than five minutes ahead excepted).
-- The daily route /api/purge has its own step for the table.
--
-- APPLY ORDER: ... 0021 -> 0022, as the table owner, with the five settings yulalab.*_role and the view-owner membership
-- exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). The site may be running: no table that
-- was there before is locked, and no code needs this one. Running it again is safe; this table is then locked for a moment. After it never run 0017 or 0018, except as the rollback.
-- No BEGIN/COMMIT here: the runner owns the transaction, psql needs --single-transaction, and the file stops at once without it.
-- Rollback (manual, a founder/ops step; discards the counts and nothing else): switch the measurement off and deploy, then run
-- 0017, 0018 and 0021 again, then
--   DROP VIEW field_speed_report;
--   DROP TABLE field_speed_counts;
-- in this order and never with CASCADE: that would take the purge views along and stop the deletion of personal data.
-- purge_pending_counts keeps a row for this target; it then counts 0. The runner's ledger still says "applied": delete its row
-- for this file before applying it again with the runner (docs/operations/migration-runner.md). Take 0022 back before 0021:
-- the rollback of 0021 alone makes purge_expired() forget this table until 0021 and 0022 have run again.

SELECT set_config('yulalab.one_transaction_0022', 'on', true);

DO $mig$
DECLARE
    target_schema text := current_schema();
    owner_name text := current_user;
    intake_role text := nullif(current_setting('yulalab.intake_role', true), '');
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
    count_role text := nullif(current_setting('yulalab.count_role', true), '');
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    name text;
    schedule regclass;
    counts regclass;
    purge_fn regprocedure;
    definition text;
    change text[];
    policy_name text;
    running_week constant text := 'week = date_trunc(''week'', now() AT TIME ZONE ''UTC'')::date';
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe field-speed-counts target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0022', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0022 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '5s', true);
    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = owner_name THEN
            RAISE EXCEPTION 'the five yulalab.*_role settings must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    schedule := to_regclass(format('%I.purge_due_schedule', target_schema));
    counts := to_regclass(format('%I.purge_pending_counts', target_schema));
    purge_fn := to_regprocedure(format('%I.purge_expired(boolean, timestamptz)', target_schema));
    IF schedule IS NULL OR counts IS NULL OR purge_fn IS NULL
       OR coalesce(obj_description(purge_fn, 'pg_proc'), '') !~ '^yulalab:migration=(0021|0022):'
       OR to_regprocedure(format('%I.guard_data_request_change()', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0021 before 0022';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE oid IN (schedule, counts) AND relowner = to_regrole(quote_ident(view_owner))) <> 2
       OR NOT has_function_privilege(purge_role, purge_fn, 'EXECUTE')
       OR NOT has_table_privilege(count_role, counts, 'SELECT')
       OR NOT has_any_column_privilege(intake_role, 'leads', 'INSERT')
       OR NOT has_any_column_privilege(mail_role, 'event_outbox', 'UPDATE') THEN
        RAISE EXCEPTION 'a yulalab.*_role setting does not name the role of 0004 or 0008';
    END IF;
    IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = view_owner)
       OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = to_regrole(quote_ident(view_owner)) AND m.inherit_option)
       OR EXISTS (SELECT 1 FROM unnest(ARRAY[intake_role, mail_role, purge_role, count_role]) AS login (role) WHERE pg_has_role(login.role, view_owner, 'MEMBER')) THEN
        RAISE EXCEPTION 'the view owner must have no login, no way past row security and no member that acts with its rights';
    END IF;
    IF to_regclass(format('%I.field_speed_counts', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.field_speed_counts', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0022:' THEN
        RAISE EXCEPTION 'field_speed_counts exists but is not the table of 0022';
    END IF;

    -- 1) The table, with nobody's right but the ones below.
    CREATE TABLE IF NOT EXISTS field_speed_counts (
        week date NOT NULL,
        device text NOT NULL,
        page text NOT NULL,
        metric text NOT NULL,
        value integer NOT NULL,
        hits bigint NOT NULL,
        PRIMARY KEY (week, device, page, metric, value),
        CONSTRAINT field_speed_week_is_monday CHECK (extract(isodow FROM week) = 1),
        CONSTRAINT field_speed_device_is_coarse CHECK (device IN ('phone', 'tablet', 'desktop')),
        CONSTRAINT field_speed_page_is_a_kind CHECK (page IN ('home', 'products', 'product', 'lab', 'notes', 'note', 'about')),
        CONSTRAINT field_speed_value_is_a_step CHECK (
            (metric = 'cls' AND value BETWEEN 0 AND 100)
            OR (metric = 'inp' AND value BETWEEN 0 AND 2000 AND value % 10 = 0)
            OR (metric = 'lcp' AND value BETWEEN 0 AND 10000 AND value % 100 = 0)
        ),
        CONSTRAINT field_speed_hits_positive CHECK (hits BETWEEN 1 AND 1000000000)
    );
    COMMENT ON TABLE field_speed_counts IS 'yulalab:migration=0022:field-speed-counts';
    ALTER TABLE field_speed_counts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE field_speed_counts FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE field_speed_counts FROM PUBLIC;
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE field_speed_counts FROM %I', name);
        END IF;
    END LOOP;
    FOR policy_name IN SELECT polname FROM pg_policy WHERE polrelid = 'field_speed_counts'::regclass LOOP
        EXECUTE format('DROP POLICY %I ON field_speed_counts', policy_name);
    END LOOP;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (hits) ON TABLE field_speed_counts TO %I', intake_role);
    -- No older week can be read, filled in later or changed by the site.
    EXECUTE format('CREATE POLICY yulalab_intake_select ON field_speed_counts FOR SELECT TO %I USING (%s)', intake_role, running_week);
    EXECUTE format('CREATE POLICY yulalab_intake_insert ON field_speed_counts FOR INSERT TO %I WITH CHECK (%s)', intake_role, running_week);
    EXECUTE format('CREATE POLICY yulalab_intake_update ON field_speed_counts FOR UPDATE TO %I USING (%s) WITH CHECK (%s)', intake_role, running_week, running_week);
    EXECUTE format('GRANT SELECT (week), DELETE ON TABLE field_speed_counts TO %I', purge_role);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_access ON field_speed_counts FOR ALL TO %I
                    USING (week < (now() AT TIME ZONE 'UTC')::date - 91)$policy$, purge_role);
    -- The owner of the views (no login): the two purge views need the week, the report the numbers.
    EXECUTE format('GRANT SELECT ON TABLE field_speed_counts TO %I', view_owner);
    EXECUTE format('CREATE POLICY yulalab_count_view_read ON field_speed_counts FOR SELECT TO %I USING (true)', view_owner);

    -- With only pg_catalog in the path the stored texts name every table with its schema.
    PERFORM set_config('search_path', 'pg_catalog, pg_temp', true);

    -- 2) The two purge views and the report, as their owner (the right to SET ROLE is taken for this transaction only, as in 0017).
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0022', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    definition := pg_get_viewdef(schedule);
    IF strpos(definition, '''field_speed_counts''') = 0 THEN
        EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s UNION ALL
                        SELECT ''field_speed_counts''::text, ((q.week + 92)::timestamp AT TIME ZONE ''UTC''), NULL::timestamptz FROM %I.field_speed_counts AS q',
                       target_schema, 'purge_due_schedule', rtrim(definition, E'; \n'), target_schema);
        EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, obj_description(schedule, 'pg_class') || '+0022');
    END IF;
    definition := pg_get_viewdef(counts);
    IF strpos(definition, '''field_speed_counts''') = 0 THEN
        IF (length(definition) - length(replace(definition, '::text)) t(target)', ''))) <> length('::text)) t(target)') THEN
            RAISE EXCEPTION 'purge_pending_counts is not the view of 0010';
        END IF;
        EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s', target_schema, 'purge_pending_counts',
                       replace(definition, '::text)) t(target)', '::text), (''field_speed_counts''::text)) t(target)'));
    END IF;
    -- The report: the four full weeks before the running one. The running week is left out, so that reading it every day does
    -- not show what one day added. page = 'all' is every kind together.
    EXECUTE format($view$CREATE OR REPLACE VIEW %1$I.field_speed_report WITH (security_barrier = true) AS
        WITH steps AS (
            SELECT CASE WHEN grouping(c.page) = 1 THEN 'all' ELSE c.page END AS page, c.device, c.metric, c.value, sum(c.hits) AS hits
              FROM %1$I.field_speed_counts AS c
             WHERE c.week >= date_trunc('week', now() AT TIME ZONE 'UTC')::date - 28 AND c.week < date_trunc('week', now() AT TIME ZONE 'UTC')::date
             GROUP BY c.device, c.metric, c.value, ROLLUP (c.page)
        ), running AS (
            SELECT s.page, s.device, s.metric, s.value,
                   sum(s.hits) OVER (PARTITION BY s.page, s.device, s.metric) AS sample,
                   sum(s.hits) OVER (PARTITION BY s.page, s.device, s.metric ORDER BY s.value) AS within
              FROM steps AS s
        )
        SELECT r.page, r.device, r.metric, min(r.value) AS p75, (floor(r.sample / 10) * 10)::bigint AS sample
          FROM running AS r
         WHERE r.sample >= 100 AND r.within * 4 >= r.sample * 3
         GROUP BY r.page, r.device, r.metric, r.sample$view$, target_schema);
    EXECUTE format('COMMENT ON VIEW %I.field_speed_report IS %L', target_schema, 'yulalab:migration=0022:field-speed-report');
    EXECUTE format('REVOKE ALL ON TABLE %I.field_speed_report FROM PUBLIC', target_schema);
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', owner_name, intake_role, mail_role, purge_role, count_role] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE %I.field_speed_report FROM %I', target_schema, name);
        END IF;
    END LOOP;
    EXECUTE format('GRANT SELECT ON TABLE %I.field_speed_report TO %I', target_schema, count_role);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    -- 3) The function: owner, rights, search_path and every other line stay.
    definition := pg_get_functiondef(purge_fn);
    IF strpos(definition, '''field_speed_counts''') = 0 THEN
        FOREACH change SLICE 1 IN ARRAY ARRAY[
            [')) AS t(name)', '), (''field_speed_counts'')) AS t(name)'],
            [') AND as_of <= now() + interval ''5 minutes''', ', ''field_speed_counts'') AND as_of <= now() + interval ''5 minutes'''],
            ['    n_quota bigint := 0;', E'    n_quota bigint := 0;\n    n_speed bigint := 0;'],
            ['    SELECT count(*) INTO n_quota FROM removed;',
             format(E'    SELECT count(*) INTO n_quota FROM removed;\n\n    WITH removed AS (\n        DELETE FROM %I.field_speed_counts\n'
                 || E'         WHERE week < (least(as_of, now()) AT TIME ZONE ''UTC'')::date - 91 RETURNING 1\n    )\n    SELECT count(*) INTO n_speed FROM removed;', target_schema)],
            ['(''mail_quota_hours''::text, n_quota)', E'(''mail_quota_hours''::text, n_quota),\n        (''field_speed_counts''::text, n_speed)']
        ] LOOP
            IF (length(definition) - length(replace(definition, change[1], ''))) <> length(change[1]) THEN
                RAISE EXCEPTION 'purge_expired is not the function of 0021 (looked for: %)', change[1];
            END IF;
            definition := replace(definition, change[1], change[2]);
        END LOOP;
        EXECUTE definition;
        EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema, 'yulalab:migration=0022:field-speed-counts');
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended.
DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    mail_role text := current_setting('yulalab.mail_role');
    purge_role text := current_setting('yulalab.purge_role');
    count_role text := current_setting('yulalab.count_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    schedule regclass := 'purge_due_schedule'::regclass;
    counts regclass := 'purge_pending_counts'::regclass;
    purge_fn regprocedure := format('%I.purge_expired(boolean, timestamptz)', current_schema())::regprocedure;
BEGIN
    IF has_table_privilege(intake_role, 'field_speed_counts', 'UPDATE, DELETE, TRUNCATE')
       OR has_column_privilege(intake_role, 'field_speed_counts', 'value', 'UPDATE')
       OR has_any_column_privilege(mail_role, 'field_speed_counts', 'SELECT, INSERT, UPDATE')
       OR has_table_privilege(mail_role, 'field_speed_counts', 'DELETE, TRUNCATE')
       OR has_any_column_privilege(purge_role, 'field_speed_counts', 'INSERT, UPDATE')
       OR has_table_privilege(purge_role, 'field_speed_counts', 'SELECT, TRUNCATE')
       OR has_table_privilege(count_role, 'field_speed_counts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
       OR has_any_column_privilege(count_role, 'field_speed_counts', 'SELECT')
       OR has_table_privilege(view_owner, 'field_speed_counts', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
        RAISE EXCEPTION 'a role holds a wider right on field_speed_counts (granted by another role, or through PUBLIC)';
    END IF;
    IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'field_speed_counts'::regclass AND NOT 0 = ANY(polroles)) <> 5
       OR NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'field_speed_counts'::regclass) THEN
        RAISE EXCEPTION 'the row rules of field_speed_counts are not in place';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE oid IN (schedule, counts) AND relowner = to_regrole(quote_ident(view_owner))
           AND reloptions = ARRAY['security_barrier=true'] AND strpos(pg_get_viewdef(oid), '''field_speed_counts''') > 0) <> 2
       OR NOT has_table_privilege(purge_role, schedule, 'SELECT') OR has_table_privilege(count_role, schedule, 'SELECT')
       OR NOT has_table_privilege(count_role, counts, 'SELECT') OR has_schema_privilege(view_owner, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'purge view boundary check failed';
    END IF;
    IF (SELECT count(*) FROM pg_class c WHERE c.oid = 'field_speed_report'::regclass AND c.relkind = 'v'
           AND c.relowner = to_regrole(quote_ident(view_owner)) AND c.reloptions = ARRAY['security_barrier=true']
           AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) acl
                            WHERE acl.grantee <> c.relowner AND (acl.grantee <> to_regrole(quote_ident(count_role)) OR acl.privilege_type <> 'SELECT'))) <> 1
       OR NOT has_table_privilege(count_role, 'field_speed_report', 'SELECT') THEN
        RAISE EXCEPTION 'field_speed_report boundary check failed';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p WHERE p.oid = purge_fn
           AND (p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']
                OR strpos(p.prosrc, 'week < (least(as_of, now()) AT TIME ZONE ''UTC'')::date - 91') = 0
                OR NOT has_function_privilege(purge_role, p.oid, 'EXECUTE')
                OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                            WHERE acl.grantee NOT IN (p.proowner, to_regrole(quote_ident(purge_role)))))
    ) THEN
        RAISE EXCEPTION 'purge_expired function boundary check failed';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0022', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0022', 'off', true);
    END IF;
END
$$;
