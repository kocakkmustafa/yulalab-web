-- WEB-188: READ-ONLY report of who may do what on event_outbox, leads and data_requests.
-- It is the companion of read-live-state.sql: that file says which migrations a database carries, this
-- one says which table, column and row-level-security rights the intake, mail and purge roles hold today.
-- It answers "does the mail role really have SELECT, DELETE and UPDATE on four columns only?" before the
-- mail queue is switched on against a live database.
--
-- Who runs it: whoever holds database access (a founder step, like WEB-048 and WEB-129). Not CI, not a
-- deploy. Any login that can read the system catalogs is enough; no application role is needed and the
-- migration role is not required.
--
--   PGOPTIONS='-c search_path=<schema>' psql "$DATABASE_URL" --no-psqlrc --csv --file db/operations/read-mail-grants.sql
--
-- <schema> is the schema the migrations were applied to (the one the apply-* scripts take as
-- target_schema). The script looks at that schema only: current_schema(). Nothing else is a parameter.
-- The three roles are not named on the command line: they are found by the policy names 0004_access_boundary
-- creates (yulalab_intake_access, yulalab_mail_*, yulalab_purge_access) on those three tables.
--
-- What it reads: the system catalogs only (pg_class, pg_namespace, pg_attribute, pg_policy, pg_roles and
-- the ACL decoder aclexplode). It never reads a row of event_outbox, leads or data_requests, so no value,
-- count or personal data can appear in the output. It prints no connection string, host or key.
--
-- What it writes: nothing. One READ ONLY transaction, SELECT statements only, then ROLLBACK;
-- tests/read-mail-grants.test.ts rejects any other statement in this file.
--
-- Output: one table, columns bolum, nesne, rol_tipi, rol, ayrinti. Ordered by bolum, nesne, rol_tipi, rol.
--   bolum tablo     table-level rights per role, ayrinti is the privilege list, for example
--                   "DELETE, SELECT"; "(yok)" when the role holds none
--   bolum sutun     column-level rights, ayrinti reads "UPDATE (attempts, delivered_at, purge_at)" (plus
--                   send_started_at once 0015 is applied)
--   bolum rls       row-level security of the table, ayrinti "etkin=true, zorlanmis=true"; rol is empty
--   bolum politika  one row per policy and role it applies to, ayrinti "<policy name> <SELECT|INSERT|
--                   UPDATE|DELETE|ALL>"
--   nesne           the table (event_outbox, leads or data_requests)
--   rol_tipi        intake, mail or purge (found as described above), otherwise diger
--   rol             the role name; PUBLIC for the all-roles entry
-- Table rights are the direct grants in the table ACL. A role that only inherits a right through
-- membership in another role does not show it; the roles of 0004 are NOINHERIT logins, so it matters little.
\set ON_ERROR_STOP on
BEGIN READ ONLY;

WITH
ctx AS (SELECT n.oid AS nsp FROM pg_namespace n WHERE n.nspname = current_schema()),
tbl AS (
  SELECT c.oid, c.relname::text AS relname, c.relowner, c.relacl,
         c.relrowsecurity AS rls, c.relforcerowsecurity AS frc
    FROM pg_class c
    JOIN ctx ON c.relnamespace = ctx.nsp
   WHERE c.relkind IN ('r', 'p')
     AND c.relname IN ('event_outbox', 'leads', 'data_requests')
),
pol AS (
  SELECT p.polrelid, p.polname::text AS polname, p.polcmd::text AS polcmd, r.role_oid
    FROM pg_policy p
    JOIN tbl ON tbl.oid = p.polrelid
   CROSS JOIN LATERAL unnest(p.polroles) AS r(role_oid)
),
kind AS (
  SELECT DISTINCT
         CASE WHEN polname = 'yulalab_intake_access' THEN 'intake'
              WHEN polname LIKE 'yulalab_mail\_%' THEN 'mail'
              WHEN polname = 'yulalab_purge_access' THEN 'purge' END AS kind,
         role_oid
    FROM pol
   WHERE role_oid <> 0
     AND (polname = 'yulalab_intake_access' OR polname LIKE 'yulalab_mail\_%' OR polname = 'yulalab_purge_access')
),
tacl AS (
  SELECT t.relname, a.grantee AS role_oid, a.privilege_type
    FROM tbl t
   CROSS JOIN LATERAL aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) AS a
),
cacl AS (
  SELECT t.relname, att.attname::text AS attname, a.grantee AS role_oid, a.privilege_type
    FROM tbl t
    JOIN pg_attribute att ON att.attrelid = t.oid AND att.attnum > 0 AND NOT att.attisdropped AND att.attacl IS NOT NULL
   CROSS JOIN LATERAL aclexplode(att.attacl) AS a
),
roles_seen AS (
  SELECT role_oid FROM tacl
  UNION SELECT role_oid FROM cacl
  UNION SELECT role_oid FROM kind
),
rname AS (
  SELECT s.role_oid,
         CASE WHEN s.role_oid = 0 THEN 'PUBLIC' ELSE coalesce(r.rolname::text, '?') END AS rol,
         coalesce((SELECT string_agg(DISTINCT k.kind, '+' ORDER BY k.kind) FROM kind k WHERE k.role_oid = s.role_oid), 'diger') AS rol_tipi
    FROM roles_seen s
    LEFT JOIN pg_roles r ON r.oid = s.role_oid
),
rows_out AS (
  SELECT 1 AS ord, 'tablo' AS bolum, t.relname AS nesne, n.rol_tipi, n.rol,
         coalesce((SELECT string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type)
                     FROM tacl x WHERE x.relname = t.relname AND x.role_oid = n.role_oid), '(yok)') AS ayrinti
    FROM tbl t
   CROSS JOIN rname n
  UNION ALL
  SELECT 2, 'sutun', c.relname, n.rol_tipi, n.rol,
         c.privilege_type || ' (' || string_agg(c.attname, ', ' ORDER BY c.attname) || ')'
    FROM cacl c
    JOIN rname n ON n.role_oid = c.role_oid
   GROUP BY c.relname, n.rol_tipi, n.rol, c.privilege_type
  UNION ALL
  SELECT 3, 'rls', t.relname, '', '',
         'etkin=' || t.rls::text || ', zorlanmis=' || t.frc::text
    FROM tbl t
  UNION ALL
  SELECT 4, 'politika', t.relname, n.rol_tipi, n.rol,
         p.polname || ' ' || CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE'
                                           WHEN 'd' THEN 'DELETE' ELSE 'ALL' END
    FROM pol p
    JOIN tbl t ON t.oid = p.polrelid
    JOIN rname n ON n.role_oid = p.role_oid
)
SELECT bolum, nesne, rol_tipi, rol, ayrinti
  FROM rows_out
 ORDER BY ord, nesne, rol_tipi, rol, ayrinti;

ROLLBACK;
