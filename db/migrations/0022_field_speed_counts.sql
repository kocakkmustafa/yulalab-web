-- YL-061 for YL-103a: how often each measured page speed was seen, per week, release, kind of device and kind of page.
-- Only counts: no visitor, no address, no exact page, no time of day, and the checks below refuse anything finer.
-- Description and limits: docs/operations/field-speed.md. The measurement stays switched off; without this table the
-- site behaves as before.
--
-- Rights: the form role reads, adds a row and changes only the number of hits. The mail role gets nothing. The purge role sees
-- and deletes only weeks that began more than 91 days ago (13 weeks from the start of the week), and reads the week alone.
--
-- The deletion is part of the same file, so that the table is never without one: purge_expired(), purge_due_schedule and
-- purge_pending_counts get one more target, `field_speed_counts`. Their definitions are changed in place, each text exactly once or
-- the file stops (as 0018 does), so that the retention periods of the other tables stay written in 0017 alone. The clock
-- of the caller is never ahead of the database's, in the dry run too (a forecast more than five minutes ahead excepted).
-- The daily route /api/purge does not know this table yet: until its step exists, only purge_expired() empties it.
--
-- APPLY ORDER: ... 0021 -> 0022, as the table owner, with the five settings yulalab.*_role and the view-owner membership
-- exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). The site may be running: no table it uses is locked,
-- and no code needs this table. Running it again is safe. After it never run 0017 or 0018, except as the rollback.
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here: the runner
-- owns the transaction, psql needs --single-transaction, and the file stops at once without it.
-- Rollback (manual, a founder/ops step; discards the counts and nothing else): switch the measurement off and deploy, then run
-- 0017, 0018 and 0021 again, then
--   DROP TABLE field_speed_counts;
-- in this order and never with CASCADE: that would take the purge views along and stop the deletion of personal data.
-- purge_pending_counts keeps a row for this target; it then counts 0.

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
    IF to_regclass(format('%I.field_speed_counts', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.field_speed_counts', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0022:' THEN
        RAISE EXCEPTION 'field_speed_counts exists but is not the table of 0022';
    END IF;

    -- 1) The table, with nobody's right but the ones below.
    CREATE TABLE IF NOT EXISTS field_speed_counts (
        week date NOT NULL,
        release text NOT NULL,
        device text NOT NULL,
        page text NOT NULL,
        metric text NOT NULL,
        value integer NOT NULL,
        hits bigint NOT NULL,
        PRIMARY KEY (week, release, device, page, metric, value),
        CONSTRAINT field_speed_week_is_monday CHECK (extract(isodow FROM week) = 1),
        CONSTRAINT field_speed_release_is_a_commit CHECK (release ~ '^[0-9a-f]{40}$'),
        CONSTRAINT field_speed_device_is_coarse CHECK (device IN ('phone', 'tablet', 'desktop')),
        CONSTRAINT field_speed_page_is_a_kind CHECK (page IN ('home', 'products', 'product', 'lab', 'notes', 'note', 'about')),
        CONSTRAINT field_speed_value_is_a_step CHECK (
            (metric = 'cls' AND value BETWEEN 0 AND 100)
            OR (metric = 'inp' AND value BETWEEN 0 AND 2000 AND value % 10 = 0)
            OR (metric = 'lcp' AND value BETWEEN 0 AND 10000 AND value % 100 = 0)
        ),
        CONSTRAINT field_speed_hits_positive CHECK (hits > 0)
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
    EXECUTE format('CREATE POLICY yulalab_intake_select ON field_speed_counts FOR SELECT TO %I USING (true)', intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_insert ON field_speed_counts FOR INSERT TO %I WITH CHECK (true)', intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_update ON field_speed_counts FOR UPDATE TO %I USING (true) WITH CHECK (true)', intake_role);
    EXECUTE format('GRANT SELECT (week), DELETE ON TABLE field_speed_counts TO %I', purge_role);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_access ON field_speed_counts FOR ALL TO %I
                    USING (week < (now() AT TIME ZONE 'UTC')::date - 91)$policy$, purge_role);
    -- The owner of the two purge views reads the date and nothing else.
    EXECUTE format('GRANT SELECT (week) ON TABLE field_speed_counts TO %I', view_owner);
    EXECUTE format('CREATE POLICY yulalab_count_view_read ON field_speed_counts FOR SELECT TO %I USING (true)', view_owner);

    -- With only pg_catalog in the path the stored texts name every table with its schema.
    PERFORM set_config('search_path', 'pg_catalog, pg_temp', true);

    -- 2) The two views, as their owner (the right to SET ROLE is taken for this transaction only, as in 0017).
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
