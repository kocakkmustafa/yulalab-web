-- YL-061f: the purge deletes request counts and spent proofs (request_gate_buckets) and old day salts
-- (request_gate_salts) only once they have ENDED, and the database itself holds the purge role to that.
--
-- Until now the role could delete every row of the two tables, also a count that still limits someone and a proof that
-- could be used again; only the caller's condition prevented it. Nobody gets a new right:
--   1. Two restrictive DELETE policies for the purge role. A count or proof: 15 minutes after its end, by the database
--      clock (the clocks of the web servers may differ from it by that much). A salt: once its UTC day is two days old, as before.
--      The role still reads only `expires_at` and `day` (0016), never a key, a scope, a number of hits or a salt.
--   2. purge_due_schedule  A count or proof falls due 15 minutes after its end. Nothing else in the view changes.
--   3. purge_expired(dry_run, as_of)  The same 15 minutes. For these two tables a clock ahead of the database is
--      set back to it, in the dry run too (a dry run more than five minutes ahead, which no real run accepts, stays a forecast).
-- 2 and 3 change the definitions of 0017 in place, each text exactly once or the file stops, so that the retention
-- periods stay written in 0017 alone. No row, column, owner, table right or execute right changes.
--
-- APPLY ORDER: ... 0016 -> 0017 -> 0018, then the site code. Settings and view-owner membership exactly as 0017.
-- Running it again is safe. After it never run 0007, 0009, 0010, 0012, 0013 or 0017, except as the rollback.
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here:
-- psql needs --single-transaction, and the file stops at once without it.
-- Rollback (manual, a founder/ops step; no data changes): run 0017 again, then
--   DROP POLICY yulalab_purge_ended_only ON request_gate_buckets; DROP POLICY yulalab_purge_ended_only ON request_gate_salts;

SELECT set_config('yulalab.one_transaction_0018', 'on', true);

DO $mig$
DECLARE
    target_schema text := current_schema();
    owner_name text := current_user;
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    schedule regclass;
    purge_fn regprocedure;
    fn_marker text;
    definition text;
    change text[];
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe purge-ended-gate-rows target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0018', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0018 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('lock_timeout', '5s', true);
    IF purge_role IS NULL OR view_owner IS NULL OR to_regrole(quote_ident(purge_role)) IS NULL
       OR to_regrole(quote_ident(view_owner)) IS NULL THEN
        RAISE EXCEPTION 'yulalab.purge_role and view_owner_role must name existing roles';
    END IF;
    schedule := to_regclass(format('%I.purge_due_schedule', target_schema));
    purge_fn := to_regprocedure(format('%I.purge_expired(boolean, timestamptz)', target_schema));
    fn_marker := obj_description(purge_fn, 'pg_proc');
    IF schedule IS NULL OR purge_fn IS NULL
       OR coalesce(obj_description(schedule, 'pg_class'), '') !~ '^yulalab:migration=0017:'
       OR coalesce(fn_marker, '') !~ '^yulalab:migration=(0017|0018):' THEN
        RAISE EXCEPTION 'apply 0017 before 0018';
    END IF;
    IF (SELECT relowner FROM pg_class WHERE oid = schedule) <> to_regrole(quote_ident(view_owner)) THEN
        RAISE EXCEPTION 'yulalab.view_owner_role does not own the purge schedule view';
    END IF;
    IF NOT has_function_privilege(purge_role, purge_fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'yulalab.purge_role does not name the purge role (no EXECUTE on purge_expired)';
    END IF;
    IF has_any_column_privilege(purge_role, format('%I.request_gate_buckets', target_schema), 'INSERT, UPDATE')
       OR has_column_privilege(purge_role, format('%I.request_gate_buckets', target_schema), 'key', 'SELECT')
       OR has_column_privilege(purge_role, format('%I.request_gate_salts', target_schema), 'salt', 'SELECT') THEN
        RAISE EXCEPTION 'apply 0016 before 0018: the purge role still reads digests or writes counts';
    END IF;

    -- 1) The row rule. The permissive policy of 0009 stays; a restrictive one is added to it with AND.
    --    Salts first, the order in which a form locks the two tables.
    EXECUTE format('DROP POLICY IF EXISTS yulalab_purge_ended_only ON %I.request_gate_salts', target_schema);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_ended_only ON %I.request_gate_salts AS RESTRICTIVE FOR DELETE TO %I
                    USING (day < (now() AT TIME ZONE 'UTC')::date - 1)$policy$, target_schema, purge_role);
    EXECUTE format('DROP POLICY IF EXISTS yulalab_purge_ended_only ON %I.request_gate_buckets', target_schema);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_ended_only ON %I.request_gate_buckets AS RESTRICTIVE FOR DELETE TO %I
                    USING (expires_at <= now() - interval '15 minutes')$policy$, target_schema, purge_role);

    IF fn_marker ~ '=0018:' THEN
        RETURN; -- a second run: view and function already carry the rule
    END IF;

    -- With only pg_catalog in the path the stored texts name every table with its schema.
    PERFORM set_config('search_path', 'pg_catalog, pg_temp', true);

    -- 2) The view, as its owner (the right to SET ROLE is taken for this transaction only, as in 0017).
    definition := pg_get_viewdef(schedule);
    IF (length(definition) - length(replace(definition, 'b.expires_at', ''))) <> length('b.expires_at') THEN
        RAISE EXCEPTION 'purge_due_schedule is not the view of 0017';
    END IF;
    definition := replace(definition, 'b.expires_at', '(b.expires_at + interval ''15 minutes'')');
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0018', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format('CREATE OR REPLACE VIEW %I.%I WITH (security_barrier = true) AS %s', target_schema, 'purge_due_schedule', definition);
    -- The first part stays: 0017 looks for it when it is run as the rollback.
    EXECUTE format('COMMENT ON VIEW %I.purge_due_schedule IS %L', target_schema, 'yulalab:migration=0017:purge-due-schedule+0018');
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);

    -- 3) The function: owner, rights, search_path and every other line stay.
    definition := pg_get_functiondef(purge_fn);
    FOREACH change SLICE 1 IN ARRAY ARRAY[
        ['AND d.due_from <= as_of',
         'AND d.due_from <= CASE WHEN t.name IN (''request_gate_buckets'', ''request_gate_salts'') AND as_of <= now() + interval ''5 minutes'''
            || ' THEN least(as_of, now()) ELSE as_of END'],
        ['request_gate_buckets WHERE expires_at <= as_of RETURNING 1',
         'request_gate_buckets WHERE expires_at <= least(as_of, now()) - interval ''15 minutes'' RETURNING 1'],
        ['WHERE day < (as_of AT TIME ZONE ''UTC'')::date - 1 RETURNING 1',
         'WHERE day < (least(as_of, now()) AT TIME ZONE ''UTC'')::date - 1 RETURNING 1']
    ] LOOP
        IF (length(definition) - length(replace(definition, change[1], ''))) <> length(change[1]) THEN
            RAISE EXCEPTION 'purge_expired is not the function of 0017 (looked for: %)', change[1];
        END IF;
        definition := replace(definition, change[1], change[2]);
    END LOOP;
    EXECUTE definition;
    EXECUTE format('COMMENT ON FUNCTION %I.purge_expired(boolean, timestamptz) IS %L', target_schema,
                   'yulalab:migration=0018:purge-ended-gate-rows');
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended.
DO $$
DECLARE
    target_schema text := current_schema();
    purge_role text := current_setting('yulalab.purge_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    schedule regclass := format('%I.purge_due_schedule', current_schema())::regclass;
    purge_fn regprocedure := format('%I.purge_expired(boolean, timestamptz)', current_schema())::regprocedure;
BEGIN
    IF (SELECT count(*) FROM pg_policy p
         WHERE p.polname = 'yulalab_purge_ended_only' AND NOT p.polpermissive AND p.polcmd = 'd'
           AND p.polroles = ARRAY[to_regrole(quote_ident(purge_role))::oid]
           AND p.polrelid IN (format('%I.request_gate_buckets', target_schema)::regclass, format('%I.request_gate_salts', target_schema)::regclass)) <> 2 THEN
        RAISE EXCEPTION 'the row rule for the purge role is not in place on both tables';
    END IF;
    IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = schedule) <> view_owner
       OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = schedule AND reloptions = ARRAY['security_barrier=true'])
       OR NOT has_table_privilege(purge_role, schedule, 'SELECT')
       OR has_schema_privilege(view_owner, target_schema, 'CREATE') THEN
        RAISE EXCEPTION 'purge schedule view boundary check failed';
    END IF;
    -- The rule itself, not only its stamp: also when a second run found 0018 already there.
    IF (SELECT count(*) FROM regexp_matches(pg_get_viewdef(schedule), 'b\.expires_at \+ ''00:15:00''', 'g')) <> 1
       OR (SELECT p.prosrc NOT LIKE '%expires_at <= least(as_of, now()) - interval ''15 minutes''%'
                  OR p.prosrc NOT LIKE '%WHERE day < (least(as_of, now()) AT TIME ZONE%' FROM pg_proc p WHERE p.oid = purge_fn) THEN
        RAISE EXCEPTION 'the schedule or purge_expired does not carry the rule of 0018';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p WHERE p.oid = purge_fn
           AND (p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']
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
    IF current_setting('yulalab.took_membership_0018', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0018', 'off', true);
    END IF;
END
$$;
