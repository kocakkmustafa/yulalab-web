-- YL-061 for YL-062a: how many mails left in each hour, in two numbers (`verification`, `staff`). A month limit of the mail
-- provider needs a count that outlives the queue rows (30 days). No address, no request, no lead: an hour and two numbers.
-- What it is for and who counts: docs/operations/mail-quotas.md, src/server/mail-count.ts.
--
-- Rights: the mail role reads, adds an hour and changes the two numbers, not the hour. The form role reads. The purge role
-- sees and deletes only hours that began more than 62 days ago, and reads the hour alone. 62 days are written as 1488 hours,
-- because a day of the session's time zone can be 23 or 25 hours long.
-- One right besides the table: the mail role reads the page language of a lead (leads.display_locale), so that the note to
-- our own inbox can say in which language to answer. The code that reads it looks for the right first. Running 0020 again
-- takes that right back: the note then leaves without the language, until 0021 has run again.
--
-- The deletion is part of the same file, so that the table is never without one: purge_expired(), purge_due_schedule and
-- purge_pending_counts get one more target, `mail_quota_hours`. Their definitions are changed in place, each text exactly once or
-- the file stops (as 0018 does), so that the retention periods of the other tables stay written in 0017 alone. The clock
-- of the caller is never ahead of the database's, in the dry run too (a forecast more than five minutes ahead excepted).
-- The daily route /api/purge has its own step for the table.
--
-- APPLY ORDER: ... 0020 -> 0021, as the table owner, with the five settings yulalab.*_role and the view-owner membership
-- exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). The site may be running: no table it uses is locked
-- (when it runs again, this one is, for a moment: a mail that leaves then may go uncounted, with a log line), and code
-- without this table behaves as before. Running it again is safe. After it never run 0017 or 0018, except as the rollback.
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here: the runner
-- owns the transaction, psql needs --single-transaction, and the file stops at once without it.
-- Rollback (manual, a founder/ops step; discards the counts and nothing else): where 0022 has been applied, take it back
-- first (its own header says how), or purge_expired() forgets its table. No month limit may be configured
-- (MAIL_QUOTA_MONTH); the code notices the missing table by itself. Run
-- 0017 and 0018 again, then
--   DROP TABLE mail_quota_hours;
-- in this order and never with CASCADE: that would take the purge views along and stop the deletion of personal data.
-- purge_pending_counts keeps a row for this target; it then counts 0. The mail role keeps the right on leads.display_locale;
-- 0020 again takes it back.

SELECT set_config('yulalab.one_transaction_0021', 'on', true);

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
        RAISE EXCEPTION 'unsafe mail-quota-hours target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0021', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0021 in one transaction (psql --single-transaction)';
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
       OR coalesce(obj_description(purge_fn, 'pg_proc'), '') !~ '^yulalab:migration=(0018|0021|0022):'
       OR to_regprocedure(format('%I.guard_data_request_change()', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0020 before 0021';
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
    IF to_regclass(format('%I.mail_quota_hours', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.mail_quota_hours', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0021:' THEN
        RAISE EXCEPTION 'mail_quota_hours exists but is not the table of 0021';
    END IF;

    -- 1) The table, with nobody's right but the ones below.
    CREATE TABLE IF NOT EXISTS mail_quota_hours (
        hour timestamptz PRIMARY KEY,
        verification int NOT NULL DEFAULT 0 CHECK (verification >= 0),
        staff int NOT NULL DEFAULT 0 CHECK (staff >= 0),
        CONSTRAINT mail_quota_hour_is_a_start CHECK (isfinite(hour) AND hour = date_trunc('hour', hour, 'UTC'))
    );
    COMMENT ON TABLE mail_quota_hours IS 'yulalab:migration=0021:mail-quota-hours';
    ALTER TABLE mail_quota_hours ENABLE ROW LEVEL SECURITY;
    ALTER TABLE mail_quota_hours FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE mail_quota_hours FROM PUBLIC;
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE mail_quota_hours FROM %I', name);
        END IF;
    END LOOP;
    FOR policy_name IN SELECT polname FROM pg_policy WHERE polrelid = 'mail_quota_hours'::regclass LOOP
        EXECUTE format('DROP POLICY %I ON mail_quota_hours', policy_name);
    END LOOP;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (verification, staff) ON TABLE mail_quota_hours TO %I', mail_role);
    EXECUTE format('CREATE POLICY yulalab_mail_access ON mail_quota_hours FOR ALL TO %I USING (true) WITH CHECK (hour <= now())', mail_role);
    EXECUTE format('GRANT SELECT ON TABLE mail_quota_hours TO %I', intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_select ON mail_quota_hours FOR SELECT TO %I USING (true)', intake_role);
    EXECUTE format('GRANT SELECT (hour), DELETE ON TABLE mail_quota_hours TO %I', purge_role);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_access ON mail_quota_hours FOR ALL TO %I
                    USING (hour <= now() - interval '1488 hours')$policy$, purge_role);
    EXECUTE format('GRANT SELECT (display_locale) ON TABLE leads TO %I', mail_role);
    -- The owner of the two purge views reads the date and nothing else.
    EXECUTE format('GRANT SELECT (hour) ON TABLE mail_quota_hours TO %I', view_owner);
    EXECUTE format('CREATE POLICY yulalab_count_view_read ON mail_quota_hours FOR SELECT TO %I USING (true)', view_owner);

    -- With only pg_catalog in the path the stored texts name every table with its schema.
    PERFORM set_config('search_path', 'pg_catalog, pg_temp', true);

    -- 2) The two views, as their owner (the right to SET ROLE is taken for this transaction only, as in 0017).
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0021', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    definition := pg_get_viewdef(schedule);
    IF strpos(definition, '''mail_quota_hours''') = 0 THEN
        EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s UNION ALL
                        SELECT ''mail_quota_hours''::text, (q.hour + interval ''1488 hours''), NULL::timestamptz FROM %I.mail_quota_hours AS q',
                       target_schema, 'purge_due_schedule', rtrim(definition, E'; \n'), target_schema);
        EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, obj_description(schedule, 'pg_class') || '+0021');
    END IF;
    definition := pg_get_viewdef(counts);
    IF strpos(definition, '''mail_quota_hours''') = 0 THEN
        IF (length(definition) - length(replace(definition, '::text)) t(target)', ''))) <> length('::text)) t(target)') THEN
            RAISE EXCEPTION 'purge_pending_counts is not the view of 0010';
        END IF;
        EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s', target_schema, 'purge_pending_counts',
                       replace(definition, '::text)) t(target)', '::text), (''mail_quota_hours''::text)) t(target)'));
    END IF;
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    -- 3) The function: owner, rights, search_path and every other line stay.
    definition := pg_get_functiondef(purge_fn);
    IF strpos(definition, '''mail_quota_hours''') = 0 THEN
        FOREACH change SLICE 1 IN ARRAY ARRAY[
            [')) AS t(name)', '), (''mail_quota_hours'')) AS t(name)'],
            [') AND as_of <= now() + interval ''5 minutes''', ', ''mail_quota_hours'') AND as_of <= now() + interval ''5 minutes'''],
            ['    n_salts bigint := 0;', E'    n_salts bigint := 0;\n    n_quota bigint := 0;'],
            ['    SELECT count(*) INTO n_salts FROM removed;',
             format(E'    SELECT count(*) INTO n_salts FROM removed;\n\n    WITH removed AS (\n        DELETE FROM %I.mail_quota_hours\n'
                 || E'         WHERE hour <= least(as_of, now()) - interval ''1488 hours'' RETURNING 1\n    )\n    SELECT count(*) INTO n_quota FROM removed;', target_schema)],
            ['(''request_gate_salts''::text, n_salts)', E'(''request_gate_salts''::text, n_salts),\n        (''mail_quota_hours''::text, n_quota)']
        ] LOOP
            IF (length(definition) - length(replace(definition, change[1], ''))) <> length(change[1]) THEN
                RAISE EXCEPTION 'purge_expired is not the function of 0020 (looked for: %)', change[1];
            END IF;
            definition := replace(definition, change[1], change[2]);
        END LOOP;
        EXECUTE definition;
        EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema, 'yulalab:migration=0021:mail-quota-hours');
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
    IF has_table_privilege(mail_role, 'mail_quota_hours', 'UPDATE, DELETE, TRUNCATE')
       OR has_column_privilege(mail_role, 'mail_quota_hours', 'hour', 'UPDATE')
       OR has_any_column_privilege(intake_role, 'mail_quota_hours', 'INSERT, UPDATE')
       OR has_table_privilege(intake_role, 'mail_quota_hours', 'DELETE, TRUNCATE')
       OR has_any_column_privilege(purge_role, 'mail_quota_hours', 'INSERT, UPDATE')
       OR has_table_privilege(purge_role, 'mail_quota_hours', 'SELECT, TRUNCATE')
       OR has_table_privilege(count_role, 'mail_quota_hours', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
       OR has_any_column_privilege(count_role, 'mail_quota_hours', 'SELECT')
       OR has_table_privilege(view_owner, 'mail_quota_hours', 'INSERT, UPDATE, DELETE, TRUNCATE')
       OR has_table_privilege(mail_role, 'leads', 'SELECT') THEN
        RAISE EXCEPTION 'a role holds a wider right on mail_quota_hours or leads (granted by another role, or through PUBLIC)';
    END IF;
    IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'mail_quota_hours'::regclass AND NOT 0 = ANY(polroles)) <> 4
       OR NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'mail_quota_hours'::regclass) THEN
        RAISE EXCEPTION 'the row rules of mail_quota_hours are not in place';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE oid IN (schedule, counts) AND relowner = to_regrole(quote_ident(view_owner))
           AND reloptions = ARRAY['security_barrier=true'] AND strpos(pg_get_viewdef(oid), '''mail_quota_hours''') > 0) <> 2
       OR NOT has_table_privilege(purge_role, schedule, 'SELECT') OR has_table_privilege(count_role, schedule, 'SELECT')
       OR NOT has_table_privilege(count_role, counts, 'SELECT') OR has_schema_privilege(view_owner, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'purge view boundary check failed';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p WHERE p.oid = purge_fn
           AND (p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']
                OR strpos(p.prosrc, 'hour <= least(as_of, now()) - interval ''1488 hours''') = 0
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
    IF current_setting('yulalab.took_membership_0021', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0021', 'off', true);
    END IF;
END
$$;
