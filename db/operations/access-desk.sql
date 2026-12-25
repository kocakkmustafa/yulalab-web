-- The DESK access: the person who answers reads open messages and confirmed, open data requests. No other table, and no change to any.
-- After the migrations. Used by scripts/ops/desk.mjs; page: docs/operations/desk-read.md.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=desk_role=<r> --file db/operations/access-desk.sql
--
-- The database holds the limits, not the tool: SELECT on the named columns of two tables, and one row rule on each. A message that
-- is closed or past its date, and a request that is not confirmed, done or older than 90 days (the purge takes it then), is not
-- there for this login. It is held to reading twice: no right to change a table, and read-only by default.
-- May be run again, also after a restore. No password here: `\password <desk_role>`. Take back: take-back-access.sql (lock it; the role
-- itself stays, because copies of the database name it in their row rules).
\set ON_ERROR_STOP on
SELECT to_regrole(quote_ident(:'desk_role')) IS NOT NULL AS exists,
       EXISTS (SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = :'schema' AND p.polname = 'yulalab_desk_read' AND p.polroles IS DISTINCT FROM ARRAY[to_regrole(quote_ident(:'desk_role'))::oid]) AS another \gset
BEGIN;
SET LOCAL client_min_messages = warning; -- not a line for each row rule that is not there yet
SET LOCAL createrole_self_grant = ''; -- some providers let an admin keep the use of every role it creates
\if :another
  \warn the row rules yulalab_desk_read name another role: this database already has a desk access under that name
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
\if :exists
-- A mistyped name must not widen another role: only a role that holds and owns nothing else, and not one that was locked by hand
-- (prepare-empty-target.sql makes it closed and without a setting; take-back-access.sql leaves the settings).
SELECT NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit) AND rolname NOT IN (current_user, session_user, :'owner_role')
       AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
       AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = r.oid AND (inherit_option OR set_option)) -- a group: its members would read too
       AND NOT EXISTS (SELECT 1 FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid
             AND NOT (d.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND d.deptype <> 'o' AND (
                    (d.classid = 'pg_class'::regclass AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = d.objid AND n.nspname = :'schema' AND c.relname IN ('leads', 'data_requests')))
                 OR (d.classid = 'pg_policy'::regclass AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.oid = d.objid AND p.polname = 'yulalab_desk_read'))
                 OR (d.classid = 'pg_namespace'::regclass AND d.objid = (SELECT oid FROM pg_namespace WHERE nspname = :'schema')))))
       AND (rolcanlogin OR NOT EXISTS (SELECT 1 FROM pg_db_role_setting s WHERE s.setrole = r.oid)) AS same
  FROM pg_roles r WHERE rolname = :'desk_role' \gset
\if :same
\else
  \warn the role exists and is not the desk access, or it was locked: check the name; after a take-back open it again (ALTER ROLE ... LOGIN)
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
\else
CREATE ROLE :"desk_role" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
\endif
ALTER ROLE :"desk_role" LOGIN CONNECTION LIMIT 2;
ALTER ROLE :"desk_role" SET default_transaction_read_only = 'on';
ALTER ROLE :"desk_role" SET statement_timeout = '30s';
GRANT :"owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE :"owner_role";
SET LOCAL search_path = pg_catalog, pg_temp;
GRANT USAGE ON SCHEMA :"schema" TO :"desk_role";
REVOKE ALL ON :"schema".leads, :"schema".data_requests FROM :"desk_role";
GRANT SELECT (id, created_at, name, email, company, intent, product_slug, message, display_locale, retention_until) ON :"schema".leads TO :"desk_role";
GRANT SELECT (id, created_at, email, request_type, product, display_locale) ON :"schema".data_requests TO :"desk_role";
DROP POLICY IF EXISTS yulalab_desk_read ON :"schema".leads;
DROP POLICY IF EXISTS yulalab_desk_read ON :"schema".data_requests;
CREATE POLICY yulalab_desk_read ON :"schema".leads FOR SELECT TO :"desk_role" USING (status <> 'closed' AND retention_until > now());
CREATE POLICY yulalab_desk_read ON :"schema".data_requests FOR SELECT TO :"desk_role"
  USING (verification_state = 'verified' AND completed_at IS NULL AND created_at > now() - interval '90 days');
RESET ROLE;
REVOKE :"owner_role" FROM CURRENT_USER;
COMMIT;
