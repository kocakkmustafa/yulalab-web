-- Applies 0007 (request gate counter) in one transaction. Run AFTER the
-- 0001-0004 runner, never before it. Local candidate; nothing here touches a
-- production database.
--
--   psql "$MIGRATION_DATABASE_URL" --no-psqlrc \
--     --set=target_schema=<schema> --set=intake_role=<role> \
--     --set=mail_role=<role> --set=purge_role=<role> \
--     --file db/operations/apply-0007-request-gate.sql
--
-- Re-running is safe (IF NOT EXISTS + policies rebuilt + postflight).
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('search_path', quote_ident(:'target_schema'), true);
SELECT set_config('yulalab.intake_role', :'intake_role', true);
SELECT set_config('yulalab.mail_role', :'mail_role', true);
SELECT set_config('yulalab.purge_role', :'purge_role', true);
SELECT pg_advisory_xact_lock(hashtextextended('yulalab:0007:' || :'target_schema', 0));
\ir ../migrations/0007_request_gate.sql
COMMIT;
