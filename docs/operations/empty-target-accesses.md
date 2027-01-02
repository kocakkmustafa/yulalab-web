# A new, empty database: order, rights table, narrow accesses (YL-052a, YL-054a)

For a **new database that holds nothing**. Never run sections 1 or 4 on one that has data. `tests/db-effective-rights.test.ts` does all of it on a
throwaway database, with an admin that is not a superuser.

## 1. Order

**One short command per step**, the same in every shell: `node scripts/db/new-database.mjs <file> <step>`. `<file>` lies outside the repository and holds
the names once (host, port, database, admin, certificate, schema, roles; the head of the script shows it), never a password: `psql` asks for that. It refuses wrong input before
anything runs, compares the answers of steps 2 and 3 with the records of this repository, and ends with `STEP GOOD` or `STEP FAILED`. `--show` prints the
command and runs nothing. `tests/new-database.test.ts` goes this way on a throwaway database.

| Step of the table below | `<step>`, in this order |
| --- | --- |
| 1 and 2 | `roles` · `tables` |
| 3 and 4 | `plan-access` · `desk-access` · `password-plan` · `state` · `rights` |
| 5 | `password-form` · `password-mail` · `password-count` · `password-tally` · `password-desk` (then the reader's Mac: [`desk-read.md`](desk-read.md)) |
| 6 | `completion-key` (after an error: `take-owner-back`) |
| before Hyperdrive | `role-paths`, then `rights-with-paths` (way back: `role-paths-back`) |
| 7 | `first-row` |
| section 3 | `backup-access` · `password-backup` · `rights-with-backup` (after `role-paths`: `rights-with-paths-and-backup`) |
| the second step of `0023`, days after the move | `second-step-0023-new-code-is-live-and-read-back` (its conditions: head of `second-step-0023-request-rights.sql`; after an error: `take-owner-back`), then `rights-after-0023` (after `role-paths`: `rights-after-0023-with-paths`); both expect the backup access |
| only with the founder's word for deletion | `password-purge` |

`localhost` is taken only with `"this_computer": true` (a rehearsal, a restore): a tunnel to a far database says localhost too and would go unchecked.
`certificate` is `system` when a public authority signed the database's certificate, else the full path of the provider's own file. When the direct address cannot
be reached (IPv6 only), `host`, `port` and `login_suffix` name the provider's session pooler; the transaction pooler (6543) is refused.

`role-paths` writes the schema path into the form, mail, deletion and tally logins (`db/operations/set-role-paths.sql`): Hyperdrive's documents do not say that the
path we send otherwise reaches the database. The admin runs it, the owner may not change a role. From then on the rights table is red without `--set=role_paths=done`.

The same by hand:

`A` = the address of the database admin (owner of the database; a superuser or a role with CREATEROLE), direct connection, no pooler,
without the password (`psql` asks for it): `host=<h> port=<p> dbname=<d> user=<admin> sslmode=verify-full sslrootcert=system`.
Run from the repository root after `pnpm install`. All names are plain lowercase and all different. In bash:

```
V="--set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=tally_role=<r> --set=desk_role=<r>"
```

(In zsh write `${=V}` instead of `$V` below.)

| # | Command | Good |
| --- | --- | --- |
| 1 | `psql "$A" --no-psqlrc $V --file db/operations/prepare-empty-target.sql` | exit 0: eight roles without a password, the empty schema |
| 2 | `psql "$A" --no-psqlrc $V --file db/operations/apply-empty-target.sql` | word for word the lines of `docs/operations/empty-target-state.txt` (before the first and after each migration), then `done` |
| 3 | the plan and the desk access (section 3), then as that role `PGOPTIONS='-c search_path=<s>' psql "<plan address>" --no-psqlrc --file db/operations/read-live-state.sql` | every file `uygulanmış`; `0004_studio_qualified_event.sql` `belirsiz` (it leaves no trace of its own) |
| 4 | `psql "<plan address>" --no-psqlrc $V --set=plan_role=<r> --set=admin_role=<admin> --file db/operations/read-effective-rights.sql` | `GREEN`, exit 0 |
| 5 | only now a password for the logins the site uses: `\password <intake>`, `\password <mail>` and `\password <tally>` (counting visits and speeds; it has at most 8 connections) in a `psql "$A"` session. The purge login gets one only with the decision to delete, the owner none | nothing is printed |
| 6 | the key for closing data requests ([`data-request-completion.md`](data-request-completion.md)). The owner has no password, so the admin takes that role for this one step, in the shell that holds `DATA_REQUEST_COMPLETION_SECRET`: `psql "$A" --no-psqlrc --set=schema=<s> --set=expires_at=<UTC instant> -c 'GRANT <owner> TO CURRENT_USER WITH INHERIT FALSE, SET TRUE' -c 'SET ROLE <owner>' -f db/operations/set-completion-key.sql -c 'RESET ROLE' -c 'REVOKE <owner> FROM CURRENT_USER'` | `stored: the completion key ends ...`, last line `REVOKE ROLE`; step 4 again says `GREEN`. **After any error** psql stops before the last two commands: run `REVOKE <owner> FROM CURRENT_USER` by hand, then step 4 |
| 7 | the first encrypted copy needs one row, an empty database is refused ([`backup-restore.md`](backup-restore.md)). A counter without a person is enough, as the mail login: `INSERT INTO <s>.mail_quota_hours (hour) VALUES (date_trunc('hour', now(), 'UTC'))` | `INSERT 0 1` |

If step 2 stops: the file that failed left nothing, the ones before it stay. Read the error, then section 4. If it stopped before the first
table, step 2 can simply be run again. `scripts/db/migrate.mjs` gives the same schema, plus its own ledger table; that table is absent here,
so its `plan` calls every file `pending`: after this way `read-live-state.sql` is the answer.

### One file alone: a later migration, or the way back of one

The owner has no password, so "log in as the migration role" is not possible on this database. The admin runs one file as the owner:

```
psql "$A" --no-psqlrc $V --set=file=../migrations/<name>.sql --file db/operations/apply-one-file.sql
```

Good: a line of state before and one after, then `done`; then lines 3 and 4 of the table above. Everything is one transaction: after an error or a
lost connection nothing has changed, and the same line can run again. A busy table stops it after 5 seconds.
Before it: a fresh encrypted copy, and `read-live-state.sql` says that exactly this file is missing. After a file that adds a table: `access-backup.sql` and
`access-plan.sql` again. The way back of a file stands in its header: write those lines into a file (a migration that has to run again as
`\ir '<full path>'`) and give its full path as `file`. `0005` has no way back in its header, because the words it changes in old rows are gone.
Of `0001` to `0004` never one alone: `0004_access_boundary.sql` would leave out the row `read-live-state.sql` looks for.

`tests/move-rehearsal.test.ts` goes this way from an empty database to the newest file: each step with its line, its row in the plan and, for `0005` to `0015`,
its way back; a whole run and a single file that break in the middle; then the accesses, one mail, the count and the deletion, with nothing and with made-up rows.

**After a new migration** in `migration-order.json`: decide its rights in `tests/helpers/db-role-matrix.ts` and add its trace to
`db/operations/read-live-state.sql`; then `node scripts/db/empty-target.mjs write` and `pnpm exec vitest run tests/db-effective-rights.test.ts -u`,
the same once more without `-u` (the first run writes the records at its end and may still be red), and read the diff of `db/operations/expected-definitions.json` and `empty-target-state.txt`. A row rule
that became wider shows there. The rights themselves are decided by hand in `tests/helpers/db-role-matrix.ts`.

## 2. The rights table

`read-effective-rights.sql` reads only. One line per fact: role, connection limit, settings, search path, membership, each role on each
table and column, row rules, triggers, functions, what the views read, schema, default rights, other roles with power, everything beside the schema
that could carry rows past it. Next to it the expected value from the repository. One `RED` line: exit 3. Run it after every
change of a role or a migration (after the second step of `0023` also with `--set=second_step_0023=done`), with the name of each access that exists (`backup_role`, `plan_role`, `desk_role`); one that is not named is red on purpose.

`info` lines are for reading, not for passing over. A database at a provider usually has roles or extensions of the provider: they are red at first. Find out what each one
can do; only then put the text of its `actual` column, word for word, into `--set=known='<a>;<b>'`. It then stays visible as `info`, and is red again
as soon as it can do more. The admin's own line leaves out the site's roles (section 5 of the table judges those), so one more access later does not change it.

The bodies of the views are recorded per major version of PostgreSQL (17 and 18), as printed in UTC. On a version without a record they are `info`: run the same table on a
throwaway database of that version, fresh from section 1, and give its values with `--set=view_bodies='{"<major> <view>": "<actual>", ...}'`; a difference is then red.

## 3. The narrow accesses

| | Backup | Plan | Count | Desk ([`desk-read.md`](desk-read.md)) |
| --- | --- | --- | --- | --- |
| May | read every row of the site's tables (for `pg_dump`) | see which files are applied and which rights apply | read four views: ten names with ten numbers, the ages of those rows in steps of days, the page speeds, and the days on which the count was full; call `visit_totals()`: visits per day, event and product (no table) | read open messages and confirmed, open data requests: named columns, row rules |
| May not | change a table | read a row of a person, change a table | read a table, change a table | read anything else, change a table |
| Connections | 2 | 2 | 2, 10 s per statement | 2, 30 s per statement |
| If it leaks | every name, address and message is readable | table and role names | the totals of the four views and of the visits | names, addresses and texts of what is open now |
| Made by | `access-backup.sql` with `--set=backup_role=<r>` | `access-plan.sql` with `--set=plan_role=<r>` | `prepare-empty-target.sql` | `prepare-empty-target.sql` (closed), then `access-desk.sql` with `--set=desk_role=<r>` |

The three files: `psql "$A" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=... --file db/operations/access-....sql`. Run them again after a
migration that adds a table. No file holds a password: `\password <role>` asks twice, shows nothing and sends only a digest (first
`SHOW password_encryption;` must say `scram-sha-256`).

**Test**, as the new login. The refusals must say `permission denied`; `WHERE false` makes sure that nothing is lost if one is not refused.

```sql
SET default_transaction_read_only = off;      -- take the second lock away: the missing right alone has to refuse
DELETE FROM <s>.leads WHERE false;            -- refused for all four
CREATE TABLE <s>.probe (x int);               -- refused for all four
SELECT count(*) FROM <s>.leads;               -- backup: every row. desk: only the open ones. plan and count: refused
SELECT count(*) FROM <s>.yulalab_migration_ledger;  -- backup and plan: 1. count and desk: refused
SELECT * FROM <s>.purge_pending_counts;       -- count: ten rows. the others: refused
SELECT * FROM <s>.visit_totals(30);             -- count: totals or no row. the others: refused
SELECT 1 FROM <s>.attributions;                -- backup: allowed. the others: refused
```

Then the rights table with all names. Something works that should be refused: take the access back.

**Take back**, at once: no login, no password, open connections closed.

```
psql "$A" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=role=<r> --file db/operations/take-back-access.sql
```

`--set=remove=yes` also deletes the role: for backup and plan only. The count role is only locked, the view belongs to it; so is the desk role, copies of the database name it.
If the deletion stops with `owner of large object`: every PostgreSQL login may make those; a superuser removes them with `lo_unlink`, then run it again. A locked access is red in the rights table and stays
locked when its file is run again; `ALTER ROLE <r> LOGIN` and a new `\password` open it.

## 4. Start again

Only while the database is new and holds nothing of anybody. Works after a finished and after an interrupted run. **It deletes the schema with everything in
it.** First count, as the backup role (make that access now if there is none), every table of this list that exists; after an early stop leave out those that
do not. If one number is not 0, or a table exists and cannot be counted: stop.

```sql
SELECT (SELECT count(*) FROM <s>.attributions) AS attributions, (SELECT count(*) FROM <s>.leads) AS leads, (SELECT count(*) FROM <s>.lead_consents) AS consents,
       (SELECT count(*) FROM <s>.event_outbox) AS outbox, (SELECT count(*) FROM <s>.data_requests) AS requests;
```

As the admin, in one transaction:

```sql
BEGIN;
GRANT <owner> TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE <owner>;
DROP SCHEMA <s> CASCADE;
RESET ROLE;
DROP ROLE <owner>, <view owner>, <intake>, <mail>, <purge>, <count>, <tally>;
DROP ROLE IF EXISTS <backup>, <plan>, <desk>;
COMMIT;
```
