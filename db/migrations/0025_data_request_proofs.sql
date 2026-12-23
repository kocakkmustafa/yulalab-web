-- YL-063: what stays of a handled data request, and the job that removes it.
-- Three values and no more: the number of the request, the day it was closed (UTC) and the result, one word of a fixed list.
-- No name, no address, no text, no staff id, no product, and no hash of any of them. The request itself keeps its own, shorter
-- periods (0013, 0017); once it is deleted the number leads to nothing in this database.
-- Description, how to read it and its limits: docs/operations/data-request-proof.md.
--
-- The database writes the row itself, in the transaction that closes the request (a trigger on data_requests). So every way
-- of closing leaves one: the site before and after this change, the functions of 0023, a statement by hand. A request that is
-- never closed leaves none, and neither do those closed before this file. The result comes from the setting
-- yulalab.request_result of that transaction; without it the row says 'not_stated'. Another word is refused by the check, and then the
-- request stays open. A row is never changed afterwards.
--
-- Rights: the form, mail and count roles get nothing. The row is written with the rights of the view owner of 0008 (no login),
-- and only for the running day. The purge role reads the day alone and sees and deletes only rows closed three years ago or
-- longer (to the day; 29 February ends on 28 February). No login reads the number or the
-- result: the table owner lifts the row rules for one transaction to look one up (the document says how).
--
-- The deletion is part of the same file, so that the table is never without one: purge_expired(), purge_due_schedule and
-- purge_pending_counts get one more target, `data_request_proofs`, in the way of 0022. The daily route /api/purge has its own step.
--
-- APPLY ORDER: ... 0022 -> 0025, as the table owner, with the five settings yulalab.*_role and the view-owner membership exactly
-- as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). 0023 and 0024 may be there or not. The site may be running and may
-- have the old or the new code. It locks data_requests for a moment, waits at most 400 ms for each lock, and otherwise stops with
-- nothing changed: run it again. Running it again after success is safe and changes no row. After it never run 0012, 0013, 0017,
-- 0018, 0020, 0021 or 0022 alone (0021 and 0022 stop by themselves). If 0020 must run again, the whole way is, without a pause and
-- only the files that were applied: 0020 -> 0017 -> 0018 -> 0021 -> 0022 -> 0023 -> its second step, if done -> 0024 -> 0025.
-- After 0017 or 0018: 0017 -> 0018 -> 0021 -> 0022 -> 0025.
-- No BEGIN/COMMIT here: the runner owns the transaction, psql needs --single-transaction, and the file stops at once without it.
-- Rollback (manual, a founder/ops step; discards the proofs and nothing else), as the table owner, in one transaction, with the same settings:
--   SET LOCAL lock_timeout = '400ms';
--   DROP TRIGGER data_requests_keep_proof ON data_requests;
-- then 0017, 0018, 0021 and 0022 again, then
--   DROP FUNCTION keep_data_request_proof();
--   DROP TABLE data_request_proofs;
-- in this order and never with CASCADE: that would take the purge views along and stop the deletion of personal data.
-- purge_pending_counts keeps a row for this target; it then counts 0. The runner's ledger still says "applied": delete its row
-- for this file before applying it again with the runner (docs/operations/migration-runner.md). Take 0025 back before 0022 and 0021.

SELECT set_config('yulalab.one_transaction_0025', 'on', true);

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
        RAISE EXCEPTION 'unsafe data-request-proofs target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0025', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0025 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '400ms', true);
    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = owner_name THEN
            RAISE EXCEPTION 'the five yulalab.*_role settings must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    schedule := to_regclass(format('%I.purge_due_schedule', target_schema));
    counts := to_regclass(format('%I.purge_pending_counts', target_schema));
    purge_fn := to_regprocedure(format('%I.purge_expired(boolean, timestamptz)', target_schema));
    IF schedule IS NULL OR counts IS NULL OR purge_fn IS NULL
       OR coalesce(obj_description(purge_fn, 'pg_proc'), '') !~ '^yulalab:migration=(0022|0025):'
       OR to_regclass(format('%I.field_speed_counts', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0022 before 0025';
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
    IF to_regclass(format('%I.data_request_proofs', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.data_request_proofs', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0025:' THEN
        RAISE EXCEPTION 'data_request_proofs exists but is not the table of 0025';
    END IF;

    -- The one table the site uses, first: what can wait for the running site waits here, before anything is changed.
    LOCK TABLE data_requests IN SHARE ROW EXCLUSIVE MODE;

    -- 1) The table, with nobody's right but the ones below.
    CREATE TABLE IF NOT EXISTS data_request_proofs (
        request_number uuid PRIMARY KEY,
        closed_on date NOT NULL CONSTRAINT data_request_proof_day_is_real CHECK (isfinite(closed_on)),
        result text NOT NULL CONSTRAINT data_request_proof_result_is_listed
            CHECK (result IN ('fulfilled', 'partly_fulfilled', 'nothing_held', 'refused', 'not_stated'))
    );
    COMMENT ON TABLE data_request_proofs IS 'yulalab:migration=0025:data-request-proofs';
    ALTER TABLE data_request_proofs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE data_request_proofs FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE data_request_proofs FROM PUBLIC;
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE data_request_proofs FROM %I', name);
        END IF;
    END LOOP;
    FOR policy_name IN SELECT polname FROM pg_policy WHERE polrelid = 'data_request_proofs'::regclass LOOP
        EXECUTE format('DROP POLICY %I ON data_request_proofs', policy_name);
    END LOOP;
    EXECUTE format('GRANT SELECT (closed_on), INSERT (request_number, closed_on, result) ON TABLE data_request_proofs TO %I', view_owner);
    EXECUTE format('CREATE POLICY yulalab_count_view_read ON data_request_proofs FOR SELECT TO %I USING (true)', view_owner);
    EXECUTE format($policy$CREATE POLICY yulalab_proof_of_today ON data_request_proofs FOR INSERT TO %I
                    WITH CHECK (closed_on = (now() AT TIME ZONE 'UTC')::date)$policy$, view_owner);
    EXECUTE format('GRANT SELECT (closed_on), DELETE ON TABLE data_request_proofs TO %I', purge_role);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_access ON data_request_proofs FOR ALL TO %I
                    USING (closed_on + interval '3 years' <= (now() AT TIME ZONE 'UTC')::date)$policy$, purge_role);

    -- With only pg_catalog in the path the stored texts name every table with its schema.
    PERFORM set_config('search_path', 'pg_catalog, pg_temp', true);

    -- 2) The function behind the trigger and the two purge views, as their owner (the right to SET ROLE is taken for this
    -- transaction only, as in 0017).
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0025', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format($create$
CREATE OR REPLACE FUNCTION %1$I.keep_data_request_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    INSERT INTO %1$I.data_request_proofs (request_number, closed_on, result)
    VALUES (NEW.id, (now() AT TIME ZONE 'UTC')::date, coalesce(nullif(current_setting('yulalab.request_result', true), ''), 'not_stated'))
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$fn$$create$, target_schema);
    EXECUTE format('COMMENT ON FUNCTION %I.keep_data_request_proof() IS %L', target_schema, 'yulalab:migration=0025:data-request-proofs');
    EXECUTE format('REVOKE ALL ON FUNCTION %I.keep_data_request_proof() FROM PUBLIC', target_schema);
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', intake_role, mail_role, purge_role, count_role] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON FUNCTION %I.keep_data_request_proof() FROM %I', target_schema, name);
        END IF;
    END LOOP;
    -- Asked for when the trigger is made, never when it fires; taken back below.
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.keep_data_request_proof() TO %I', target_schema, owner_name);

    definition := pg_get_viewdef(schedule);
    IF strpos(definition, '''data_request_proofs''') = 0 THEN
        EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s UNION ALL
                        SELECT ''data_request_proofs''::text, ((p.closed_on + interval ''3 years'') AT TIME ZONE ''UTC''), NULL::timestamptz FROM %I.data_request_proofs AS p',
                       target_schema, 'purge_due_schedule', rtrim(definition, E'; \n'), target_schema);
        EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, obj_description(schedule, 'pg_class') || '+0025');
    END IF;
    definition := pg_get_viewdef(counts);
    IF strpos(definition, '''data_request_proofs''') = 0 THEN
        IF (length(definition) - length(replace(definition, '::text)) t(target)', ''))) <> length('::text)) t(target)') THEN
            RAISE EXCEPTION 'purge_pending_counts is not the view of 0010';
        END IF;
        EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s', target_schema, 'purge_pending_counts',
                       replace(definition, '::text)) t(target)', '::text), (''data_request_proofs''::text)) t(target)'));
    END IF;

    -- 3) The trigger, by the owner of the table. It fires once per request: only when the closing time is set.
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('CREATE OR REPLACE TRIGGER data_requests_keep_proof AFTER UPDATE ON %1$I.data_requests
                    FOR EACH ROW WHEN (OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL)
                    EXECUTE FUNCTION %1$I.keep_data_request_proof()', target_schema);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.keep_data_request_proof() FROM %I', target_schema, owner_name);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    -- 4) The purge function: owner, rights, search_path and every other line stay.
    definition := pg_get_functiondef(purge_fn);
    IF strpos(definition, '''data_request_proofs''') = 0 THEN
        FOREACH change SLICE 1 IN ARRAY ARRAY[
            [')) AS t(name)', '), (''data_request_proofs'')) AS t(name)'],
            [') AND as_of <= now() + interval ''5 minutes''', ', ''data_request_proofs'') AND as_of <= now() + interval ''5 minutes'''],
            ['    n_speed bigint := 0;', E'    n_speed bigint := 0;\n    n_proofs bigint := 0;'],
            ['    SELECT count(*) INTO n_speed FROM removed;',
             format(E'    SELECT count(*) INTO n_speed FROM removed;\n\n    WITH removed AS (\n        DELETE FROM %I.data_request_proofs\n'
                 || E'         WHERE closed_on + interval ''3 years'' <= (least(as_of, now()) AT TIME ZONE ''UTC'')::date RETURNING 1\n    )\n    SELECT count(*) INTO n_proofs FROM removed;', target_schema)],
            ['(''field_speed_counts''::text, n_speed)', E'(''field_speed_counts''::text, n_speed),\n        (''data_request_proofs''::text, n_proofs)']
        ] LOOP
            IF (length(definition) - length(replace(definition, change[1], ''))) <> length(change[1]) THEN
                RAISE EXCEPTION 'purge_expired is not the function of 0022 (looked for: %)', change[1];
            END IF;
            definition := replace(definition, change[1], change[2]);
        END LOOP;
        EXECUTE definition;
        EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema, 'yulalab:migration=0025:data-request-proofs');
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (a right may also come from another role or PUBLIC).
DO $$
DECLARE
    purge_role text := current_setting('yulalab.purge_role');
    count_role text := current_setting('yulalab.count_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    name text;
    schedule regclass := 'purge_due_schedule'::regclass;
    counts regclass := 'purge_pending_counts'::regclass;
    purge_fn regprocedure := format('%I.purge_expired(boolean, timestamptz)', current_schema())::regprocedure;
    proof_fn regprocedure := format('%I.keep_data_request_proof()', current_schema())::regprocedure;
BEGIN
    IF (SELECT string_agg(attname || ' ' || format_type(atttypid, atttypmod), ', ' ORDER BY attnum) FROM pg_attribute
         WHERE attrelid = 'data_request_proofs'::regclass AND attnum > 0 AND NOT attisdropped) IS DISTINCT FROM 'request_number uuid, closed_on date, result text' THEN
        RAISE EXCEPTION 'data_request_proofs holds something else than the three values';
    END IF;
    FOREACH name IN ARRAY ARRAY[current_setting('yulalab.intake_role'), current_setting('yulalab.mail_role'), count_role] LOOP
        IF has_any_column_privilege(name, 'data_request_proofs', 'SELECT, INSERT, UPDATE')
           OR has_table_privilege(name, 'data_request_proofs', 'DELETE, TRUNCATE') THEN
            RAISE EXCEPTION 'a role without any right on data_request_proofs holds one';
        END IF;
    END LOOP;
    IF has_any_column_privilege(purge_role, 'data_request_proofs', 'INSERT, UPDATE')
       OR has_column_privilege(purge_role, 'data_request_proofs', 'request_number', 'SELECT')
       OR has_column_privilege(purge_role, 'data_request_proofs', 'result', 'SELECT')
       OR has_table_privilege(purge_role, 'data_request_proofs', 'TRUNCATE')
       OR has_any_column_privilege(view_owner, 'data_request_proofs', 'UPDATE')
       OR has_column_privilege(view_owner, 'data_request_proofs', 'request_number', 'SELECT')
       OR has_column_privilege(view_owner, 'data_request_proofs', 'result', 'SELECT')
       OR has_table_privilege(view_owner, 'data_request_proofs', 'DELETE, TRUNCATE') THEN
        RAISE EXCEPTION 'a role holds a wider right on data_request_proofs than it needs';
    END IF;
    IF (SELECT count(*) FROM pg_policy WHERE polrelid = 'data_request_proofs'::regclass AND NOT 0 = ANY(polroles)) <> 3
       OR NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'data_request_proofs'::regclass) THEN
        RAISE EXCEPTION 'the row rules of data_request_proofs are not in place';
    END IF;
    IF (SELECT count(*) FROM pg_proc p WHERE p.oid = proof_fn AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
           AND p.proowner = to_regrole(quote_ident(view_owner))
           AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl WHERE acl.grantee <> p.proowner)) <> 1
       OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'data_requests'::regclass AND tgname = 'data_requests_keep_proof' AND tgfoid = proof_fn AND tgenabled = 'O') <> 1 THEN
        RAISE EXCEPTION 'the trigger that keeps the proof is not in place';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE oid IN (schedule, counts) AND relowner = to_regrole(quote_ident(view_owner))
           AND reloptions = ARRAY['security_barrier=true'] AND strpos(pg_get_viewdef(oid), '''data_request_proofs''') > 0) <> 2
       OR NOT has_table_privilege(purge_role, schedule, 'SELECT') OR has_table_privilege(count_role, schedule, 'SELECT')
       OR NOT has_table_privilege(count_role, counts, 'SELECT') OR has_schema_privilege(view_owner, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'purge view boundary check failed';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p WHERE p.oid = purge_fn
           AND (p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']
                OR strpos(p.prosrc, 'closed_on + interval ''3 years'' <= (least(as_of, now()) AT TIME ZONE ''UTC'')::date') = 0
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
    IF current_setting('yulalab.took_membership_0025', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0025', 'off', true);
    END IF;
END
$$;
