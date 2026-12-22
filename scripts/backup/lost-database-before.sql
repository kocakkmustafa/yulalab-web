-- YL-055: the database is LOST and a copy becomes the new one. Step 2 of "When the database is lost" in
-- docs/operations/backup-restore.md: after prepare-empty-target.sql (roles, empty schema), before pg_restore.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> \
--     --set=backup_role=<r> [--set=plan_role=<r>] --file scripts/backup/lost-database-before.sql
--
-- The names must be those of the lost database: the copy names them. The copy brings the schema itself, so the empty one goes
-- (without CASCADE: a schema that holds anything stops this file). The admin gets the use of both owners, and the view owner a
-- right to create, only until lost-database-after.sql takes them back. No password here.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL createrole_self_grant = '';
GRANT :"owner_role", :"view_owner_role" TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT :"owner_role" TO :"view_owner_role" WITH INHERIT TRUE, SET FALSE;
DROP SCHEMA :"schema";
-- The same accesses as in db/operations/access-backup.sql and access-plan.sql; their rights come with the copy.
CREATE ROLE :"backup_role" LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE :"backup_role" SET default_transaction_read_only = 'on';
\if :{?plan_role}
CREATE ROLE :"plan_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE :"plan_role" SET default_transaction_read_only = 'on';
ALTER ROLE :"plan_role" SET statement_timeout = '30s';
\endif
COMMIT;
