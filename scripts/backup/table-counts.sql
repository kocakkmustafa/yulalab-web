-- YL-055: rows per table of one schema, "schema.table|rows", to be compared with copy-counts.sh. Reads only. Run it as the backup
-- login (it passes the row rules); any other login counts too few.
--   psql "<address>" --no-psqlrc -q -A -t --set=schema=<s> --file scripts/backup/table-counts.sql | LC_ALL=C sort
\set ON_ERROR_STOP on
SELECT format('SELECT %L, count(*) FROM %I.%I', quote_ident(schemaname) || '.' || quote_ident(tablename), schemaname, tablename)
  FROM pg_catalog.pg_tables WHERE schemaname = :'schema' ORDER BY tablename \gexec
