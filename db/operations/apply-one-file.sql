-- YL-110: ONE file as the owner of the tables, by the admin's login: a single migration (0027 and later, or one that is missing),
-- or the written way back of one. The owner role of prepare-empty-target.sql has no password, so nobody can log in as it.
--
--   psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> --set=intake_role=<r> \
--     --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=tally_role=<r> --set=file=../migrations/<name>.sql \
--     --file db/operations/apply-one-file.sql
--
-- `file` is read from db/operations, or is a full path. Which file is missing says read-live-state.sql; the order, and what must
-- never run again, says migration-order.json. This file decides neither.
-- Good: a line of state before and one after, then `done`. Then read-live-state.sql and read-effective-rights.sql.
-- ALL OR NOTHING: file and memberships are one transaction. After an error, or a lost connection, nothing has changed and the
-- same line can run again. (A file with a COMMIT of its own ends that transaction itself; what follows only takes back the
-- memberships. If the connection is lost exactly there: the rights table is red and names them.)
-- Tried from an empty database to the newest file, step by step, with a file that breaks: tests/move-rehearsal.test.ts.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
SET client_min_messages = error; -- a file with its own BEGIN and COMMIT warns about the pair here
SET lock_timeout = '5s'; -- a busy table: stop, instead of holding up the site behind this step
BEGIN;
GRANT :"owner_role", :"view_owner_role" TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
GRANT :"view_owner_role" TO :"owner_role" WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
SET ROLE :"owner_role";
SELECT set_config('search_path', quote_ident(:'schema'), false), set_config('yulalab.target_schema', :'schema', false),
       set_config('yulalab.intake_role', :'intake_role', false), set_config('yulalab.mail_role', :'mail_role', false),
       set_config('yulalab.purge_role', :'purge_role', false), set_config('yulalab.count_role', :'count_role', false),
       set_config('yulalab.tally_role', :'tally_role', false),
       set_config('yulalab.view_owner_role', :'view_owner_role', false) \g /dev/null
\set step before
\ir empty-target-state.sql
\o /dev/null
\ir :file
\o
\set step after
\ir empty-target-state.sql
RESET ROLE;
REVOKE :"view_owner_role" FROM :"owner_role";
REVOKE :"owner_role", :"view_owner_role" FROM CURRENT_USER;
COMMIT;
\echo done: now read-live-state.sql and read-effective-rights.sql
