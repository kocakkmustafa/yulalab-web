-- YL-052a: READ-ONLY table of the rights that REALLY apply on a database with all migrations, next to the expected ones.
-- Every difference is RED and the run ends with exit code 3; all as expected: exit code 0.
--
-- From the repository root (it asks `node` for the expected rights):
--   psql "<address of the plan role>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> \
--     --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=tally_role=<r> \
--     [--set=backup_role=<r>] [--set=plan_role=<r>] [--set=desk_role=<r>] [--set=admin_role=<r>] [--set=known='<a>;<b>'] [--set=view_bodies='<json>'] [--set=second_step_0023=done] [--set=role_paths=done] --file db/operations/read-effective-rights.sql
--
-- Leave backup_role, plan_role and desk_role out while they do not exist; any role that is not named and holds a right is red.
-- admin_role: only where the admin is no superuser. PostgreSQL makes it a member (ADMIN only) of each role it creates and does
-- not let it leave; that one membership is then shown as info. It is a real power: that login can take any of these roles.
-- known: findings a person has read, understood and accepted (the provider's own superuser, an extension it always ships), word for word
-- as the red line prints them under "actual", with ";" between two. If the same role later gets one more power, it is red again.
-- They stay visible as info. Never put one there only to make the table green.
--
-- "Really" = has_*_privilege: what a role holds itself, through PUBLIC and through an inherited role. Memberships are listed on
-- their own, because SET ROLE needs no inheritance. Reads system catalogs only, never a row of a table; prints role, table
-- and column names and rules, no address, no password. It cannot see: whether a password is set, what a function outside the
-- schema does, settings PostgreSQL shows to superusers only, or which schema the site asks for (src/server/db.ts sends it).
--
-- EXPECTED comes from the repository, not from this file: tests/helpers/db-role-matrix.ts (rights, columns, functions; decided by
-- hand) and expected-definitions.json (row rules, triggers, foreign keys, function and view bodies, what the views read; refreshed from the
-- migrations). PostgreSQL may print a view differently in another major version. Where none is recorded, the bodies are printed as info; compare them:
-- view_bodies = {"<major> <view>": "<actual>", ...} from a throwaway database of the same major version, fresh from the migrations. It replaces the record.
-- second_step_0023: only after second-step-0023-request-rights.sql ran. The form role's UPDATE on data_requests is then red, not expected.
-- role_paths: only after set-role-paths.sql ran. Without the name the four paths are red; with it a login without its path, or with another one, is.
-- A function that the matrix gives to the view owner is expected to belong to it and to run with its rights (0023).
\set ON_ERROR_STOP on
\if :{?second_step_0023} \else \set second_step_0023 '' \endif
\if :{?role_paths} \else \set role_paths '' \endif
\if :{?backup_role} \else \set backup_role '' \endif
\if :{?plan_role} \else \set plan_role '' \endif
\if :{?desk_role} \else \set desk_role '' \endif
\if :{?admin_role} \else \set admin_role '' \endif
\if :{?known} \else \set known '' \endif
\if :{?view_bodies} \else \set view_bodies '' \endif
\set matrix `node --no-warnings scripts/db/empty-target.mjs expected`
\if :SHELL_ERROR
  \warn the expected rights could not be read: run this from the repository root, with node
  DO $$ BEGIN RAISE EXCEPTION 'no expected rights'; END $$;
\endif
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL TimeZone = 'UTC'; -- a view prints a stored moment in the time of the session
WITH
r AS (
  SELECT v.kind, v.name, p.oid, p.rolconnlimit, v.attributes, v.lim,
         CASE WHEN :'role_paths' = 'done' AND v.kind IN ('intake', 'mail', 'purge', 'tally') THEN 'search_path=' || quote_ident(:'schema') ELSE v.settings END AS settings,
         concat_ws(' ', CASE WHEN rolcanlogin THEN 'login' ELSE 'nologin' END, CASE WHEN rolsuper THEN 'SUPERUSER' END, CASE WHEN rolbypassrls THEN 'bypassrls' END,
           CASE WHEN rolcreaterole THEN 'CREATEROLE' END, CASE WHEN rolcreatedb THEN 'CREATEDB' END, CASE WHEN rolreplication THEN 'REPLICATION' END, CASE WHEN rolinherit THEN 'INHERIT' END,
           'VALID UNTIL ' || nullif(rolvaliduntil, 'infinity')) AS found
    FROM (VALUES ('owner', :'owner_role', 'login', 5, ''), ('viewowner', :'view_owner_role', 'nologin', NULL, ''),
                 ('intake', :'intake_role', 'login', 60, ''), ('mail', :'mail_role', 'login', 5, ''), ('purge', :'purge_role', 'login', 5, ''),
                 ('count', :'count_role', 'login', 5, 'statement_timeout=10s'), ('tally', :'tally_role', 'login', 10, ''),
                 ('backup', :'backup_role', 'login bypassrls', 2, 'default_transaction_read_only=on'),
                 ('plan', :'plan_role', 'login', 2, 'default_transaction_read_only=on; statement_timeout=30s'),
                 ('desk', :'desk_role', 'login', 2, 'default_transaction_read_only=on; statement_timeout=30s')) v(kind, name, attributes, lim, settings)
    LEFT JOIN pg_roles p ON p.rolname = v.name
   WHERE v.name <> ''
),
ours AS (SELECT * FROM r WHERE oid IS NOT NULL),
ns AS (SELECT n.oid, n.nspname, n.nspowner, n.nspacl FROM pg_namespace n WHERE n.nspname = :'schema'),
-- Expected rights. "" is nothing; without brackets the whole table; "ALL" is an owner's full set.
want AS (
  SELECT key AS rel, value AS answer, value->>'columns' AS columns, CASE WHEN value->>'viewowner' = 'ALL' THEN 'view security_barrier=true' ELSE value->>'rowSecurity' END AS shape,
         CASE WHEN value->>'viewowner' = 'ALL' THEN :'view_owner_role' ELSE :'owner_role' END AS owner
    FROM json_each(:'matrix'::json->'relations')
   WHERE key <> 'yulalab_migration_runner_ledger' OR EXISTS (SELECT 1 FROM pg_class c JOIN ns ON ns.oid = c.relnamespace WHERE c.relname = key) -- only where migrate.mjs ran
),
rel AS (
  SELECT c.oid, c.relname::text AS rel, pg_get_userbyid(c.relowner) AS owner,
         (SELECT string_agg(attname, ' ' ORDER BY attname COLLATE "C") FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) AS columns,
         CASE WHEN c.relkind = 'v' THEN 'view ' || coalesce(array_to_string(c.reloptions, ','), 'without options')
              WHEN c.relkind <> 'r' THEN 'unexpected kind ' || c.relkind::text
              WHEN c.relrowsecurity AND c.relforcerowsecurity THEN 'forced' WHEN c.relrowsecurity THEN 'not forced' ELSE 'none' END AS shape
    FROM pg_class c JOIN ns ON ns.oid = c.relnamespace WHERE c.relkind NOT IN ('i', 'I', 'c', 't')
),
rights AS ( -- for every relation of the schema and every role of ours
  SELECT rel.rel, ours.kind,
         (SELECT CASE WHEN count(*) FILTER (WHERE whole) = 8 THEN 'ALL'
                      ELSE coalesce(string_agg(CASE WHEN whole THEN verb ELSE verb || '(' || part || ')' END, ' ' ORDER BY pos) FILTER (WHERE whole OR part IS NOT NULL), '') END
            FROM (SELECT verb, pos, has_table_privilege(ours.oid, rel.oid, verb) AS whole,
                         CASE WHEN verb IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') THEN
                           (SELECT string_agg(attname, ' ' ORDER BY attname COLLATE "C") FROM pg_attribute
                             WHERE attrelid = rel.oid AND attnum > 0 AND NOT attisdropped AND has_column_privilege(ours.oid, rel.oid, attnum, verb)) END AS part
                    FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) WITH ORDINALITY v(verb, pos)) x) AS held
    FROM rel CROSS JOIN ours
),
want_rights AS (
  SELECT w.rel, k.kind, k.expected FROM want w CROSS JOIN LATERAL (
    SELECT key AS kind, CASE WHEN :'second_step_0023' = 'done' AND w.rel = 'data_requests' AND key = 'intake' THEN regexp_replace(value, ' UPDATE\([^)]*\)', '') ELSE value END AS expected
      FROM json_each_text(w.answer) WHERE key NOT IN ('columns', 'rowSecurity')
    UNION ALL SELECT 'backup', CASE WHEN w.shape LIKE 'view%' THEN '' ELSE 'SELECT' END WHERE :'backup_role' <> ''
    UNION ALL SELECT 'plan', CASE WHEN w.shape = 'none' THEN 'SELECT' ELSE '' END WHERE :'plan_role' <> ''
    -- access-desk.sql: these columns of two tables, and the two row rules below.
    UNION ALL SELECT 'desk', CASE w.rel WHEN 'leads' THEN 'SELECT(company created_at display_locale email id intent message name product_slug retention_until)'
                                        WHEN 'data_requests' THEN 'SELECT(created_at display_locale email id product request_type)' ELSE '' END WHERE :'desk_role' <> '') k
),
want_def AS (SELECT s.key AS section, d.key AS object, d.value AS expected FROM json_each(:'matrix'::json->'definitions') s,
              json_each_text(CASE WHEN s.key = 'view body' THEN coalesce(nullif(:'view_bodies', '')::json, s.value) ELSE s.value END) d
              WHERE s.key <> 'view body' OR d.key LIKE current_setting('server_version_num')::int / 10000 || ' %'
             UNION ALL SELECT 'row rule', 'event_outbox.yulalab_intake_no_staff_notice', $$intake a restrictive: - | (event_type <> 'data_request_staff_notice'::text)$$ WHERE :'second_step_0023' = 'done'
             UNION ALL SELECT 'row rule', o || '.yulalab_desk_read', 'desk r: ' || e || ' | -' FROM (VALUES ('leads', $$((status <> 'closed'::text) AND (retention_until > now()))$$),
               ('data_requests', $$((verification_state = 'verified'::text) AND (completed_at IS NULL) AND (created_at > (now() - '90 days'::interval)))$$)) v(o, e) WHERE :'desk_role' <> ''),
def(section, object, found) AS (
  -- Row rules: role, command (r read, a insert, w update, d delete, * all): USING | CHECK.
  SELECT 'row rule', rel.rel || '.' || p.polname,
         (SELECT string_agg(CASE WHEN o = 0 THEN 'PUBLIC' ELSE coalesce((SELECT kind FROM ours WHERE ours.oid = o), pg_get_userbyid(o)) END, ',') FROM unnest(p.polroles) o)
         || ' ' || p.polcmd::text || CASE WHEN p.polpermissive THEN '' ELSE ' restrictive' END || ': '
         || regexp_replace(replace(coalesce(pg_get_expr(p.polqual, p.polrelid), '-') || ' | ' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-'),
                                   quote_ident(:'schema') || '.', ''), '\s+', ' ', 'g')
    FROM pg_policy p JOIN rel ON rel.oid = p.polrelid
  UNION ALL SELECT 'trigger', rel.rel || '.' || tgname, tgenabled::text || ' ' || replace(pg_get_triggerdef(t.oid), quote_ident(:'schema') || '.', '')
    FROM pg_trigger t JOIN rel ON rel.oid = tgrelid WHERE NOT tgisinternal
  UNION ALL SELECT 'trigger', rel.rel || '.' || rulename, 'rewrite rule' FROM pg_rewrite JOIN rel ON rel.oid = ev_class WHERE rulename <> '_RETURN'
  UNION ALL SELECT 'foreign key', rel.rel || '.' || conname, replace(pg_get_constraintdef(f.oid), quote_ident(:'schema') || '.', '') FROM pg_constraint f JOIN rel ON rel.oid = conrelid WHERE contype = 'f'
  UNION ALL SELECT 'view body', current_setting('server_version_num')::int / 10000 || ' ' || rel.rel, md5(replace(pg_get_viewdef(rel.oid), quote_ident(:'schema') || '.', '')) FROM rel WHERE rel.shape LIKE 'view%'
  UNION ALL SELECT 'function body', replace(p.oid::regprocedure::text, quote_ident(:'schema') || '.', ''), md5(replace(coalesce(p.prosrc, '') || coalesce(p.prosqlbody::text, ''), quote_ident(:'schema') || '.', ''))
    FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace
  -- What a view takes from which column; "whole row" is a row used as one value, which hides its columns.
  UNION ALL SELECT 'view reads', rel.rel, coalesce((SELECT string_agg(DISTINCT CASE WHEN d.refobjid = rel.oid THEN NULL ELSE coalesce(src.rel, d.refobjid::regclass::text) || coalesce('.' || a.attname, '') END, ' ')
         FROM pg_depend d LEFT JOIN rel src ON src.oid = d.refobjid LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid AND d.refobjsubid > 0
        WHERE d.classid = 'pg_rewrite'::regclass AND d.objid = w.oid AND d.refclassid = 'pg_class'::regclass), '')
         || CASE WHEN w.ev_action::text ~ '\{VAR :varno \d+ :varattno 0 ' THEN ' WHOLE ROW' ELSE '' END
    FROM pg_rewrite w JOIN rel ON rel.oid = w.ev_class WHERE w.rulename = '_RETURN'
),
want_fn AS (SELECT key AS name, (SELECT string_agg(k, ' ' ORDER BY k COLLATE "C") FROM json_array_elements_text(value) k) AS kinds FROM json_each(:'matrix'::json->'functions')),
fn AS (
  SELECT replace(p.oid::regprocedure::text, quote_ident(:'schema') || '.', '') AS name,
         (SELECT string_agg(kind, ' ' ORDER BY kind COLLATE "C") FROM ours WHERE has_function_privilege(ours.oid, p.oid, 'EXECUTE')) || '; owner ' || pg_get_userbyid(p.proowner)
         || CASE WHEN p.prosecdef THEN '; SECURITY DEFINER' ELSE '' END || '; ' || coalesce(array_to_string(p.proconfig, ','), 'no search_path') AS found
    FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace
),
acl AS ( -- every single grant on an object of ours, for grants to others and grants that may be passed on
  SELECT c.relname::text AS object, a.*, c.relowner AS holder FROM pg_class c JOIN ns ON ns.oid = c.relnamespace, aclexplode(c.relacl) a
  UNION ALL SELECT c.relname || '.' || t.attname, a.*, c.relowner FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid JOIN ns ON ns.oid = c.relnamespace, aclexplode(t.attacl) a
  UNION ALL SELECT p.proname::text, a.*, p.proowner FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  UNION ALL SELECT 'schema', a.*, ns.nspowner FROM ns, aclexplode(coalesce(ns.nspacl, acldefault('n', ns.nspowner))) a
),
accepted AS (SELECT trim(n) AS name FROM unnest(string_to_array(:'known', ';')) n WHERE trim(n) <> ''),
stranger AS ( -- every other role with a power over this database, however it got it; "plain" is all an admin that is no superuser needs
  SELECT o.rolname::text AS name, concat_ws(' ', CASE WHEN o.rolsuper THEN 'superuser' END, CASE WHEN o.rolbypassrls THEN 'bypassrls' END, CASE WHEN o.rolreplication THEN 'replication' END,
           CASE WHEN d.datdba = o.oid THEN 'owner of the database' END,
           (SELECT 'may act as ' || string_agg(p.rolname, ' ' ORDER BY p.rolname) FROM pg_roles p WHERE NOT o.rolsuper AND p.oid <> o.oid AND pg_has_role(o.oid, p.oid, 'MEMBER')
               AND p.rolname <> 'pg_database_owner' AND (p.rolname ~ '^pg_' OR p.rolname = :'admin_role' OR p.oid = d.datdba OR p.oid IN (SELECT oid FROM ours) OR p.rolsuper OR p.rolbypassrls)
               AND NOT (o.rolname = :'admin_role' AND p.oid IN (SELECT oid FROM ours))), -- our roles come one by one; section 5 judges them
           CASE WHEN NOT o.rolsuper AND d.datdba <> o.oid AND (has_database_privilege(o.oid, d.oid, 'CREATE') OR has_schema_privilege(o.oid, 'public', 'CREATE')) THEN 'may create objects' END) AS power,
         NOT (o.rolsuper OR o.rolreplication OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = o.oid AND m.roleid NOT IN (SELECT oid FROM ours))) AS plain
    FROM pg_roles o JOIN pg_database d ON d.datname = current_database() WHERE o.oid NOT IN (SELECT oid FROM ours) AND o.rolname !~ '^pg_'
),
side(object, name) AS ( -- everything outside the schema that can carry rows or rights past it
  SELECT 'view or other rule that reads our tables', 'rule:' || c.oid::regclass::text FROM pg_depend d JOIN pg_rewrite w ON w.oid = d.objid JOIN pg_class c ON c.oid = w.ev_class
   WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid IN (SELECT oid FROM rel) AND c.oid NOT IN (SELECT oid FROM rel)
  UNION SELECT 'inheritance or partition of our tables', 'inheritance:' || inhparent::regclass || ' > ' || inhrelid::regclass FROM pg_inherits WHERE inhparent IN (SELECT oid FROM rel) OR inhrelid IN (SELECT oid FROM rel)
  UNION SELECT 'SECURITY DEFINER function', 'function:' || p.oid::regprocedure || ' of ' || pg_get_userbyid(p.proowner) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.prosecdef AND n.nspname <> :'schema'
  UNION SELECT 'event trigger', 'event trigger:' || evtname FROM pg_event_trigger
  UNION SELECT 'extension', 'extension:' || extname FROM pg_extension WHERE extname <> 'plpgsql'
  UNION SELECT 'foreign server or wrapper', 'server:' || srvname FROM pg_foreign_server UNION SELECT 'foreign server or wrapper', 'wrapper:' || fdwname FROM pg_foreign_data_wrapper
  UNION SELECT 'subscription', 'subscription:' || subname FROM pg_subscription WHERE subdbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  UNION SELECT 'large object', 'large object:' || oid || ' of ' || pg_get_userbyid(lomowner) FROM pg_largeobject_metadata
),
fact(pos, section, object, role, expected, actual, ok) AS (
  SELECT 1, 'role', name, kind, attributes, coalesce(CASE WHEN oid IS NOT NULL THEN found END, '(role does not exist)'), oid IS NOT NULL AND attributes = found FROM r
  UNION ALL SELECT 2, 'connection limit', name, kind, '1 to ' || lim, rolconnlimit::text, rolconnlimit BETWEEN 1 AND lim FROM ours WHERE lim IS NOT NULL
  UNION ALL SELECT 3, 'role setting', name, kind, settings, x.found, x.found = settings
    FROM ours, LATERAL (SELECT coalesce(string_agg(cfg, '; ' ORDER BY cfg COLLATE "C"), '') AS found FROM pg_db_role_setting s, unnest(s.setconfig) cfg
                         WHERE s.setrole = ours.oid AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))) x
  UNION ALL SELECT 4, 'search path', 'settings of the database, or of all roles', '', 'none', coalesce(string_agg(cfg, '; ' ORDER BY cfg COLLATE "C"), 'none'), count(*) = 0
    FROM pg_db_role_setting s, unnest(s.setconfig) cfg WHERE s.setrole = 0 AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
  UNION ALL SELECT 4, 'server setting', name, '', want, reset_val, reset_val = ANY (string_to_array(want, ' or '))
    FROM pg_settings JOIN (VALUES ('password_encryption', 'scram-sha-256'), ('session_replication_role', 'origin'), ('row_security', 'on'), ('log_statement', 'none or ddl')) v(n, want) ON n = name
  UNION ALL SELECT 4, 'search path', 'schema with the name of a role ("$user" puts it first)', '', 'none', coalesce(string_agg(nspname, ', '), 'none'), count(*) = 0
    FROM pg_namespace WHERE nspname IN (SELECT name FROM r)
  UNION ALL SELECT 5, 'membership', 'in or of one of the roles', '', 'none', coalesce(string_agg(t, ', ' ORDER BY t COLLATE "C") FILTER (WHERE NOT known), 'none'), count(*) FILTER (WHERE NOT known) = 0
    FROM (SELECT format('%s is in %s (admin %s, inherit %s, set %s)', pg_get_userbyid(member), pg_get_userbyid(roleid), admin_option, inherit_option, set_option) AS t,
                 pg_get_userbyid(member) = :'admin_role' AND member NOT IN (SELECT oid FROM ours) AND NOT inherit_option AND NOT set_option AS known
            FROM pg_auth_members WHERE member IN (SELECT oid FROM ours) OR roleid IN (SELECT oid FROM ours)) m
  UNION ALL SELECT 5, 'membership', 'can take each of these roles', :'admin_role', NULL, count(*)::text, NULL
    FROM pg_auth_members WHERE pg_get_userbyid(member) = :'admin_role' AND roleid IN (SELECT oid FROM ours) HAVING count(*) > 0
  UNION ALL SELECT 6, 'other role with power', name, '', CASE WHEN name || '=' || power IN (SELECT name FROM accepted) OR (name = :'admin_role' AND plain) THEN NULL ELSE 'no such power' END, name || '=' || power, false FROM stranger WHERE power <> ''
  UNION ALL SELECT 7, 'database', current_database(), kind, 'CONNECT', x.found, x.found = 'CONNECT'
    FROM ours, LATERAL (SELECT coalesce(string_agg(p, ' ' ORDER BY p COLLATE "C"), '') AS found FROM unnest(ARRAY['CONNECT', 'CREATE', 'TEMPORARY']) p WHERE has_database_privilege(ours.oid, current_database(), p)) x
  UNION ALL SELECT 8, 'schema', 'owner', '', :'owner_role', coalesce((SELECT pg_get_userbyid(nspowner)::text FROM ns), '(schema does not exist)'), coalesce((SELECT pg_get_userbyid(nspowner) = :'owner_role' FROM ns), false)
  UNION ALL SELECT 8, 'schema', 'all that can be used', kind, e.expected, x.found, x.found = e.expected
    FROM ours, LATERAL (SELECT string_agg(t, ', ' ORDER BY t COLLATE "C") AS expected FROM unnest(ARRAY['public', :'schema' || CASE WHEN kind = 'owner' THEN ' +CREATE' ELSE '' END]) t) e,
         LATERAL (SELECT coalesce(string_agg(nspname || CASE WHEN has_schema_privilege(ours.oid, n.oid, 'CREATE') THEN ' +CREATE' ELSE '' END, ', ' ORDER BY nspname COLLATE "C"), '') AS found
                    FROM pg_namespace n WHERE nspname !~ '^(pg_|information_schema$)' AND has_schema_privilege(ours.oid, n.oid, 'USAGE, CREATE')) x
  UNION ALL SELECT 9, 'object', coalesce(w.rel, rel.rel), '', coalesce(w.shape || '; owner ' || w.owner, '(no such object)'), coalesce(rel.shape || '; owner ' || rel.owner, '(missing)'),
         coalesce(rel.shape = w.shape AND rel.owner = w.owner, false) FROM want w FULL JOIN rel ON rel.rel = w.rel
  UNION ALL SELECT 9, 'columns', w.rel, '', w.columns, rel.columns, w.columns = rel.columns FROM want w JOIN rel ON rel.rel = w.rel
  UNION ALL SELECT 10, 'right', coalesce(w.rel, h.rel), coalesce(w.kind, h.kind), coalesce(w.expected, ''), coalesce(h.held, '(missing)'), coalesce(w.expected, '') IS NOT DISTINCT FROM h.held
    FROM want_rights w FULL JOIN rights h ON h.rel = w.rel AND h.kind = w.kind
  UNION ALL SELECT 11, 'right', 'held by any other role or PUBLIC, or may be passed on', '', 'none', coalesce(string_agg(t, ', ' ORDER BY t COLLATE "C"), 'none'), count(*) = 0
    FROM (SELECT DISTINCT format('%s: %s on %s%s', CASE grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(grantee)::text END, privilege_type, object, CASE WHEN is_grantable THEN ' (may pass it on)' ELSE '' END) AS t
            FROM acl WHERE grantee <> holder AND (is_grantable OR grantee NOT IN (SELECT oid FROM ours))) g
  UNION ALL SELECT 12, coalesce(w.section, def.section), coalesce(w.object, def.object), '', coalesce(w.expected, CASE WHEN def.section = 'view body' AND NOT EXISTS (SELECT 1 FROM want_def v WHERE v.section = 'view body') THEN NULL ELSE '(no such definition)' END), coalesce(def.found, '(missing)'), coalesce(w.expected = def.found, false)
    FROM want_def w FULL JOIN def ON def.section = w.section AND def.object = w.object
  UNION ALL SELECT 13, 'function', coalesce(w.name, fn.name), '', coalesce(w.expected, '(no such function)'), coalesce(fn.found, '(missing)'), coalesce(w.expected = fn.found, false)
    FROM (SELECT name, kinds || '; owner ' || CASE WHEN kinds ~ '\mviewowner\M' THEN :'view_owner_role' || '; SECURITY DEFINER' ELSE :'owner_role' END || '; search_path=pg_catalog, pg_temp' AS expected FROM want_fn) w FULL JOIN fn ON fn.name = w.name
  UNION ALL SELECT 14, 'beside the schema', k, '', 'none', coalesce(string_agg(side.name, ', ' ORDER BY side.name COLLATE "C"), 'none'), count(side.name) = 0
    FROM unnest(ARRAY['view or other rule that reads our tables', 'inheritance or partition of our tables', 'SECURITY DEFINER function',
                      'event trigger', 'extension', 'foreign server or wrapper', 'subscription', 'large object']) k
    LEFT JOIN side ON side.object = k AND side.name NOT IN (SELECT name FROM accepted) GROUP BY k
  UNION ALL SELECT 14, 'accepted by hand', name, '', NULL, 'named in known', NULL FROM accepted
  UNION ALL SELECT 15, 'default right', 'for new objects of, or for, one of the roles', '', 'none', coalesce(string_agg(t, ', '), 'none'), count(*) = 0
    FROM (SELECT format('%s: %s on new objects of %s', CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END, a.privilege_type, pg_get_userbyid(d.defaclrole)) AS t
            FROM pg_default_acl d, aclexplode(d.defaclacl) a WHERE a.grantee <> d.defaclrole
             AND (d.defaclrole IN (SELECT oid FROM ours) OR a.grantee IN (SELECT oid FROM ours) OR d.defaclnamespace IN (SELECT oid FROM ns))) d
  UNION ALL SELECT 16, 'outside the schema', 'tables, sequences, SECURITY DEFINER functions, parameters', kind, 'none', x.found, x.found = 'none'
    FROM ours, LATERAL (SELECT coalesce(string_agg(t, ', ' ORDER BY t COLLATE "C"), 'none') AS found FROM (
      SELECT c.oid::regclass::text AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname !~ '^(pg_|information_schema$)' AND n.nspname <> :'schema' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND has_schema_privilege(ours.oid, n.oid, 'USAGE')
         AND (has_table_privilege(ours.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege(ours.oid, c.oid, 'SELECT, INSERT, UPDATE'))
      UNION ALL SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname !~ '^(pg_|information_schema$)' AND n.nspname <> :'schema' AND p.prosecdef AND has_schema_privilege(ours.oid, n.oid, 'USAGE') AND has_function_privilege(ours.oid, p.oid, 'EXECUTE')
      UNION ALL SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname !~ '^(pg_|information_schema$)' AND CASE WHEN c.relkind = 'S' THEN has_schema_privilege(ours.oid, n.oid, 'USAGE') AND has_sequence_privilege(ours.oid, c.oid, 'USAGE, SELECT, UPDATE') END
      UNION ALL SELECT 'parameter ' || parname FROM pg_parameter_acl, aclexplode(paracl) a WHERE a.grantee IN (0, ours.oid)) o) x
  UNION ALL SELECT 17, 'system objects', 'more than PostgreSQL gives to everybody', kind, 'none', x.found, x.found = 'none'
    FROM ours, LATERAL (SELECT coalesce(string_agg(t, ', ' ORDER BY t COLLATE "C"), 'none') AS found FROM (
      SELECT c.relname || ' ' || v AS t FROM pg_class c, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) v
       WHERE c.relnamespace = 'pg_catalog'::regnamespace AND c.relkind IN ('r', 'v') AND has_table_privilege(ours.oid, c.oid, v)
         AND NOT EXISTS (SELECT 1 FROM pg_init_privs i, aclexplode(i.initprivs) a WHERE i.objoid = c.oid AND i.classoid = 'pg_class'::regclass AND i.objsubid = 0 AND a.grantee = 0 AND a.privilege_type = v)
      UNION ALL SELECT c.relname || '(' || t.attname || ') ' || a.privilege_type FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid, aclexplode(t.attacl) a
       WHERE c.relnamespace = 'pg_catalog'::regnamespace AND a.grantee IN (0, ours.oid)
         AND NOT EXISTS (SELECT 1 FROM pg_init_privs i, aclexplode(i.initprivs) b WHERE i.objoid = c.oid AND i.classoid = 'pg_class'::regclass AND i.objsubid = t.attnum AND b.grantee = a.grantee AND b.privilege_type = a.privilege_type)
      UNION ALL SELECT p.proname || '()' FROM pg_proc p
       WHERE p.pronamespace = 'pg_catalog'::regnamespace AND has_function_privilege(ours.oid, p.oid, 'EXECUTE')
         AND EXISTS (SELECT 1 FROM pg_init_privs i WHERE i.objoid = p.oid AND i.classoid = 'pg_proc'::regclass)
         AND NOT EXISTS (SELECT 1 FROM pg_init_privs i, aclexplode(i.initprivs) a WHERE i.objoid = p.oid AND i.classoid = 'pg_proc'::regclass AND a.grantee = 0)) o) x
  UNION ALL SELECT 18, 'publication', 'sends rows of these tables to another server', '', 'none', coalesce(string_agg(pubname, ', '), 'none'), count(*) = 0
    FROM pg_publication p WHERE p.puballtables OR EXISTS (SELECT 1 FROM pg_publication_rel x JOIN rel ON rel.oid = x.prrelid WHERE x.prpubid = p.oid)
      OR EXISTS (SELECT 1 FROM pg_publication_namespace x JOIN ns ON ns.oid = x.pnnspid WHERE x.pnpubid = p.oid)
)
SELECT json_agg(json_build_object('section', section, 'object', object, 'role', role, 'expected', coalesce(expected, '(info)'), 'actual', actual,
                                  'result', CASE WHEN ok THEN 'ok' WHEN expected IS NULL THEN 'info' ELSE 'RED' END) ORDER BY pos, section COLLATE "C", object COLLATE "C", role COLLATE "C") AS report,
       count(*) FILTER (WHERE ok IS NOT TRUE AND expected IS NOT NULL) AS red, count(*) FILTER (WHERE ok IS NOT TRUE AND expected IS NOT NULL) > 0 AS is_red, count(*) AS lines
  FROM fact \gset
SELECT * FROM json_to_recordset(:'report') AS t(result text, section text, object text, role text, expected text, actual text);
ROLLBACK;
\if :is_red
  \warn RED: :red of :lines lines differ from the expected rights
  DO $$ BEGIN RAISE EXCEPTION 'the rights on this database are not the expected ones'; END $$;
\endif
\echo GREEN: all :lines lines are as expected (lines marked info are for reading)
