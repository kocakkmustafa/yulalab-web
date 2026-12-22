-- Applies 0008 (counting-only purge view) in one transaction. APPLY ORDER: 0004 -> 0007 -> 0008;
-- 0004 IS NOT RE-RUN AFTER THIS (its postflight refuses the extra policies). Local candidate;
-- nothing here touches a production database. Run it as the role that owns the tables.
--
--   psql "$MIGRATION_DATABASE_URL" --no-psqlrc \
--     --set=target_schema=<schema> --set=count_role=<dedicated role> --set=purge_role=<role> \
--     --set=view_owner_role=<NOLOGIN view owner> \
--     --file db/operations/apply-0008-purge-count-view.sql
--
-- FIRST SECRET RULE (WEB-110): the first and ONLY secret the founder enters after this file is the count role's
-- connection string, as the Actions secret YULA_COUNT_DATABASE_URL (the role has no delete right). Do NOT enter
-- YULA_PURGE_DATABASE_URL (delete-capable) or CRON_SECRET (starts the daily delete) at this step: they follow only a
-- separate, founder-worded delete decision. Counting means docs/operations/purge-count.md (a job, then a script), never
-- a "dry run" of purge-db.yml (that one needs the delete-capable secret). Step order: docs/operations/runbook.md section 6.
-- Keep the count role away from CREATE on the schema: before PostgreSQL 15, PUBLIC may CREATE in schema public
-- (REVOKE CREATE ON SCHEMA <schema> FROM PUBLIC when no other role relies on it).
-- PRE-CHECK BEFORE RUNNING THIS FILE (WEB-114; read-only, changes nothing):
--   SELECT has_schema_privilege('public', '<schema>', 'CREATE');   -- 'public' = the PUBLIC pseudo-role
--   false -> nothing to do, run this file.
--   true  -> PUBLIC can create objects in the schema, so the install refuses (the count role must not hold CREATE).
--            Only if no other role relies on it:  REVOKE CREATE ON SCHEMA <schema> FROM PUBLIC;
--            That changes a privilege, it deletes no data. Undo: GRANT CREATE ON SCHEMA <schema> TO PUBLIC;
--            (<schema> = the schema you checked above; use the placeholder's value, do not copy a fixed schema name).
--            Re-run the check, then run this file. If the check still returns true after the REVOKE: STOP, no other
--            REVOKE or role change, report it to the project management session.
-- Step order and wording: docs/operations/runbook.md section 6, step 2.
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
