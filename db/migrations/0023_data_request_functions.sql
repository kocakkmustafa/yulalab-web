-- YL-052f: a data request is proven and completed by two functions, so that the form role needs no UPDATE on data_requests.
--   verify_data_request(token)      takes the TOKEN of the link, not its hash: the form role can read the hash in the table, so a
--                                   hash would prove nothing. The database hashes it, looks at its own clock, spends the link and
--                                   queues the one note to staff with the product, all or nothing. It answers true or false,
--                                   never why.
--   complete_data_request(id, staff, product, proof)
--                                   takes a proof of the staff credential, never the credential: sha256 of a fixed text and the
--                                   credential (completionProof in src/server/data-requests.ts). The database keeps only the sha256
--                                   of that proof and an end date in data_request_completion_key: who reads the row can neither
--                                   use it nor get the credential back. The proof itself opens the function: keep parameters
--                                   out of the server's log. Both ends are checked on the running clock and the newest row,
--                                   so a transaction held open does not outlive a key that was ended. Answers: 'completed', 'not_completed' (unknown, not proven, already
--                                   closed or another product, not told apart), 'refused' (wrong or ended), 'no_key' (none stored yet).
--
-- Both run with the rights of the view owner of 0008: a role without login that no login belongs to, under forced row security.
-- It gets four columns to change, two more to read, one kind of queue row to insert, and row rules that allow only these two
-- changes; the guard of 0020 holds it as well. Only the form role may call them.
--
-- THIS FILE TAKES NO RIGHT AWAY. The site works unchanged with the old code (it changes the rows itself) and with the new
-- code (it calls the functions). The form role loses its UPDATE in a second step of its own, only after the new code is live
-- and read back: db/operations/second-step-0023-request-rights.sql. Until then a stolen form login can still prove and complete.
-- The key row is written by db/operations/set-completion-key.sql. While there is none, the new code completes as before.
--
-- APPLY ORDER: ... 0022 -> 0023, as the table owner, with the settings yulalab.intake_role, mail_role, purge_role, count_role and
-- view_owner_role and the view-owner membership exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). The site may be
-- running. It locks event_outbox and data_requests for a moment, waits at most 400 ms for each, and otherwise stops with nothing
-- changed: run it again. Running it again after success is safe and keeps a stored key. Right after it, run access-backup.sql again:
-- until then a dump stops at the new table. If 0020 is ever run again, the whole way is 0020 -> 0021 -> 0022 -> 0023 -> the second
-- step (if it had been done), without a pause: 0020 takes back what the view owner reads here, and links answer 503 until 0023 is back.
-- No BEGIN/COMMIT here: the runner owns the transaction, psql needs --single-transaction, and the file stops at once without it.
--
-- Rollback (manual, a founder/ops step; changes no request), as the table owner, in one transaction. FIRST take the second step
-- back if it was done (its own header): without the functions and without the right nobody could prove or complete a request.
-- The site may be running: the code finds no function and changes the rows itself again. The stored key is lost: if it had been
-- ended because somebody saw the credential, replace the credential at the site FIRST, only the site checks it from then on. After
-- applying 0023 again, or restoring an older backup, store the key again (set-completion-key.sql).
--   SET LOCAL lock_timeout = '400ms';
--   LOCK TABLE event_outbox, data_requests IN ACCESS EXCLUSIVE MODE;
--   DROP FUNCTION verify_data_request(text);
--   DROP FUNCTION complete_data_request(uuid, text, text, text);
--   DROP TABLE data_request_completion_key;
--   DROP POLICY yulalab_request_functions ON data_requests;
--   DROP POLICY yulalab_request_functions ON event_outbox;
--   REVOKE UPDATE (verification_state, verification_token_hash, completed_at, assigned_to), SELECT (verification_token_hash, product) ON data_requests FROM <view owner role>;
--   REVOKE INSERT (event_type, aggregate_id, payload_json, created_at) ON event_outbox FROM <view owner role>;
-- The runner's ledger still says "applied": delete its row for this file before applying it again with the runner
-- (docs/operations/migration-runner.md). Take 0023 back before 0020.

SELECT set_config('yulalab.one_transaction_0023', 'on', true);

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
    fn text;
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe data-request-functions target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0023', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0023 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '400ms', true);
    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = owner_name THEN
            RAISE EXCEPTION 'the five yulalab.*_role settings must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    IF to_regclass(format('%I.field_speed_report', target_schema)) IS NULL
       OR to_regprocedure(format('%I.guard_data_request_change()', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0022 before 0023';
    END IF;
    IF (SELECT relowner FROM pg_class WHERE oid = 'field_speed_report'::regclass) IS DISTINCT FROM to_regrole(quote_ident(view_owner))::oid
       OR NOT has_any_column_privilege(intake_role, 'leads', 'INSERT')
       OR NOT has_any_column_privilege(mail_role, 'event_outbox', 'UPDATE')
       OR NOT has_table_privilege(purge_role, 'leads', 'DELETE')
       OR NOT has_table_privilege(count_role, 'purge_pending_counts', 'SELECT') THEN
        RAISE EXCEPTION 'a yulalab.*_role setting does not name the role of 0004 or 0008';
    END IF;
    IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = view_owner)
       OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = to_regrole(quote_ident(view_owner)) AND m.inherit_option)
       OR EXISTS (SELECT 1 FROM unnest(ARRAY[intake_role, mail_role, purge_role, count_role]) AS login (role) WHERE pg_has_role(login.role, view_owner, 'MEMBER')) THEN
        RAISE EXCEPTION 'the view owner must have no login, no way past row security and no member that acts with its rights';
    END IF;
    IF to_regclass(format('%I.data_request_completion_key', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.data_request_completion_key', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0023:' THEN
        RAISE EXCEPTION 'data_request_completion_key exists but is not the table of 0023';
    END IF;

    -- All locks first, so that no statement below waits while it already holds a table.
    LOCK TABLE event_outbox, data_requests IN ACCESS EXCLUSIVE MODE;

    -- 1) The key: one row at most, and no login reads or changes it (a new key is written by the table owner).
    CREATE TABLE IF NOT EXISTS data_request_completion_key (
        one_row boolean PRIMARY KEY DEFAULT true CONSTRAINT completion_key_one_row CHECK (one_row),
        proof_sha256 text NOT NULL CONSTRAINT completion_key_is_a_digest CHECK (proof_sha256 ~ '^[0-9a-f]{64}$'),
        expires_at timestamptz NOT NULL CONSTRAINT completion_key_ends CHECK (isfinite(expires_at))
    );
    COMMENT ON TABLE data_request_completion_key IS 'yulalab:migration=0023:data-request-functions';
    ALTER TABLE data_request_completion_key ENABLE ROW LEVEL SECURITY;
    ALTER TABLE data_request_completion_key FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE data_request_completion_key FROM PUBLIC;
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE data_request_completion_key FROM %I', name);
        END IF;
    END LOOP;
    EXECUTE format('GRANT SELECT (proof_sha256, expires_at) ON TABLE data_request_completion_key TO %I', view_owner);
    DROP POLICY IF EXISTS yulalab_request_functions ON data_request_completion_key;
    EXECUTE format('CREATE POLICY yulalab_request_functions ON data_request_completion_key FOR SELECT TO %I USING (true)', view_owner);

    -- 2) What the two functions may do, and only that: a waiting request becomes proven, a proven open one becomes completed.
    EXECUTE format('GRANT SELECT (verification_token_hash, product),
                          UPDATE (verification_state, verification_token_hash, completed_at, assigned_to)
                    ON TABLE data_requests TO %I', view_owner);
    DROP POLICY IF EXISTS yulalab_request_functions ON data_requests;
    EXECUTE format($policy$CREATE POLICY yulalab_request_functions ON data_requests FOR UPDATE TO %I
                    USING ((verification_state = 'pending' AND verification_sent_at IS NOT NULL AND verification_expires_at > now())
                           OR (verification_state = 'verified' AND completed_at IS NULL))
                    WITH CHECK (verification_state = 'verified' AND verification_token_hash IS NULL)$policy$, view_owner);
    EXECUTE format('GRANT INSERT (event_type, aggregate_id, payload_json, created_at) ON TABLE event_outbox TO %I', view_owner);
    DROP POLICY IF EXISTS yulalab_request_functions ON event_outbox;
    EXECUTE format($policy$CREATE POLICY yulalab_request_functions ON event_outbox FOR INSERT TO %I
                    WITH CHECK (event_type = 'data_request_staff_notice')$policy$, view_owner);

    -- 3) The functions, made by their owner (the right to SET ROLE is taken for this transaction only, as in 0017).
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0023', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format($create$
CREATE OR REPLACE FUNCTION %1$I.verify_data_request(token text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    request_id uuid;
    request_product text;
BEGIN
    UPDATE %1$I.data_requests AS r
       SET verification_state = 'verified', verification_token_hash = NULL
     WHERE r.verification_token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
       AND r.verification_state = 'pending'
       AND r.verification_sent_at IS NOT NULL
       AND r.verification_expires_at > clock_timestamp()
    RETURNING r.id, r.product INTO request_id, request_product;
    IF request_id IS NULL THEN
        RETURN false;
    END IF;
    -- Once per request (the partial unique index of 0012). No address: the number and the product only.
    INSERT INTO %1$I.event_outbox (event_type, aggregate_id, payload_json, created_at)
    VALUES ('data_request_staff_notice', request_id, jsonb_strip_nulls(jsonb_build_object('product', request_product)), now())
    ON CONFLICT DO NOTHING;
    RETURN true;
END
$fn$$create$, target_schema);
    EXECUTE format($create$
CREATE OR REPLACE FUNCTION %1$I.complete_data_request(request_id uuid, staff text, its_product text, proof text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    allowed boolean;
BEGIN
    -- An older snapshot would still show a key that was ended or replaced since.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RETURN 'refused';
    END IF;
    SELECT k.expires_at > clock_timestamp() AND k.proof_sha256 = encode(sha256(convert_to(proof, 'UTF8')), 'hex')
      INTO allowed FROM %1$I.data_request_completion_key AS k;
    IF NOT FOUND THEN
        RETURN 'no_key';
    END IF;
    IF allowed IS NOT TRUE THEN
        RETURN 'refused';
    END IF;
    UPDATE %1$I.data_requests AS r
       SET completed_at = clock_timestamp(), assigned_to = staff
     WHERE r.id = request_id
       AND r.verification_state = 'verified'
       AND r.completed_at IS NULL
       AND r.created_at <= clock_timestamp()
       AND r.product IS NOT DISTINCT FROM its_product
       AND staff ~ '^[A-Za-z0-9_.:-]{1,64}$';
    RETURN CASE WHEN FOUND THEN 'completed' ELSE 'not_completed' END;
END
$fn$$create$, target_schema);
    FOREACH fn IN ARRAY ARRAY['verify_data_request(text)', 'complete_data_request(uuid, text, text, text)'] LOOP
        EXECUTE format('COMMENT ON FUNCTION %I.%s IS %L', target_schema, fn, 'yulalab:migration=0023:data-request-functions');
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC', target_schema, fn);
        FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', owner_name, mail_role, purge_role, count_role] LOOP
            IF to_regrole(quote_ident(name)) IS NOT NULL THEN
                EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM %I', target_schema, fn, name);
            END IF;
        END LOOP;
        EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO %I', target_schema, fn, intake_role);
    END LOOP;
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (a right may also come from another role or PUBLIC).
DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    view_owner text := current_setting('yulalab.view_owner_role');
    name text;
BEGIN
    IF (SELECT count(*) FROM pg_proc p
         WHERE p.oid IN (to_regprocedure(format('%I.verify_data_request(text)', current_schema())),
                         to_regprocedure(format('%I.complete_data_request(uuid, text, text, text)', current_schema())))
           AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'] AND p.proowner = to_regrole(quote_ident(view_owner))
           AND has_function_privilege(intake_role, p.oid, 'EXECUTE')
           AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                            WHERE acl.is_grantable OR acl.grantee NOT IN (p.proowner, to_regrole(quote_ident(intake_role))))) <> 2 THEN
        RAISE EXCEPTION 'data request function boundary check failed';
    END IF;
    FOREACH name IN ARRAY ARRAY[intake_role, current_setting('yulalab.mail_role'), current_setting('yulalab.purge_role'), current_setting('yulalab.count_role')] LOOP
        IF has_any_column_privilege(name, 'data_request_completion_key', 'SELECT, INSERT, UPDATE')
           OR has_table_privilege(name, 'data_request_completion_key', 'DELETE, TRUNCATE') THEN
            RAISE EXCEPTION 'a login holds a right on data_request_completion_key';
        END IF;
    END LOOP;
    IF has_any_column_privilege(view_owner, 'data_request_completion_key', 'INSERT, UPDATE')
       OR has_column_privilege(view_owner, 'data_requests', 'email', 'SELECT, INSERT, UPDATE')
       OR has_column_privilege(view_owner, 'data_requests', 'purge_at', 'UPDATE')
       OR has_table_privilege(view_owner, 'data_requests', 'INSERT, UPDATE, DELETE, TRUNCATE')
       OR has_any_column_privilege(view_owner, 'event_outbox', 'UPDATE')
       OR has_table_privilege(view_owner, 'event_outbox', 'DELETE, TRUNCATE')
       OR has_schema_privilege(view_owner, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'the owner of the functions holds a wider right than they need';
    END IF;
    IF (SELECT count(*) FROM pg_policy WHERE polname = 'yulalab_request_functions' AND polroles = ARRAY[to_regrole(quote_ident(view_owner))::oid]
           AND (polrelid, polcmd) IN (('data_requests'::regclass, 'w'), ('event_outbox'::regclass, 'a'), ('data_request_completion_key'::regclass, 'r'))) <> 3
       OR (SELECT count(*) FROM pg_class WHERE relrowsecurity AND relforcerowsecurity
            AND oid IN ('data_requests'::regclass, 'event_outbox'::regclass, 'data_request_completion_key'::regclass)) <> 3 THEN
        RAISE EXCEPTION 'the row rules of 0023 are not in place';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0023', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0023', 'off', true);
    END IF;
END
$$;
