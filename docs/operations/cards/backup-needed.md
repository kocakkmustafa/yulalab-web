# Card: backup needed

Encrypted copies of the database are made every 6 hours (`.github/workflows/db-backup.yml`) and lie in a private store for 7 days. `<s>` is the schema,
`YULA_DATABASE_SCHEMA` in `wrangler.production.jsonc` (`yulalab_private`).

## You see

**Part A:** "Age of the newest backup copy" is red, or an alarm says that no good copy was made: the newest one is older than 20 hours.
**Part B:** the database is gone, empty or destroyed.

## First look

The read-only access to the store lies offline beside the age key. Type its four values, nothing is shown:

```
read -rs YULA_BACKUP_TARGET_URL; read -rs YULA_BACKUP_TARGET_KEY_ID; read -rs YULA_BACKUP_TARGET_SECRET; read -rs YULA_BACKUP_TARGET_REGION
export YULA_BACKUP_TARGET_URL YULA_BACKUP_TARGET_KEY_ID YULA_BACKUP_TARGET_SECRET YULA_BACKUP_TARGET_REGION
node scripts/backup/private-target.mjs newest
```

It prints the name and age of the newest good copy; exit 0 = young enough. **When copying stops, the store still deletes after 7 days, also the last good copy.** So act the same day.

## Do

### Part A: the database is well, copies are missing

1. GitHub Actions, "Encrypted database backup (disabled until the founder steps)": read the last red run. One line names the kind of fault.

   | Line | Step |
   |---|---|
   | `Actions secret(s) not set` | the founder enters the ones it names in the environment `backup-prod` |
   | starts with `pg-backup:` | the login or the address of the database. `permission denied`: a new table without a right for the backup login; run `db/operations/access-backup.sql` again |
   | starts with `private-target:` | the store: full, refused, or open to everybody. Open to everybody: stop, tell the founder at once |
   | no run at all | GitHub stopped the schedule after 60 days without a change: Actions > the workflow > Enable |

2. Run workflow. Good: green, and it ends with `stored and read back:`.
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
   age -d -i <key> <copy> | pg_restore --schema-only -f - | grep -E 'leads OWNER|purge_due_schedule OWNER|yulalab_[a-z]+_access|visit_totals.* TO |data_request_completion_key TO |^GRANT USAGE ON SCHEMA'
   ```

   | Line | The name at its end or after `TO` is |
   |---|---|
   | `leads OWNER TO` | `owner_role` |
   | `purge_due_schedule OWNER TO` | `view_owner_role` |
   | policy `yulalab_intake_access`, `yulalab_mail_access`, `yulalab_purge_access` | `intake_role`, `mail_role`, `purge_role` |
   | `visit_totals` | `count_role` |
   | `data_request_completion_key TO` | `backup_role` |
   | `GRANT USAGE ON SCHEMA` with a name that is in no line above | `plan_role`; no such name: there was none |

   In bash:

   ```
   V="--set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r>"
   psql "$A" --no-psqlrc $V --file db/operations/prepare-empty-target.sql
   psql "$A" --no-psqlrc $V --set=backup_role=<r> --set=plan_role=<r> --file scripts/backup/lost-database-before.sql
   ```

   Leave `plan_role` out if there was none, here and below. One of the files stops with an error: order a new, empty database and begin step 3 again.
4. **Restore**, in bash. Nothing readable touches the disk:

   ```
   ulimit -c 0; set -o pipefail; read -rs PGPASSWORD; export PGPASSWORD
   age -d -i <key> <copy> | pg_restore --exit-on-error --dbname="$A"; echo "exit $?"
   ```
5. **Always, also after an error:** `psql "$A" --no-psqlrc $V --file scripts/backup/lost-database-after.sql`. Was step 4 not `exit 0`: throw this
   database and its roles away and begin again at step 3.
6. **Rights:** `psql "$A" --no-psqlrc $V --set=backup_role=<r> --set=plan_role=<r> --set=admin_role=<admin> --file db/operations/read-effective-rights.sql` must say `GREEN`.
   One kind of `RED` line can stay: the provider's own superuser, which was there before you began. Show it to the founder; only with the founder's yes run it again with
   `--set=known='<text of the column "actual", word for word>'`. Every other `RED` line stops the recovery.
   Then `\password <r>` for every login that is used again: intake, mail, purge, count, backup, and the plan login or, without one, the owner.
7. **Rows:** prints nothing when every table has as many rows as the copy:

   ```
   diff <(bash scripts/backup/copy-counts.sh <copy> <key>) <(psql "<address of the backup login>" --no-psqlrc -q -A -t --set=schema=<s> --file scripts/backup/table-counts.sql | LC_ALL=C sort)
   ```
8. **What happened after the copy** is missing. Before anything opens:
   - people whose data was deleted since then are back: delete them again, from the list of closed requests in the mailbox;
   - mails that left since then stand as unsent and would leave twice. With the login of the mail run:
     `SELECT id, event_type, created_at FROM <s>.event_outbox WHERE delivered_at IS NULL;` `lead_internal_route` and `data_request_staff_notice` went to us: look for each in our mailbox at that
     time, and mark those that are there. A `data_request_verification` went to a visitor, so nobody can look: leave it, at worst it arrives twice. Mark:
     `UPDATE <s>.event_outbox SET delivered_at = now() WHERE id = ANY ('{<ids>}'::uuid[]);`
   - migrations newer than the copy: as the plan login (without one: the login of the owner) `PGOPTIONS='-c search_path=<s>' psql "<plan address>" --no-psqlrc --file db/operations/read-live-state.sql`. A line with
     `uygulanmamış` is missing. `0004_studio_qualified_event.sql` is always `belirsiz`.
9. **Open again:** the founder enters the new addresses (site: `YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL`; `yulalab-purge`: `YULA_PURGE_DATABASE_URL`; GitHub: `YULA_COUNT_DATABASE_URL`, `YULA_PURGE_DATABASE_URL`, `backup-prod`: `YULA_BACKUP_DATABASE_URL`). Then the forms, one form as a test,
   the first new copy, then the mail timer and the two workflows. The deletion last, and only if it was open before.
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
