-- YL-054a, step 1 of 3: the BACKUP access. Reads every row of the site's tables, for pg_dump, and can change nothing.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=backup_role=<r> --file db/operations/access-backup.sql
--
-- THIS LOGIN IS THE MOST SENSITIVE ONE: it reads names, addresses and messages. BYPASSRLS is needed because pg_dump refuses
-- tables with forced row rules (docs/operations/backup-restore.md, finding 1); the admin needs BYPASSRLS himself to give it.
-- "Cannot change" is the missing grant; default_transaction_read_only is only a second lock, the role could switch it off.
-- Run it again after every migration that adds a table: until then pg_dump stops with "permission denied", never a silent gap.
-- No password here. Set it with `\password <backup_role>` afterwards. Take back: take-back-access.sql.
\set ON_ERROR_STOP on
SELECT to_regrole(quote_ident(:'backup_role')) IS NOT NULL AS exists \gset
BEGIN;
SET LOCAL createrole_self_grant = ''; -- some providers let an admin keep the use of every role it creates
\if :exists
-- A mistyped name must not widen another role: only this very access, open, may be there already.
SELECT rolcanlogin AND rolbypassrls AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit) AND rolconnlimit BETWEEN 1 AND 2 AND has_schema_privilege(r.oid, :'schema', 'USAGE')
       AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
       AND EXISTS (SELECT 1 FROM pg_db_role_setting s WHERE s.setrole = r.oid AND 'default_transaction_read_only=on' = ANY (s.setconfig)) AS same
  FROM pg_roles r WHERE rolname = :'backup_role' \gset
\if :same
\else
  \warn the role exists and is not an open backup access: check the name; after a take-back open it again (ALTER ROLE ... LOGIN) or remove it first
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
\else
CREATE ROLE :"backup_role" LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE :"backup_role" SET default_transaction_read_only = 'on';
\endif
GRANT :"owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE :"owner_role";
GRANT USAGE ON SCHEMA :"schema" TO :"backup_role";
-- Tables only, by name: ALL TABLES would add the two views, which a dump does not read.
SELECT format('GRANT SELECT ON TABLE %I.%I TO %I', :'schema', relname, :'backup_role') FROM pg_catalog.pg_class
 WHERE relnamespace = :'schema'::regnamespace AND relkind = 'r' ORDER BY relname \gexec
RESET ROLE;
REVOKE :"owner_role" FROM CURRENT_USER;
COMMIT;
