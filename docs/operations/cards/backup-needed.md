# Card: backup needed

Encrypted copies of the database are made every 6 hours (`.github/workflows/db-backup.yml`) and lie in a private store for 7 days. `<s>` is the schema,
`YULA_DATABASE_SCHEMA` in `wrangler.production.jsonc` (`yulalab_private`).

## You see

**Part A:** "Age of the newest backup copy" is red, or an alarm says that no good copy was made, or a run of the backup is red. The alarm comes when
the newest one is older than 20 hours.
**Part B:** the database is gone, empty or destroyed.

## First look

The read-only access to the store lies offline beside the age key. Type its four values, nothing is shown:

```
read -rs YULA_BACKUP_TARGET_URL; read -rs YULA_BACKUP_TARGET_KEY_ID; read -rs YULA_BACKUP_TARGET_SECRET; read -rs YULA_BACKUP_TARGET_REGION
export YULA_BACKUP_TARGET_URL YULA_BACKUP_TARGET_KEY_ID YULA_BACKUP_TARGET_SECRET YULA_BACKUP_TARGET_REGION
node scripts/backup/private-target.mjs newest
```

It prints the name and age of the newest good copy; exit 0 = young enough. That does not end the
incident: if the last run is red, no more copies come, go on with Part A. **When copying stops, the store still deletes after 7 days, also the last good copy.** So act the same day.

## Do

### Part A: the database is well, copies are missing

1. GitHub Actions, "Encrypted database backup (disabled until the founder steps)": read the last red run. The first line of the fault names its kind. `<r>` are the names of
   the owner of the tables and of the login of the backup (the user in `YULA_BACKUP_DATABASE_URL`), the founder has both; `A` as in Part B, step 3.

   | Line | Step |
   |---|---|
   | `Actions secret(s) not set` | the founder enters the ones it names in the environment `backup-prod` |
   | `pg-backup: ... permission-denied` | a table without a right for the backup login, almost always a new one. Which: query 1 below. As the admin: `psql "$A" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=backup_role=<r> --file db/operations/access-backup.sql`. It may be run again at any time; it only gives the right to read. Then query 1 prints nothing |
   | `login-refused`, `login-does-not-bypass-row-rules` | the password, or the login itself: card [Database away](database-away.md), Do, B, for this login |
   | `no-connection`, `certificate-or-tls` | card [Database away](database-away.md), Do, A |
   | `schema-not-found`, `the tables hold not one row`, `no table in the chosen place` | the data may be gone: Part B, but look first (`Stop when` of card [Database away](database-away.md)) |
   | `client-version-differs-from-server` | the provider has a newer major version: the version of the tools in `.github/workflows/db-backup.yml` follows by pull request |
   | starts with `private-target:` | the store: full, refused, or open to everybody. Open to everybody: stop, tell the founder at once |
   | no run at all | GitHub stopped the schedule after 60 days without a change: Actions > the workflow > Enable |

   ```sql
   -- query 1
   SELECT c.oid::regclass FROM pg_class c WHERE c.relnamespace = '<s>'::regnamespace AND c.relkind IN ('r', 'p') AND NOT has_table_privilege('<r>', c.oid, 'SELECT');
   ```

2. Run workflow. Good: green, with a line `stored and read back:`.
3. If it cannot be repaired today, fetch the newest copy so that it is not lost: Part B, step 2.

### Part B: the database is lost

Write down when it was lost (the last good answer in the log of the alarm or of the provider) and when you began. In this order:

1. **Stop everything that writes.** Panel, `yulalab-web`: `LEADS_ENABLED`=`0`, `STUDIO_ENABLED`=`false`. `yulalab-mail-trigger`: `LEADS_ENABLED`=`0`. GitHub Actions: disable
   "Encrypted database backup (disabled until the founder steps)" and "Mail drain (backup, inert until keys)". `yulalab-purge`: `YULA_PURGE_ENABLED`=`0`. Otherwise a copy of the empty database is made, or mails leave twice.
2. **Fetch the copy**, into a directory outside every repository. The hash is in the log of the run that made it:
   `node scripts/backup/private-target.mjs get newest <directory> --sha256 <hash>`. Without the log leave `--sha256` out and write that down. Fetch the one
   before it too, by its name.
3. **A new, empty database** at the provider, same or later major version. `A` is the address of its admin without a password:
   `host=<h> port=<p> dbname=<d> user=<admin> sslmode=verify-full sslrootcert=system`. **Ask it first:** `psql "$A" --no-psqlrc -c 'SELECT rolbypassrls OR rolsuper, rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = current_user'`
   must say `t` twice. If not, the login of the backup cannot be made: the provider has to give the admin `BYPASSRLS` (and `CREATEROLE`), or another provider is needed.

   The names of the roles must be exactly the old ones. The copy knows them:

   ```
   age -d -i <key> <copy> | pg_restore --schema-only -f - | grep -E 'leads OWNER|purge_due_schedule OWNER|yulalab_[a-z]+_access|yulalab_desk_read|visit_totals.* TO |data_request_completion_key TO |^GRANT USAGE ON SCHEMA'
   ```

   | Line | The name at its end or after `TO` is |
   |---|---|
   | `leads OWNER TO` | `owner_role` |
   | `purge_due_schedule OWNER TO` | `view_owner_role` |
   | policy `yulalab_intake_access`, `yulalab_mail_access`, `yulalab_purge_access` | `intake_role`, `mail_role`, `purge_role` |
   | policy `yulalab_tally_insert` | `tally_role` |
   | policy `yulalab_desk_read` (two lines) | `desk_role`; no such line: there was none |
   | `GRANT ALL ON FUNCTION ... visit_totals` | `count_role` |
   | `GRANT SELECT ON TABLE ... data_request_completion_key` | `backup_role` |
   | `GRANT USAGE ON SCHEMA` with a name that is in no line above | `plan_role`; no such name: there was none |

   In one bash session for steps 3 to 7 (`$V` and `$A` are needed in all of them):

   ```
   V="--set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=tally_role=<r> --set=desk_role=<r>"
   psql "$A" --no-psqlrc $V --file db/operations/prepare-empty-target.sql
   psql "$A" --no-psqlrc $V --set=backup_role=<r> --set=plan_role=<r> --file scripts/backup/lost-database-before.sql
   ```

   Leave `plan_role` or `desk_role` out if there was none, here and below. One of the files stops with an error: order a new, empty database and begin step 3 again.
4. **Restore**, in bash. Nothing readable touches the disk:

   ```
   ulimit -c 0; set -o pipefail; read -rs PGPASSWORD; export PGPASSWORD
   age -d -i <key> <copy> | pg_restore --exit-on-error --dbname="$A"; echo "exit $?"
   ```
5. **Always, also after an error:** `psql "$A" --no-psqlrc $V --file scripts/backup/lost-database-after.sql`. Was step 4 not `exit 0`: throw this
   database and its roles away and begin again at step 3.
6. **The desk login**, if there was one: `psql "$A" --no-psqlrc $V --file db/operations/access-desk.sql`. The copy brings its row rules, not its login.
   **Rights:** `psql "$A" --no-psqlrc $V --set=backup_role=<r> --set=plan_role=<r> --set=admin_role=<admin> -A --file db/operations/read-effective-rights.sql | grep -E '^(RED|GREEN)'` must say `GREEN`.
   Is there a `RED` line for `data_requests` and `intake` in which only the right to `UPDATE` is missing: the second step of `0023` had run on the lost database. Run it again with `--set=second_step_0023=done`.
   One kind of `RED` line can stay: the provider's own superuser, which was there before you began (`SELECT oid FROM pg_roles WHERE rolname = '<name>'` says 10, or the provider names it). Show it to the founder; only with the founder's yes run it again with
   `--set=known='<text of the column "actual", word for word>'`. Every other `RED` line stops the recovery.
   Then `\password <r>` for every login that is used again: intake, mail, purge, count, backup, and the plan login or, without one, the owner.
   A new password is made with `openssl rand -hex 32`; the founder keeps it. The new address is the old one with the new host, port and password.
   Then `unset PGPASSWORD`: it is the admin's. The addresses in steps 7 and 8 are written without a password, like `A` with another `user=`; `psql` asks for it.
7. **Rows:** prints nothing when every table has as many rows as the copy:

   ```
   diff <(bash scripts/backup/copy-counts.sh <copy> <key>) <(psql "<address of the backup login>" --no-psqlrc -q -A -t --set=schema=<s> --file scripts/backup/table-counts.sql | LC_ALL=C sort)
   ```
8. **What happened after the copy** is missing. Before anything opens:
   - people whose data was deleted since then are back: delete them again, from the list of closed requests in the mailbox;
   - mails that left since then stand as unsent and would leave twice. With the login of the mail run:
     `SELECT id, event_type, created_at FROM <s>.event_outbox WHERE delivered_at IS NULL;` `lead_internal_route` and `data_request_staff_notice` went to us: look for each in our mailbox at that
     time (mind the time zone of both), and mark those that are there. A `data_request_verification` went to a visitor, so nobody can look: leave it, at worst it arrives twice. Mark:
     `UPDATE <s>.event_outbox SET delivered_at = now() WHERE id = ANY ('{<ids>}'::uuid[]);`
   - the key that closes data requests is the one of the copy, perhaps an older one or one that ended. Store it again, with the value and the end date that stand at the site: `db/operations/set-completion-key.sql` (the commands are in its first lines);
   - migrations newer than the copy: as the plan login (without one: the login of the owner) `PGOPTIONS='-c search_path=<s>' psql "<plan address>" --no-psqlrc --file db/operations/read-live-state.sql`. A line with
     `uygulanmamış` is missing. `0004_studio_qualified_event.sql` is always `belirsiz`.
9. **Open again:** the founder enters the new addresses (site: `YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL`, and `YULA_TALLY_DATABASE_URL` if it stood there; `yulalab-purge`: `YULA_PURGE_DATABASE_URL`; GitHub: `YULA_BACKUP_DATABASE_URL` in `backup-prod`, and `YULA_COUNT_DATABASE_URL` and `YULA_PURGE_DATABASE_URL` only where they stood before). Then the forms, one form as a test (429 = the limit
   of forms per day counts the restored rows too: take the data request form),
   the workflow of the backup and with it the first new copy, then the mail timer and the workflow of the mail. The deletion last, and only if it was open before.
10. Delete the fetched copies.

## Stop when

- the hash is another one than in the log: somebody else may have written this copy. Take the one before it.
- the store answers somebody without an access.
- the admin of the new database may not make the login of the backup (step 3).
- step 6 is not `GREEN` or step 7 prints a line: the site does not get this database.
- the key does not open the copy. Do not make a new key; tell the founder.

## Done when

- `newest` ends with exit 0, for a copy made after the repair.
- Part B: step 6 `GREEN`, step 7 empty, a test form is stored, and the hours between the copy and the loss are written down for the founder.

## Only the founder

The age key and the store, the new database, the new addresses, and what is told to people whose request fell into the lost hours.
