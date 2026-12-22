-- YL-055: takes back what lost-database-before.sql lent, right after pg_restore, also when pg_restore failed.
--
--   psql "<admin address>" --no-psqlrc --set=owner_role=<r> --set=view_owner_role=<r> --file scripts/backup/lost-database-after.sql
\set ON_ERROR_STOP on
BEGIN;
REVOKE :"owner_role" FROM :"view_owner_role";
REVOKE :"owner_role", :"view_owner_role" FROM CURRENT_USER;
COMMIT;
