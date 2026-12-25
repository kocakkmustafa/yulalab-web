-- YL-052a: every migration on a NEW, EMPTY database, in the order of migration-order.json, each in its own
-- transaction, with one line of state before the first and after each. Tried by tests/db-effective-rights.test.ts.
-- Run prepare-empty-target.sql first. Order and founder steps: docs/operations/empty-target-accesses.md.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> --set=intake_role=<r> \
--     --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=tally_role=<r> --file db/operations/apply-empty-target.sql
--
-- WHY NOT THE OTHER TWO WAYS on a database at a provider: migrate.mjs applies to a local test database only, and
-- apply-0001-0004-atomic.sql locks system tables, which only a superuser may do. It guards tables that already hold data;
-- here there are none, and this file refuses to start when the schema holds anything.
-- WHY THE ADMIN'S LOGIN and not the migration role's: an admin without superuser is a member of every role it creates, and
-- 0008 accepts that only from the login that runs it. The admin acts as the migration role (SET ROLE), which owns every object.
-- IT STOPS at the first error; the file that failed leaves nothing. The database holds nothing personal yet: remove the
-- schema and the roles (last section of the document) and start again. Never "continue" by hand.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
SET client_min_messages = warning; -- the files' "does not exist, skipping" notices are normal here
SELECT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = :'schema'::regnamespace)
    OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = :'schema'::regnamespace) AS not_empty \gset
\if :not_empty
  \warn the schema is not empty: nothing was run
  DO $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
\endif

GRANT :"owner_role", :"view_owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
GRANT :"view_owner_role" TO :"owner_role" WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
SET ROLE :"owner_role";
SELECT set_config('search_path', quote_ident(:'schema'), false), set_config('yulalab.target_schema', :'schema', false),
       set_config('yulalab.intake_role', :'intake_role', false), set_config('yulalab.mail_role', :'mail_role', false),
       set_config('yulalab.purge_role', :'purge_role', false), set_config('yulalab.count_role', :'count_role', false),
       set_config('yulalab.tally_role', :'tally_role', false),
       set_config('yulalab.view_owner_role', :'view_owner_role', false) \g /dev/null
\set step before
\ir empty-target-state.sql

-- >>> migrations (scripts/db/empty-target.mjs write)
\o /dev/null
BEGIN;
\ir ../migrations/0001_attribution.sql
COMMIT;
\o
\set step 0001_attribution
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0002_leads_consents_outbox.sql
COMMIT;
\o
\set step 0002_leads_consents_outbox
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0003_data_request_verification.sql
COMMIT;
\o
\set step 0003_data_request_verification
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0004_access_boundary.sql
-- The row read-live-state.sql looks for. It says which way was taken; the rollback for 0001-0004 refuses it.
INSERT INTO yulalab_migration_ledger (migration_id, prestate)
VALUES ('0001-0004-access-boundary-v2', '{"route": "apply-empty-target", "migration_level": 0, "schema_acl": "not captured"}');
COMMIT;
\o
\set step 0004_access_boundary
\ir empty-target-state.sql

\o /dev/null
\ir ../migrations/0004_studio_qualified_event.sql
\o
\set step 0004_studio_qualified_event
\ir empty-target-state.sql

\o /dev/null
\ir ../migrations/0005_studio_acceptance_metric.sql
\o
\set step 0005_studio_acceptance_metric
\ir empty-target-state.sql

\o /dev/null
\ir ../migrations/0006_funnel_events_locales.sql
\o
\set step 0006_funnel_events_locales
\ir empty-target-state.sql

\o /dev/null
\ir ../migrations/0007_purge_expired_function.sql
\o
\set step 0007_purge_expired_function
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0008_purge_count_view.sql
COMMIT;
\o
\set step 0008_purge_count_view
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0009_request_gate.sql
COMMIT;
\o
\set step 0009_request_gate
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0010_purge_request_gate.sql
COMMIT;
\o
\set step 0010_purge_request_gate
\ir empty-target-state.sql

\o /dev/null
\ir ../migrations/0011_data_request_product.sql
\o
\set step 0011_data_request_product
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0012_data_request_lifecycle.sql
COMMIT;
\o
\set step 0012_data_request_lifecycle
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0013_open_request_ceiling.sql
COMMIT;
\o
\set step 0013_open_request_ceiling
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0014_mail_drain_lease.sql
COMMIT;
\o
\set step 0014_mail_drain_lease
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0015_mail_send_marker.sql
COMMIT;
\o
\set step 0015_mail_send_marker
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0016_purge_role_columns.sql
COMMIT;
\o
\set step 0016_purge_role_columns
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0017_manual_purge_send_marker.sql
COMMIT;
\o
\set step 0017_manual_purge_send_marker
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0018_purge_ended_gate_rows.sql
COMMIT;
\o
\set step 0018_purge_ended_gate_rows
\ir empty-target-state.sql

\o /dev/null
\ir ../migrations/0019_display_locale.sql
\o
\set step 0019_display_locale
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0020_narrow_database_rights.sql
COMMIT;
\o
\set step 0020_narrow_database_rights
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0021_mail_quota_hours.sql
COMMIT;
\o
\set step 0021_mail_quota_hours
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0022_field_speed_counts.sql
COMMIT;
\o
\set step 0022_field_speed_counts
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0023_data_request_functions.sql
COMMIT;
\o
\set step 0023_data_request_functions
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0024_visit_totals.sql
COMMIT;
\o
\set step 0024_visit_totals
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0025_data_request_proofs.sql
COMMIT;
\o
\set step 0025_data_request_proofs
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0026_purge_due_ages.sql
COMMIT;
\o
\set step 0026_purge_due_ages
\ir empty-target-state.sql

\o /dev/null
BEGIN;
\ir ../migrations/0027_tally_login.sql
COMMIT;
\o
\set step 0027_tally_login
\ir empty-target-state.sql
-- <<< migrations

RESET ROLE;
REVOKE :"view_owner_role" FROM :"owner_role";
REVOKE :"owner_role", :"view_owner_role" FROM CURRENT_USER;
\echo done: now read-live-state.sql and read-effective-rights.sql
