-- YL-074: can the count see every row of every table that has a period? One line per table, no number of rows, no row read:
--   readable       the views read the table and no missing right and no row rule keeps a row from them
--   not readable   the table is there, but the count would fail on it, or say less than there is (a row rule hides rows without an error)
--   missing        there is no such table
-- A target that stands in only one of the two views (a file ran again without the later one that adds the target) has a line of its
-- own, not readable: counted, it would be a zero although its rows are there.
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
), dated AS (
  -- The targets as the two views spell them: SELECT 'name'::text in the schedule, ('name'::text) in the count.
  SELECT DISTINCT m[1] AS name FROM schedule s, regexp_matches(pg_get_viewdef(s.oid), 'SELECT ''([a-z0-9_]+)''::text', 'g') m
), counted AS (
  SELECT DISTINCT m[1] AS name
    FROM regexp_matches(pg_get_viewdef(to_regclass(format('%I.purge_pending_counts', current_schema()))), '\(''([a-z0-9_]+)''::text\)', 'g') m
), one_sided AS (
  SELECT name FROM dated FULL JOIN counted USING (name) WHERE dated.name IS NULL OR counted.name IS NULL
), names AS (
  SELECT unnest(ARRAY['attributions', 'leads', 'event_outbox', 'data_requests', 'request_gate_buckets', 'request_gate_salts',
                      'mail_quota_hours', 'field_speed_counts', 'data_request_proofs']) AS name
  UNION
  SELECT c.relname::text FROM used u JOIN pg_catalog.pg_class c ON c.oid = u.tab
  UNION
  SELECT name FROM one_sided
), found AS (
  SELECT n.name, to_regclass(format('%I.%I', current_schema(), n.name)) AS tab FROM names n
), rules AS (
  -- The row rules that apply to the reader: for everybody, for itself, or for a role whose rights it has.
  SELECT p.polrelid AS tab, p.polpermissive AS opens, pg_get_expr(p.polqual, p.polrelid) IS NOT DISTINCT FROM 'true' AS every_row
    FROM pg_catalog.pg_policy p CROSS JOIN schedule s
   WHERE p.polcmd IN ('r', '*')
     AND EXISTS (SELECT 1 FROM unnest(p.polroles) r(id) WHERE CASE WHEN r.id = 0 THEN true ELSE pg_has_role(s.reader, r.id, 'USAGE') END)
), chain AS (
  -- The role that runs this may read both views, and they belong to the role that may read the tables.
  SELECT count(*) = 2 AND EXISTS (SELECT 1 FROM counted) AS whole
    FROM schedule s
    JOIN pg_catalog.pg_class v ON v.relowner = s.reader AND v.relkind = 'v'
     AND v.oid IN (to_regclass(format('%I.purge_pending_counts', current_schema())), to_regclass(format('%I.purge_due_ages', current_schema())))
     AND has_schema_privilege(current_schema(), 'USAGE') AND has_table_privilege(v.oid, 'SELECT')
)
SELECT f.name AS table_name,
       CASE
         WHEN f.name IN (SELECT name FROM one_sided) THEN 'not readable'
         WHEN f.tab IS NULL THEN 'missing'
         WHEN (SELECT whole FROM chain)
          AND c.relkind IN ('r', 'p') -- behind another view its rights and row rules would not be seen here
          AND EXISTS (SELECT 1 FROM used u WHERE u.tab = f.tab)
          AND NOT EXISTS (
                SELECT 1 FROM used u
                 WHERE u.tab = f.tab
                   AND NOT (has_schema_privilege(u.reader, current_schema(), 'USAGE')
                            AND CASE WHEN u.col > 0 THEN has_column_privilege(u.reader, u.tab, u.col::smallint, 'SELECT')
                                     ELSE has_any_column_privilege(u.reader, u.tab, 'SELECT') END))
          AND (NOT c.relrowsecurity OR (
                EXISTS (SELECT 1 FROM rules WHERE rules.tab = f.tab AND opens AND every_row)
                AND NOT EXISTS (SELECT 1 FROM rules WHERE rules.tab = f.tab AND NOT opens AND NOT every_row)))
         THEN 'readable'
         ELSE 'not readable'
       END AS state
  FROM found f
  LEFT JOIN pg_catalog.pg_class c ON c.oid = f.tab
 ORDER BY f.name
