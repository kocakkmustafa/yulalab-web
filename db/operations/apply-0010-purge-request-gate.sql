-- Applies 0010 (retention purge for the request-gate tables + seven-row counting view) in one
-- transaction. APPLY ORDER: 0004 -> 0007 -> 0008 -> 0009 -> 0010. After this file do NOT re-run 0007,
-- 0008 or 0009 (see the header of db/migrations/0010_purge_request_gate.sql); re-running this one is safe
-- only until 0012 is applied (after 0012 or 0013 it would delete open data requests on day 30 instead of day 90).
-- Local candidate; nothing here touches a production database. Run it as the role that owns the tables.
--
--   psql "$MIGRATION_DATABASE_URL" --no-psqlrc \
--     --set=target_schema=<schema> --set=intake_role=<role> --set=mail_role=<role> \
--     --set=purge_role=<role> --set=count_role=<dedicated role> --set=view_owner_role=<NOLOGIN view owner> \
--     --file db/operations/apply-0010-purge-request-gate.sql
--
-- The roles are the ones 0004 and 0008 already use (set-up text: db/operations/apply-0008-purge-count-view.sql
-- header and docs/operations/runbook.md section 6). The migration role needs the right to SET ROLE to the
-- view owner only while this file runs; 0010 takes and gives it back INSIDE its own transaction (nothing left
-- over after a failure). To do that it needs ADMIN on the view owner, which the founder gives only AROUND the run
-- and takes back right after, never leaves standing (PostgreSQL 16+):
--
--   GRANT <view_owner_role> TO <migration role> WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
--   (run this file)
--   REVOKE <view_owner_role> FROM <migration role>;
--
-- Audit query for the quiet time between runs; it must return no row (any row is a standing right):
--
--   SELECT pg_get_userbyid(member), admin_option, inherit_option, set_option FROM pg_auth_members
--    WHERE roleid = '<view_owner_role>'::regrole;
--
-- One-time set-up: REVOKE TEMPORARY ON DATABASE <database> FROM PUBLIC;  -- then GRANT TEMPORARY back to roles that need it
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('search_path', quote_ident(:'target_schema'), true);
SELECT set_config('yulalab.intake_role', :'intake_role', true);
SELECT set_config('yulalab.mail_role', :'mail_role', true);
SELECT set_config('yulalab.purge_role', :'purge_role', true);
SELECT set_config('yulalab.count_role', :'count_role', true);
SELECT set_config('yulalab.view_owner_role', :'view_owner_role', true);
SELECT pg_advisory_xact_lock(hashtextextended('yulalab:0010:' || :'target_schema', 0));
\ir ../migrations/0010_purge_request_gate.sql
COMMIT;
