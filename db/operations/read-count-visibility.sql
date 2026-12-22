-- YL-074: can the count see every row of every table that has a period? One line per table, no number of rows, no row read:
--   readable       the views read the table and no missing right and no row rule keeps a row from them
--   not readable   the table is there, but the count would fail on it, or say less than there is (a row rule hides rows without an error)
--   missing        there is no such table
-- Reads the catalog only. For the count role, with the schema of the site as the first of the search path; plain SQL, one statement
-- (scripts/ops/purge-count-report.ts and .github/workflows/purge-count.yml both run it).
-- The names below have to be there; every other table purge_due_schedule reads is checked as well, without being named here.
WITH schedule AS (
  SELECT c.oid, c.relowner AS reader
    FROM pg_catalog.pg_class c
   WHERE c.oid = to_regclass(format('%I.purge_due_schedule', current_schema()))
), used AS (
  SELECT DISTINCT d.refobjid AS tab, d.refobjsubid AS col, s.reader
    FROM schedule s
    JOIN pg_catalog.pg_rewrite r ON r.ev_class = s.oid
    JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.objid = r.oid
                               AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid <> s.oid
), names AS (
  SELECT unnest(ARRAY['attributions', 'leads', 'event_outbox', 'data_requests', 'request_gate_buckets', 'request_gate_salts',
                      'mail_quota_hours', 'field_speed_counts']) AS name
  UNION
  SELECT c.relname::text FROM used u JOIN pg_catalog.pg_class c ON c.oid = u.tab
), found AS (
  SELECT n.name, to_regclass(format('%I.%I', current_schema(), n.name)) AS tab FROM names n
), chain AS (
  -- The role that runs this may read both views, and they belong to the role that may read the tables.
  SELECT count(*) = 2 AS whole
    FROM schedule s
    JOIN pg_catalog.pg_class v ON v.relowner = s.reader AND v.relkind = 'v'
     AND v.oid IN (to_regclass(format('%I.purge_pending_counts', current_schema())), to_regclass(format('%I.purge_due_ages', current_schema())))
     AND has_schema_privilege(current_schema(), 'USAGE') AND has_table_privilege(v.oid, 'SELECT')
)
SELECT f.name AS table_name,
       CASE
         WHEN f.tab IS NULL THEN 'missing'
         WHEN (SELECT whole FROM chain)
          AND EXISTS (SELECT 1 FROM used u WHERE u.tab = f.tab)
          AND NOT EXISTS (
                SELECT 1 FROM used u
                 WHERE u.tab = f.tab
                   AND NOT (has_schema_privilege(u.reader, current_schema(), 'USAGE')
                            AND CASE WHEN u.col > 0 THEN has_column_privilege(u.reader, u.tab, u.col::smallint, 'SELECT')
                                     ELSE has_any_column_privilege(u.reader, u.tab, 'SELECT') END))
          AND (NOT c.relrowsecurity OR (
                EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                         WHERE p.polrelid = f.tab AND p.polpermissive AND p.polcmd IN ('r', '*')
                           AND (0 = ANY (p.polroles) OR (SELECT reader FROM schedule) = ANY (p.polroles))
                           AND pg_get_expr(p.polqual, p.polrelid) = 'true')
                AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                                 WHERE p.polrelid = f.tab AND NOT p.polpermissive AND p.polcmd IN ('r', '*')
                                   AND (0 = ANY (p.polroles) OR (SELECT reader FROM schedule) = ANY (p.polroles))
                                   AND pg_get_expr(p.polqual, p.polrelid) IS DISTINCT FROM 'true')))
         THEN 'readable'
         ELSE 'not readable'
       END AS state
  FROM found f
  LEFT JOIN pg_catalog.pg_class c ON c.oid = f.tab
 ORDER BY f.name
