-- Applies 0008 (counting-only purge view) in one transaction. APPLY ORDER: 0004 -> 0007 -> 0008;
-- 0004 IS NOT RE-RUN AFTER THIS (its postflight refuses the extra policies). Local candidate;
-- nothing here touches a production database. Run it as the role that owns the tables.
--
--   psql "$MIGRATION_DATABASE_URL" --no-psqlrc \
--     --set=target_schema=<schema> --set=count_role=<dedicated role> --set=purge_role=<role> \
--     --set=view_owner_role=<NOLOGIN view owner> \
--     --file db/operations/apply-0008-purge-count-view.sql
--
-- Roles that must already exist (founder gate, WEB-108: creating them and storing the count role's
-- connection string as the Actions secret YULA_COUNT_DATABASE_URL is a founder step; no workflow can do it).
-- Run as a role with CREATEROLE/ADMIN rights, once:
--
--   CREATE ROLE <view_owner_role> NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
--   CREATE ROLE <count_role> LOGIN PASSWORD '<set in your secret store, not here>' NOSUPERUSER NOBYPASSRLS
--       NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 2;
--   ALTER ROLE <count_role> SET statement_timeout = '10s';
--   REVOKE TEMPORARY ON DATABASE <database> FROM PUBLIC;   -- only if no other role relies on it
--
-- The migration role may SET ROLE to the view owner only while this file runs, and never inherit it: the file takes
-- that membership (WITH INHERIT FALSE, SET TRUE) and gives it back INSIDE its own transaction, so nothing is left
-- over after a failure. To do that it needs ADMIN on the view owner, which the founder gives only AROUND the run
-- (PostgreSQL 16+; a standing ADMIN right would let the migration role give itself SET at any time):
--
--   GRANT <view_owner_role> TO <migration role> WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
--   (run this file)
--   REVOKE <view_owner_role> FROM <migration role>;
--
-- Audit query for the quiet time between runs; it must return no row:
--   SELECT pg_get_userbyid(member), admin_option, inherit_option, set_option FROM pg_auth_members
--    WHERE roleid = '<view_owner_role>'::regrole;
--
-- The count role is a member of no role and holds no other grant.
-- Re-running is safe (policies and view are rebuilt, then the postflight checks again).
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('search_path', quote_ident(:'target_schema'), true);
SELECT set_config('yulalab.count_role', :'count_role', true);
SELECT set_config('yulalab.purge_role', :'purge_role', true);
SELECT set_config('yulalab.view_owner_role', :'view_owner_role', true);
SELECT pg_advisory_xact_lock(hashtextextended('yulalab:0008:' || :'target_schema', 0));
\ir ../migrations/0008_purge_count_view.sql
COMMIT;
