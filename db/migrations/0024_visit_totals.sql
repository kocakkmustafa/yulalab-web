-- YL-052g: the visit report (scripts/ops/visit-report.ts, docs/operations/visit-count.md) gets its totals from one function, so that
-- nobody needs a login that may read the table `attributions`.
--   visit_totals(days)   per day in Istanbul, and per day, event and product: visits (different session values) and messages. Nothing
--                        else: no session value, page, language, campaign tag or time. The only thing the caller chooses is the number of
--                        days, 1 to 30, the running one included; more days would reach rows the purge may have taken a part of.
--                        A total can be 1: it still names nobody, but it is a report for our own work, not for publishing. Whoever
--                        asks again and again sees when a total grows: keep the login to the report and the purge count.
--
-- It runs with the rights of the view owner of 0008 (a role without login) under forced row security, and that role's row rule
-- `yulalab_count_view_read` shows it every row. Should that ever change, the function stops with 42501 instead of answering with a
-- number that is too small, also when the rule changes while a call is waiting. The same happens to a caller that switches row_security
-- off. A call from a transaction with an older view of the data (isolation above read committed), or one that lasts over midnight in
-- Istanbul, is refused with 25000: ask again.
-- Only the count role may call it. The count role has no right on the table; the site's logins get nothing new.
--
-- APPLY ORDER: ... 0023 -> 0024, before the visit count is switched on; as the table owner, with the five yulalab.*_role settings and the
-- view-owner membership exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). The site may be running: reading and writing go
-- on. It waits at most 400 ms for another change of the table, then stops with nothing changed: run it again. Running it again after success
-- is safe. If 0020 is ever run again, run this file again after it (0020 takes back what the view owner reads here); until then the
-- report stops with 42501.
-- No BEGIN/COMMIT here: the runner owns the transaction, psql needs --single-transaction, and the file stops at once without it.
--
-- Rollback (manual, a founder/ops step; changes no row), as the table owner, in one transaction. Only the report stops working:
--   SET LOCAL lock_timeout = '400ms';
--   DROP FUNCTION visit_totals(integer);
--   REVOKE SELECT (created_at, event_name, product_slug, session_id_hash) ON attributions FROM <view owner role>;
-- The function belongs to the view owner: the table owner drops it as the owner of the schema.
-- The runner's ledger still says "applied": delete its row for this file before applying it again with the runner
-- (docs/operations/migration-runner.md).

SELECT set_config('yulalab.one_transaction_0024', 'on', true);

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
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe visit-totals target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0024', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0024 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '400ms', true);
    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = owner_name THEN
            RAISE EXCEPTION 'the five yulalab.*_role settings must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    IF to_regprocedure(format('%I.verify_data_request(text)', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'apply 0023 before 0024';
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
       OR pg_has_role(intake_role, view_owner, 'MEMBER') OR pg_has_role(mail_role, view_owner, 'MEMBER')
       OR pg_has_role(purge_role, view_owner, 'MEMBER') OR pg_has_role(count_role, view_owner, 'MEMBER') THEN
        RAISE EXCEPTION 'the view owner must have no login, no way past row security and no member that acts with its rights';
    END IF;

    -- One change of the table's rights at a time; the site reads and writes on.
    LOCK TABLE attributions IN SHARE UPDATE EXCLUSIVE MODE;
    EXECUTE format('GRANT SELECT (created_at, event_name, product_slug, session_id_hash) ON TABLE attributions TO %I', view_owner);

    -- The function, made by its owner (the right to SET ROLE is taken for this transaction only, as in 0017).
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0024', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format($create$
CREATE OR REPLACE FUNCTION %1$I.visit_totals(days integer)
RETURNS TABLE (day date, event text, product text, visits bigint, messages bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
#variable_conflict use_column
BEGIN
    IF days IS NULL OR days NOT BETWEEN 1 AND 30 THEN
        RAISE invalid_parameter_value USING MESSAGE = 'visit_totals: 1 to 30 days';
    END IF;
    IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
        RAISE invalid_transaction_state USING MESSAGE = 'visit_totals: only in read committed, an older view of the data is not whole';
    END IF;
    -- Holds the table until the end of the transaction: no row rule changes from here on. VOLATILE, so that each statement below
    -- sees what was committed before it, also the change this line may have waited for.
    PERFORM a.created_at FROM %1$I.attributions AS a LIMIT 1;
    -- Every row or none: one rule that shows all rows to this role, and no rule that takes some away.
    IF row_security_active('%1$I.attributions'::regclass) AND (
           NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = '%1$I.attributions'::regclass AND p.polpermissive AND p.polcmd IN ('r', '*')
                          AND pg_get_expr(p.polqual, p.polrelid) = 'true'
                          AND EXISTS (SELECT 1 FROM unnest(p.polroles) r WHERE r = 0 OR pg_has_role(current_user, r, 'USAGE')))
           OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = '%1$I.attributions'::regclass AND NOT p.polpermissive AND p.polcmd IN ('r', '*')
                         AND EXISTS (SELECT 1 FROM unnest(p.polroles) r WHERE r = 0 OR pg_has_role(current_user, r, 'USAGE')))) THEN
        RAISE insufficient_privilege USING MESSAGE = 'visit_totals: its owner does not see every row';
    END IF;
    RETURN QUERY
    SELECT counted.day, counted.event_name::text, counted.product_slug::text, count(DISTINCT counted.session_id_hash), count(*)
      FROM (SELECT (a.created_at AT TIME ZONE 'Europe/Istanbul')::date AS day, a.event_name, a.product_slug, a.session_id_hash
              FROM %1$I.attributions AS a
             WHERE a.created_at >= ((now() AT TIME ZONE 'Europe/Istanbul')::date - (visit_totals.days - 1))::timestamp AT TIME ZONE 'Europe/Istanbul'
               AND a.created_at <= now()) AS counted
     GROUP BY GROUPING SETS ((counted.day), (counted.day, counted.event_name, counted.product_slug))
     ORDER BY counted.day, grouping(counted.event_name) DESC, counted.event_name, counted.product_slug NULLS FIRST;
    -- now() is the start of the transaction. After midnight the purge may take the first day shown here.
    IF (clock_timestamp() AT TIME ZONE 'Europe/Istanbul')::date <> (now() AT TIME ZONE 'Europe/Istanbul')::date THEN
        RAISE invalid_transaction_state USING MESSAGE = 'visit_totals: the day changed, ask again';
    END IF;
END
$fn$$create$, target_schema);
    EXECUTE format('COMMENT ON FUNCTION %I.visit_totals(integer) IS %L', target_schema, 'yulalab:migration=0024:visit-totals');
    EXECUTE format('REVOKE ALL ON FUNCTION %I.visit_totals(integer) FROM PUBLIC', target_schema);
    FOREACH name IN ARRAY ARRAY['anon', 'authenticated', 'service_role', owner_name, intake_role, mail_role, purge_role] LOOP
        IF to_regrole(quote_ident(name)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON FUNCTION %I.visit_totals(integer) FROM %I', target_schema, name);
        END IF;
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.visit_totals(integer) TO %I', target_schema, count_role);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (a right may also come from another role or PUBLIC).
DO $$
DECLARE
    count_role text := current_setting('yulalab.count_role');
    view_owner text := current_setting('yulalab.view_owner_role');
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_proc p
         WHERE p.oid = to_regprocedure(format('%I.visit_totals(integer)', current_schema()))
           AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'] AND p.proowner = to_regrole(quote_ident(view_owner))
           AND has_function_privilege(count_role, p.oid, 'EXECUTE')
           AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                            WHERE acl.is_grantable OR acl.grantee NOT IN (p.proowner, to_regrole(quote_ident(count_role))))) THEN
        RAISE EXCEPTION 'visit totals function boundary check failed';
    END IF;
    IF has_any_column_privilege(count_role, 'attributions', 'SELECT, INSERT, UPDATE') OR has_table_privilege(count_role, 'attributions', 'DELETE, TRUNCATE') THEN
        RAISE EXCEPTION 'the count role holds a right on attributions';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'attributions'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND a.attname NOT IN ('created_at', 'event_name', 'product_slug', 'purge_at', 'session_id_hash')
                  AND has_column_privilege(view_owner, a.attrelid, a.attnum, 'SELECT')) THEN
        RAISE EXCEPTION 'the owner of the function reads more of attributions than it needs';
    END IF;
    IF has_any_column_privilege(view_owner, 'attributions', 'INSERT, UPDATE') OR has_table_privilege(view_owner, 'attributions', 'DELETE, TRUNCATE')
       OR has_schema_privilege(view_owner, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'the owner of the function holds a wider right than it needs';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'attributions'::regclass AND relrowsecurity AND relforcerowsecurity)
       OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'attributions'::regclass AND polname = 'yulalab_count_view_read'
                         AND polroles = ARRAY[to_regrole(quote_ident(view_owner))::oid] AND pg_get_expr(polqual, polrelid) = 'true') THEN
        RAISE EXCEPTION 'the row rules visit_totals() relies on are not in place';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0024', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0024', 'off', true);
    END IF;
END
$$;
