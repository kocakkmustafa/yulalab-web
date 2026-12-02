-- Applies 0008 (counting-only purge view) in one transaction. APPLY ORDER: 0004 -> 0007 -> 0008;
-- 0004 IS NOT RE-RUN AFTER THIS (its postflight refuses the extra policies). Local candidate;
-- nothing here touches a production database. Run it as the role that owns the tables.
--
--   psql "$MIGRATION_DATABASE_URL" --no-psqlrc \
--     --set=target_schema=<schema> --set=count_role=<dedicated role> --set=purge_role=<role> \
--     --file db/operations/apply-0008-purge-count-view.sql
--
-- The count role must already exist: NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB, member of no
-- role, no other grant. Founder gate (WEB-108): creating it and storing its connection string as the
-- Actions secret YULA_COUNT_DATABASE_URL is a founder step; no workflow can do it.
-- Re-running is safe (policies and view are rebuilt, then the postflight checks again).
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('search_path', quote_ident(:'target_schema'), true);
SELECT set_config('yulalab.count_role', :'count_role', true);
SELECT set_config('yulalab.purge_role', :'purge_role', true);
SELECT pg_advisory_xact_lock(hashtextextended('yulalab:0008:' || :'target_schema', 0));
\ir ../migrations/0008_purge_count_view.sql
COMMIT;
