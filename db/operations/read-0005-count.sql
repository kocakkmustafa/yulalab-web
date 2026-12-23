-- YL-058: how many rows 0005_studio_acceptance_metric.sql would change. Reads only, two numbers, no row. Only for a database that
-- already has rows and where read-live-state.sql calls 0005 missing; in a new, empty one both are 0 and nobody has to ask.
--   PGOPTIONS='-c search_path=<schema>' psql "<backup address>" --no-psqlrc --file db/operations/read-0005-count.sql
-- The backup access (access-backup.sql) sees every row. `row_security = off` makes that sure: a login that would see only a part
-- gets an error here instead of a number that is too small.
-- Both 0: 0005 changes no row. More than 0: no way back brings those words back, only a copy; the founder is asked first.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL row_security = off;
SELECT (SELECT count(*) FROM attributions WHERE event_name = 'studio_application_qualified') AS visits,
       (SELECT count(*) FROM event_outbox WHERE event_type = 'lead_internal_route' AND payload_json->>'route' = 'studio-qualified') AS notes;
ROLLBACK;
