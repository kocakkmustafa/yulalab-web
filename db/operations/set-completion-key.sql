-- YL-052f: stores what the database needs to check the staff credential of POST /api/data-request/complete (table of 0023).
-- It stores a digest of a digest (0023, completion-proof.mjs) and the end date. The credential itself is read from the
-- environment by a local script and never reaches psql, the database, its log, a file or a command line.
--
-- From the repository root, in a terminal of the operator, with the SAME two values the site gets:
--   read -rs DATA_REQUEST_COMPLETION_SECRET && export DATA_REQUEST_COMPLETION_SECRET      (nothing is shown while typing)
--   psql "<address of the table owner>" --no-psqlrc --set=schema=<s> --set=expires_at=2027-01-31T00:00:00Z \
--     --file db/operations/set-completion-key.sql
--   unset DATA_REQUEST_COMPLETION_SECRET
--
-- Replaces a stored key. Order for a new credential: this file first, then the value at the host. Between the two, staff calls answer 401.
--
-- To close at once (credential seen by somebody), as the table owner with the schema as search_path. It has to print one row; none
-- means that no key is stored. Only the code that knows 0023 asks the database: replace the value at the site as well.
--   BEGIN;
--   ALTER TABLE data_request_completion_key NO FORCE ROW LEVEL SECURITY;
--   UPDATE data_request_completion_key SET expires_at = clock_timestamp() RETURNING expires_at;
--   ALTER TABLE data_request_completion_key FORCE ROW LEVEL SECURITY;
--   COMMIT;
-- Do not delete the row before the second step (second-step-0023-request-rights.sql): without a row the site completes in the old way.
\set ON_ERROR_STOP on
\set stored `node --no-warnings db/operations/completion-proof.mjs`
\if :SHELL_ERROR
  \warn no key: run this from the repository root, with node and the variable set
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
BEGIN;
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', :'schema'), true), set_config('lock_timeout', '5s', true) \g /dev/null
SELECT :'expires_at' ~ '^\d{4}-\d\d-\d\dT[\d:.]+Z$' AND :'expires_at'::timestamptz > now() AS usable \gset
\if :usable
\else
  \warn expires_at has to be a UTC instant that is still ahead, like 2027-01-31T00:00:00Z
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
ALTER TABLE data_request_completion_key NO FORCE ROW LEVEL SECURITY;
INSERT INTO data_request_completion_key (proof_sha256, expires_at) VALUES (:'stored', :'expires_at')
    ON CONFLICT (one_row) DO UPDATE SET proof_sha256 = excluded.proof_sha256, expires_at = excluded.expires_at;
ALTER TABLE data_request_completion_key FORCE ROW LEVEL SECURITY;
COMMIT;
\echo stored: the completion key ends :expires_at
