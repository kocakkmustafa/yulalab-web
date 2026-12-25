-- YL-052a: roles and schema for a NEW, EMPTY database, before the first migration. Never for a database that has data.
-- Order, founder steps and tests: docs/operations/empty-target-accesses.md. One transaction: all of it or nothing.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> \
--     --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=tally_role=<r> \
--     [--set=desk_role=<r>] --file db/operations/prepare-empty-target.sql
--
-- desk_role: the login of the person who answers (access-desk.sql). Here it is only made, closed and without a right: a copy of a
-- database that has it names it in its row rules, so it must exist before such a copy is restored.
--
-- Admin = the owner of the database; a superuser, or a role with CREATEROLE (PostgreSQL 17 or later).
-- NO PASSWORD is written here: a role without one cannot log in with a password. The founder sets each with `\password <role>`
-- (psql asks, hides the input and sends only the scram digest). It never stands in a file or a command line;
-- a server with log_statement = 'ddl' or 'all' writes that digest into its log.
\set ON_ERROR_STOP on
\if :{?desk_role} \else \set desk_role '' \endif
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL createrole_self_grant = ''; -- some providers let an admin keep the use of every role it creates
SELECT set_config('yulalab.prepare_roles', concat_ws(',', :'owner_role', :'view_owner_role', :'intake_role', :'mail_role', :'purge_role', :'count_role', :'tally_role', nullif(:'desk_role', '')), true),
       set_config('yulalab.prepare_schema', :'schema', true) \g /dev/null
DO $$
DECLARE
    names text[] := string_to_array(current_setting('yulalab.prepare_roles'), ',') || current_setting('yulalab.prepare_schema');
    found text;
BEGIN
    IF current_setting('server_version_num')::int < 170000 THEN
        RAISE EXCEPTION 'PostgreSQL 17 or later is needed (the rights table reads the MAINTAIN right)';
    END IF;
    IF (SELECT count(DISTINCT n) FROM unnest(names) n WHERE n ~ '^[a-z_][a-z0-9_]{0,62}$' AND n !~ '^pg_' AND n NOT IN ('public', 'information_schema')) <> greatest(cardinality(names), 8) THEN
        RAISE EXCEPTION 'the schema and every role need different, plain lowercase names';
    END IF;
    SELECT string_agg(c.oid::regclass::text, ', ') INTO found FROM pg_class c
     WHERE c.relkind IN ('r', 'p', 'v', 'm') AND c.relname IN ('attributions', 'leads', 'lead_consents', 'event_outbox', 'data_requests', 'yulalab_migration_ledger');
    IF found IS NOT NULL THEN
        RAISE EXCEPTION 'this database is not empty, it holds: %', found;
    END IF;
END
$$;
-- The migration role owns the schema and every table in it; the site never uses its login.
CREATE ROLE :"owner_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
CREATE ROLE :"view_owner_role" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
-- intake: one connection per running copy of the site (src/server/db.ts); fit the number to the plan of the provider.
CREATE ROLE :"intake_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 20;
CREATE ROLE :"mail_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 5;
CREATE ROLE :"purge_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
-- count is the THIRD narrow access of YL-054a: SELECT on views of numbers (0008: rows due; 0022: page speed; 0026: ages of the rows due), and no table.
CREATE ROLE :"count_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE :"count_role" SET statement_timeout = '10s';
-- tally counts visits and page speeds (0027). Few connections, so that made-up visits never take one of a form, however many servers run.
CREATE ROLE :"tally_role" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 8;
SELECT :'desk_role' <> '' AS with_desk \gset
\if :with_desk
CREATE ROLE :"desk_role" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
\endif

SELECT format('REVOKE TEMPORARY, CREATE ON DATABASE %I FROM PUBLIC', current_database()) \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- An admin without superuser needs SET on the owner to give it the schema; taken back at once.
GRANT :"owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
CREATE SCHEMA :"schema" AUTHORIZATION :"owner_role";
REVOKE :"owner_role" FROM CURRENT_USER;
COMMIT;
