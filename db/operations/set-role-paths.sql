-- Before Cloudflare Hyperdrive stands between a Worker and the database: the schema is written on the four logins themselves,
-- because it is not known that the startup option the code sends otherwise passes through. Reason: docs/operations/purge-timer.md.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=tally_role=<r> --file db/operations/set-role-paths.sql
--   the way back: the same line with --set=remove=yes
--
-- As the ADMIN that made the roles, not as the owner of the tables: that one may not change a role. All or nothing; may be repeated. It gives
-- no right. Afterwards read-effective-rights.sql needs --set=role_paths=done, and is red with it once this is taken back.
\set ON_ERROR_STOP on
\if :{?remove} \else \set remove 'no' \endif
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SELECT set_config('yulalab.path_roles', concat_ws(',', :'intake_role', :'mail_role', :'purge_role', :'tally_role'), true),
       set_config('yulalab.path_schema', :'schema', true), set_config('yulalab.path_remove', :'remove', true) \g /dev/null
DO $$
DECLARE
    names text[] := string_to_array(current_setting('yulalab.path_roles'), ',');
    home text := current_setting('yulalab.path_schema');
    one text;
BEGIN
    IF current_setting('yulalab.path_remove') NOT IN ('yes', 'no') THEN
        RAISE EXCEPTION 'refused, nothing changed: remove is yes or no';
    END IF;
    -- From the catalog: the admin itself may not use the schema.
    IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = home AND c.relname = 'leads' AND c.relkind = 'r') THEN
        RAISE EXCEPTION 'refused, nothing changed: the schema does not hold the tables of the site';
    END IF;
    IF (SELECT count(DISTINCT n) FROM unnest(names) n) <> 4 THEN
        RAISE EXCEPTION 'refused, nothing changed: four different logins are needed';
    END IF;
    FOREACH one IN ARRAY names LOOP
        -- A mistyped name must not change another role: only a narrow login that may use this schema.
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = one AND rolcanlogin AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
                          AND has_schema_privilege(oid, home, 'USAGE') AND NOT has_schema_privilege(oid, home, 'CREATE')) THEN
            RAISE EXCEPTION 'refused, nothing changed: % is not one of the narrow logins of this schema', one;
        END IF;
        IF current_setting('yulalab.path_remove') = 'yes' THEN
            EXECUTE format('ALTER ROLE %I RESET search_path', one);
        ELSE
            EXECUTE format('ALTER ROLE %I SET search_path = %I', one, home);
        END IF;
    END LOOP;
END
$$;
COMMIT;
\if :remove
\echo 'done: the four logins have no path of their own any more'
\else
\echo 'done: the four logins find the schema by themselves'
\endif
