-- YL-054a: takes one narrow access back. Changes no row of data.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=role=<r> [--set=remove=yes] \
--     --file db/operations/take-back-access.sql
--
-- Always, and at once: the role can no longer log in, its password is gone, its open connections are closed. This is the whole
-- step for the COUNT role (the view of 0008 belongs with it) and for a leaked password; `ALTER ROLE <r> LOGIN` and a new
-- `\password <r>` open it again. The DESK role too is only locked: copies of the database name it, and a restore needs it.
-- With remove=yes the role itself goes too: for the BACKUP and PLAN roles only.
\set ON_ERROR_STOP on
-- A mistyped name must not lock out the admin or the role that owns the tables.
SELECT NOT (rolsuper OR rolcreaterole OR rolname IN (current_user, session_user, :'owner_role')) AS may_lock FROM pg_roles WHERE rolname = :'role'
UNION ALL SELECT false WHERE to_regrole(quote_ident(:'role')) IS NULL \gset
\if :may_lock
\else
  \warn this role does not exist, is an admin or owns the tables: nothing was changed
  DO $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
\endif
ALTER ROLE :"role" NOLOGIN PASSWORD NULL;
-- Closing another login's connections needs that login's rights; borrowed for this one statement.
GRANT :"role" TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;
SELECT count(*) FILTER (WHERE closed) AS closed_connections, count(*) FILTER (WHERE NOT closed) > 0 AS some_open
  FROM (SELECT pg_terminate_backend(pid, 5000) AS closed FROM pg_stat_activity WHERE usename = :'role') t \gset
\echo closed connections: :closed_connections
REVOKE :"role" FROM CURRENT_USER;
\if :some_open
  \warn the login is closed, but a connection of it did not end within 5 seconds: run this again
  DO $$ BEGIN RAISE EXCEPTION 'a connection is still open'; END $$;
\endif
\if :{?remove} \else \set remove no \endif
SELECT :'remove' = 'yes' AS remove_it \gset
\if :remove_it
BEGIN;
GRANT :"owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE :"owner_role";
SELECT DISTINCT format('REVOKE ALL ON %s FROM %I', c.oid::regclass, :'role') FROM pg_class c, aclexplode(c.relacl) a
  WHERE c.relnamespace = to_regnamespace(quote_ident(:'schema')) AND a.grantee = to_regrole(quote_ident(:'role')) AND c.relowner = to_regrole(quote_ident(:'owner_role')) \gexec
REVOKE ALL ON SCHEMA :"schema" FROM :"role";
RESET ROLE;
REVOKE :"owner_role" FROM CURRENT_USER;
DROP ROLE :"role"; -- refused, and nothing of this block done, while the role still holds or owns anything
COMMIT;
\endif
