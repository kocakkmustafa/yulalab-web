-- YL-054a, step 2 of 3: the PLAN access. Sees which migrations are applied and which rights apply; reads no row of a person.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=plan_role=<r> --file db/operations/access-plan.sql
--
-- It gets USAGE on the schema and SELECT on the ledger tables (file names, times, digests). That is enough for
-- read-live-state.sql, read-mail-grants.sql, read-effective-rights.sql and `migrate.mjs plan`; the rest they read is the system
-- catalog. Works before the first migration too; run it again after 0004, when the ledger exists.
-- NOT possible with it: counting the rows 0005 would change. On an empty target that number is 0, so nothing is missing here.
-- No password here. Set it with `\password <plan_role>` afterwards. Take back: take-back-access.sql.
\set ON_ERROR_STOP on
SELECT to_regrole(quote_ident(:'plan_role')) IS NOT NULL AS exists \gset
BEGIN;
SET LOCAL createrole_self_grant = ''; -- some providers let an admin keep the use of every role it creates
\if :exists
-- A mistyped name must not widen another role: only this very access, open, may be there already.
SELECT rolcanlogin AND NOT rolbypassrls AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit) AND rolconnlimit BETWEEN 1 AND 2 AND has_schema_privilege(r.oid, :'schema', 'USAGE')
       AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
       AND EXISTS (SELECT 1 FROM pg_db_role_setting s WHERE s.setrole = r.oid AND 'default_transaction_read_only=on' = ANY (s.setconfig)) AS same
  FROM pg_roles r WHERE rolname = :'plan_role' \gset
\if :same
\else
  \warn the role exists and is not an open plan access: check the name; after a take-back open it again (ALTER ROLE ... LOGIN) or remove it first
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
\else
CREATE ROLE :"plan_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE :"plan_role" SET default_transaction_read_only = 'on';
ALTER ROLE :"plan_role" SET statement_timeout = '30s';
\endif
GRANT :"owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE :"owner_role";
GRANT USAGE ON SCHEMA :"schema" TO :"plan_role";
SELECT format('GRANT SELECT ON TABLE %I.%I TO %I', :'schema', relname, :'plan_role') FROM pg_catalog.pg_class
 WHERE relnamespace = :'schema'::regnamespace AND relname IN ('yulalab_migration_ledger', 'yulalab_migration_runner_ledger') \gexec
RESET ROLE;
REVOKE :"owner_role" FROM CURRENT_USER;
COMMIT;
