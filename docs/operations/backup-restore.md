# Encrypted backup, private target and restore drill (WEB-189, YL-055)

Scripts in `scripts/backup/`: `pg-backup.sh` (make a copy), `private-target.mjs` (send, read back, fetch, age), `restore-drill.sh` (restore into a throwaway database), `copy-counts.sh` and `table-counts.sql` (rows per table, in a copy and in a database), `lost-database-before.sql` and `lost-database-after.sql` (a copy becomes the new database), `proof.mjs` (all of it with real tools and made-up data). Tests: `tests/backup-scripts.test.ts`, `tests/backup-private-target.test.ts`, `tests/db-backup-workflow.test.ts`; the proof runs in `.github/workflows/backup-proof.yml`.

## Targets

- RPO 24 hours: a copy every 6 hours, a warning when the newest one is older than 20 hours. Copies stay 7 days (retention 7 days).
- RTO 4 hours (from the decision to restore until the restored database passes the row-count check).

These are targets. The drill below measures the restore step on a throw-away local database; the number it reports (`rto_seconds`) covers decrypt plus `pg_restore` only, not provisioning or DNS.

## Backup flow

```
pg_dump --format=custom  |  age -r <public key>  >  yula-backup-<UTC stamp>-<pid>.dump.age
```

- The dump goes through a pipe straight into `age`. No plaintext dump is written to disk, to a temporary file or to an artifact.
- Inputs (names only): `YULA_BACKUP_DATABASE_URL`, `YULA_BACKUP_AGE_RECIPIENT` (an `age1...` public key), optional `YULA_BACKUP_SCHEMA` (copy one schema; needed when the database holds anything the backup login may not read). Output directory is the single argument.
- Guards (exit 2): missing or malformed recipient, missing URL, output directory inside this repository, a private age key in any variable, a database that is not on this machine without `sslmode=verify-full`. The URL may name the list of certificates: `sslrootcert=system` (libpq 16 or later) or `sslrootcert=/absolute/path.pem`.
- A chosen place without a single table, or with tables that hold not one row, is a fault (exit 1): a wrong address or a new, empty database would otherwise give a perfect copy of nothing. What the migrations and the set-up write themselves (the two ledgers, `mail_drain_lease`, `data_request_completion_key`) does not count as a row. So on a new site the first copy is red until something was stored: send one form as a test first. The same can happen on a very quiet site after the deletion run took the last rows.
- File mode is 600. While it is written the file is called `*.partial`; it gets its name when it is complete. A failure removes it. After a `kill -9` an encrypted `*.partial` can stay; it is never sent. Memory images (core files) are switched off in the script; on Linux the job also takes away the program that would get them in spite of that (`kernel.core_pattern`). On another Linux machine do the same first. The script ends by printing the SHA-256 of the encrypted file.
- The error text of the database tools is not shown, only the kind of fault: the text can hold an address or data, and the job's log is public.
- Only the public key is ever needed to back up. The private identity stays with the key holder.

## Private target (`private-target.mjs`)

Any storage that speaks the S3 protocol. Inputs: `YULA_BACKUP_TARGET_URL` (`https://<host>/<bucket>[/<folder>]`), `YULA_BACKUP_TARGET_KEY_ID`, `YULA_BACKUP_TARGET_SECRET`, `YULA_BACKUP_TARGET_REGION` (default `auto`).

| Command | Does | Red when |
| --- | --- | --- |
| `put <file>` | asks the target without an access for its list and for the newest copy there (both must be refused), sends, fetches the whole copy back and compares size and SHA-256, asks for the copy without an access, leaves the note `<name>.ok` beside it | open target, full, away after three tries, cut, changed, access refused, name already there, larger than 5 GB (one request takes no more) |
| `newest [--max-age-hours 20] [--keep-days 7] [--max-total-mb 9000]` | name and age of the newest copy that has its note; says when one is there that has none. No size and no number of copies: the log is public | none, older, empty, dated ahead; with `--keep-days` also when a copy is still there a day after its time; with `--max-total-mb` when everything together is larger |
| `get <name or newest> <dir> [--sha256 <hex>]` | fetches one copy for a restore; `newest` is the newest one with its note | cut, changed, hash different; no file is left |

What it cannot do, so it has to be right at the provider:

- **A second public address.** Some providers can publish a bucket under another address (own domain, development address). The questions without an access go to the address in `YULA_BACKUP_TARGET_URL` only. On the very first run no copy is there to ask for: an open place that hides its list shows only after the first encrypted copy was sent. A place open to every customer of the provider is not noticed at all. Look in the provider's panel that no public address is switched on.
- **Deleting.** The tool never deletes. Give an access without the right to delete, or a lock on the bucket that refuses deleting and overwriting for 6 days, and a rule at the provider that removes copies after 7 days: a person's deleted data lives on in the copies until then, and 7 days is what the privacy facts say (`src/data/privacy-facts.ts`). The rule knows only the age: **when copying stops, it also takes the last good copy**, 7 days after that was made. So a red watch is acted on the same day; if copying cannot be repaired at once, fetch the newest copy (step 4.1 below) or switch the rule off. As soon as a new good copy is there, delete the fetched file and switch the rule on again: either one left as it is breaks the 7 days. Both rules apply only to the folder of the copies (prefix, for example `site/`), never to the whole bucket; where a provider can lock only a whole bucket, the copies get one of their own. A provider that keeps old versions of a file needs a rule that removes those too: this tool does not see them.
- **A copy that failed its check.** It stays there until the rule takes it, without the note `<name>.ok`, and does not count as the newest. The note is no proof against somebody who can write there.
- **Rights of the access.** The copying job needs list, read and write in this bucket; without list `put` stops with `listing: refused (answer 403)`. The watch and a person who restores need list and read only. AWS and Backblaze want their real region name, `auto` is refused there.
- **Who made the copy.** `age` with a public key hides the content and shows every change, but anybody who has the public key and may write to the target can put a different, valid copy there, and the note with the hash beside it. Before a restore take the hash from the log of the job that made the copy and give it with `--sha256`.

## Restore drill flow

```
age -d -i <identity file> <backup>  |  pg_restore --no-owner --no-privileges --exit-on-error  ->  local drill database
```

- A copy restored this way is for counting only, never for the site: without the owners and rights a valid link of a data request answers "not valid" and nothing reports an error. A database that takes over needs its owners and rights, and `read-effective-rights.sql` has to say `GREEN` before the site uses it.
- Target (`YULA_RESTORE_DRILL_URL`) is allow-listed and fails closed (exit 2): host exactly `localhost`, `127.0.0.1` or `[::1]`; no query string at all (so no `host`, `hostaddr`, `dbname`, percent-coded or any other parameter); database name `yula_restore_drill_[A-Za-z0-9_]+`. It is also refused when `PGHOST`, `PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE` or `PGDATABASE` is set in the environment, because libpq would connect elsewhere.
- Connection URLs (which may hold a password) are never passed as command-line arguments: the scripts parse them and give `pg_dump`/`psql`/`pg_restore` libpq environment variables (`PGHOST`, `PGUSER`, `PGPASSWORD`, ...) that exist only in that child process. The source URL may carry only `sslmode`, `sslrootcert` and `connect_timeout`. `YULA_BACKUP_SCHEMA` must be the same as when the copy was made: only that schema is compared, and for `public` the empty schema of the drill database is removed first, because the copy brings its own. Messages never print the URL.
- After the restore, the script compares the rows per table with the rows inside the copy itself (`copy-counts.sh`, decrypted through a pipe, one moment in time) and writes JSON (`rto_seconds`, `compared_with`, `all_tables_match`, counts only, no row values). Exit 3 when a table differs. **No source is needed**, so it works when the database is gone. With `YULA_BACKUP_DATABASE_URL` it compares with that database instead; that only fits a source nobody writes to.
- Every attempt needs a new, empty database: what a failed one left makes the next one fail, so a used one is refused.
- The private key must not lie inside this checkout (refused): one `git add` would publish it.
- **A drill database must never become the real one.** Owners and rights are left out: the site's logins could not read it, and everybody could run its functions. The way for that is "When the database is lost".

## Environment and output hardening (WEB-199)

- Child processes (`pg_dump`, `psql`, `pg_restore`, `age`) start with an empty environment plus `PATH`, `HOME`, `LANG`, `LC_*`, `TMPDIR`, `TZ`; `pg_dump`/`psql`/`pg_restore` additionally get the `PG*` variables parsed from the URL. `YULA_*_URL` is unset in the script after validation and never reaches a child. Other caller variables (for example `PGOPTIONS`, `PGPASSFILE`, `PGSSLROOTCERT`) are not inherited.
- A `PGSSLMODE` set by the caller is kept for the children (accepted values: `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full`; any other value is refused with exit 2). A `sslmode` in the source URL wins over it. The local drill target takes the caller's value too. An inherited `disable`, `allow` or `prefer` is refused (exit 2) for a non-loopback source unless the URL sets its own `sslmode`.
- The environment is scrubbed inside a subshell (unset everything outside the allow-list, then `exec`), never with `env NAME=value`, so no password, user or address is ever an argument of any process.
- `pg_restore` stderr is never forwarded (COPY errors can quote a data row). On failure the drill prints only connection-failure lines, the kind of fault (`a-role-of-the-copy-is-missing-here`, `something-is-already-there`, `postgresql-here-is-older-than-the-copy`, `permission-denied`) and a count of suppressed message lines; run `pg_restore` by hand against a throw-away copy to see details.
- Table names are JSON-escaped (`"` and `\`) in the result file.

## Not covered by this PR

- Scheduler: `.github/workflows/db-backup.yml` exists but is disabled (manual trigger only, no cron; see "Real backup job" below). `backup-age.yml` likewise. Nothing runs these scripts automatically.
- Any live or shared database: the database address (YENİ-24) and the public key (YENİ-28) are founder items; no value is in the repository.
- Key custody and rotation.

## Tooling

`pg_dump` and `pg_restore` must match the server major version. `age` (https://github.com/FiloSottile/age) is BSD-3-Clause licensed. `perl` (any 5.x; no extra modules) is required: the scripts use it to parse connection URLs and to time the drill.

## Rehearsal record (YENI-27, 2026-12-16, local real PostgreSQL)

Setup: throw-away cluster, PostgreSQL 18.6 server and client binaries (CI uses 17), port 5544; a throw-away `age` key pair; database `yula_src` with migrations 0001-0012 applied by `scripts/db/migrate.mjs apply` (schema `yula`, five roles), 20,000 `attributions` rows added. Nothing live was touched; the key pair and the cluster were deleted afterwards.

| Step | Result |
| --- | --- |
| Backup (`pg-backup.sh`, superuser source) | 0.31 s wall, 1.0 MB encrypted file, file mode 600, SHA-256 printed, no plaintext file written |
| Restore drill (`restore-drill.sh`) into `yula_restore_drill_a` | `rto_seconds` 0.459 (decrypt + `pg_restore`), exit 0 |
| Row counts | 9 of 9 tables match (20,000 / 13 ledger rows / seven empty) |
| Schema compare (`pg_dump --schema-only --no-owner --no-privileges` of both, diff) | identical except the per-dump `\restrict` token and the parentheses PostgreSQL prints in two `*_email_check` CHECK expressions (same meaning); 38 policies, functions and views restored |
| Wrong identity file | `age: no identity matched`, drill exit 1, no result file |

RPO comes from the schedule: one run every 6 hours, once the job is switched on, and an alarm long before 24 h of loss. RTO measured here is decrypt plus restore only, on a 20,000-row database: it says the script works, not that 4 h is met for the live size. The live number must come from the first real drill (recipe below).

Findings (all raised loudly by the tools, none silent):

1. **The backup role must bypass row security.** The tables use FORCE ROW LEVEL SECURITY. `pg_dump` as the table owner (a normal login role) stops with `query would be affected by row-level security policy`; only a superuser or `BYPASSRLS` role dumps. Use such a role in `YULA_BACKUP_DATABASE_URL` (a dedicated read-only dump role with BYPASSRLS if the provider allows it).
2. **The drill target cluster needs the same role names.** The dump carries `CREATE POLICY ... TO <role>`; restoring into a cluster without `yulalab.*` roles fails with `role "..." does not exist` (the drill says `a-role-of-the-copy-is-missing-here`). The names must be **exactly those of the source**. Create them once on the drill server: `db/operations/prepare-empty-target.sql` with the same names, in a database of its own (for example `roles_only`).
3. Fixed: two backups in the same second used to stop with "output file already exists"; the file name now ends with the process id (`yula-backup-<UTC stamp>-<pid>.dump.age`). Test: `tests/backup-scripts.test.ts`.
4. Not exercised here: a TLS (`sslmode=require`) source, a PostgreSQL 17 server, a database of live size.

## Proof with real tools (YL-055, 2026-12-22, `node scripts/backup/proof.mjs`)

Everything made up: a throwaway PostgreSQL with the site's roles and migrations, 3,000 people, the narrow backup login, a pretended private target on 127.0.0.1, a throwaway key in a directory the copying side never gets. Local: PostgreSQL 18.6, age 1.3.2, macOS: all checks green. PostgreSQL 17 on Linux: the workflow `backup-proof.yml`.

| Shown | Result |
| --- | --- |
| First copy | made, sent, read back, fetched, restored with the key; a hash over every value of every table (none empty) is equal, and so are columns, constraints, row rules, triggers, functions and views |
| No source | restored and compared with the rows inside the copy; a used drill database and a missing role are named |
| Database lost | on a second server, by an admin who is no superuser: values, row rules and the whole rights table as before |
| Timed copies | three by a timer of 3 seconds in place of 6 hours, rows added in between; each restored copy holds the number of its own time |
| Readable data on the disk | none: in the middle of a copy the only file open for writing is the encrypted one; none after `kill -9`, a crash of `pg_dump`, a polite stop. The search finds a plain dump that is put there on purpose |
| Red | wrong key, file cut in the middle or by its last 10 bytes, one changed bit, full disk, target full, away, cutting, changing or open, no table, tables without a row, unknown schema, wrong certificate |

Not shown by it: a real provider, a real key, the real amount of data, the real timer.

`throwaway-cluster.mjs` starts such a server and can be used for a rehearsal with two of them.

## Real backup job (`.github/workflows/db-backup.yml`)

Disabled: only `workflow_dispatch`, no schedule. Fails RED (first step) when one of the five secrets is missing. Installs `postgresql-client-<major>` (Actions variable `YULA_BACKUP_PG_MAJOR`, default 17) and `age`, runs `pg-backup.sh` with output outside the checkout, checks the age header, then `private-target.mjs put` and `newest`. The step that reads the database has no access to the target and the other way round. Nothing is stored at GitHub: this repository is public, so its artifacts are no private place. Not run on GitHub yet: the first manual run is the proof.

**Founder / operator steps (names only, never values):**

1. Founder generates the key pair on his own machine, in a folder **outside every repository**: `age-keygen -o ~/yula-keys/backup-identity.txt` (keep the file private, back it up offline on two media; it is never put in GitHub). The line `Public key: age1...` is the public key (YENI-28).
2. GitHub, repository, Settings, Environments: make `backup-prod`, limit it to the branch `main`, and put these secrets into it (not into the repository's list, where every branch can use them): `YULA_BACKUP_AGE_RECIPIENT` = the `age1...` public key; `YULA_BACKUP_DATABASE_URL` = connection string of the backup login (`docs/operations/empty-target-accesses.md`, section 3), with `?sslmode=verify-full&sslrootcert=system` at the end; `YULA_BACKUP_TARGET_URL`, `YULA_BACKUP_TARGET_KEY_ID`, `YULA_BACKUP_TARGET_SECRET` of the approved private target. A second environment `backup-watch`, also limited to `main`, gets the same three target names with a second access that may only list and read. This read-only access, with address and region, is also written down offline next to the key: GitHub never shows a secret again, and without it no copy can be fetched. Variables tab: `YULA_DATABASE_SCHEMA` = the site's schema; `YULA_BACKUP_PG_MAJOR` if the server is not PostgreSQL 17. The secret `YULA_BACKUP_TARGET_REGION` too, in both environments, if the provider names a region. A provider with its own certificate authority (not in the system's list): the text of its public certificate file goes into the variable `YULA_DATABASE_CA` (Variables tab, not a secret), and the address of the backup login ends with `?sslmode=verify-full&sslrootcert=/home/runner/work/_temp/yula-database-ca.crt` instead. The count job and the deletion by hand read the same variable, but **their addresses name neither `sslmode` nor `sslrootcert`**: those jobs set both themselves. GitHub does not say that its machines reach IPv6 (read 2026-12-25): a database whose direct address is IPv6 only then needs the provider's session pooler, never its transaction pooler (port 6543).
3. Actions, "Encrypted database backup (disabled until the founder steps)", Run workflow. Good: green, and the log ends with `stored and read back: yula-backup-...`, its `sha256=` and an age under one hour. Bad: red with `Actions secret(s) not set`, or one line from `pg-backup:` or `private-target:` that names the kind of fault.
4. Restore it, on a machine with `age` and PostgreSQL programs of the server's major version or later, and an own PostgreSQL server that has the roles (finding 2). `YULA_BACKUP_TARGET_URL`, `_KEY_ID`, `_SECRET` and `_REGION` are typed with `read -rs` and exported: the read-only access of step 2.
   1. `node scripts/backup/private-target.mjs get <name> <dir outside the repository> --sha256 <hash from the log>`
   2. `createdb yula_restore_drill_<x>`, a new one for every attempt.
   3. `YULA_RESTORE_DRILL_URL=postgres://<user>@localhost:<port>/yula_restore_drill_<x> YULA_BACKUP_SCHEMA=<value of YULA_DATABASE_SCHEMA> bash scripts/backup/restore-drill.sh <file> <path of the key, outside the repository> <result.json>`. Good: exit 0, `all_tables_match: true`, `compared_with: copy`, `rto_seconds` well under 14400. Exit 3 = a table differs: stop.
   4. Always at the end: `dropdb yula_restore_drill_<x>` and delete the fetched file. The restored database holds readable names and messages.
5. Only after step 4 is good, one code change with a PR: under `on:` in `db-backup.yml` the block `schedule:` / `- cron: '17 */6 * * *'`, in `backup-age.yml` `- cron: '47 * * * *'`. In the same change `tests/db-backup-workflow.test.ts` allows exactly these triggers, `tests/data-request-retention-ceiling.test.ts` and `tests/job-heartbeat.test.ts` expect them, and in `scripts/ops/job-heartbeat.mjs` `manualUntilScheduled` goes from `db-backup.yml` and `backup-age.yml` is added. Then the first copy made by the timer is fetched and restored like the first one, and after 8 days the watch must still be green: only then does the rule that removes copies work.

Who notices a missing copy: `backup-age.yml` looks at the target itself and turns red (GitHub mails the owner); the alarm of `job-alarms.md`, once it is on, looks at the last good run. **Open:** GitHub stops all timers of a public repository after 60 days without a change, both of these included. Until a clock outside GitHub asks, somebody runs "Age of the newest backup copy" by hand once a month.

## When the database is lost

A copy becomes the new database. Names in `<>`, `A` (admin address without a password) and `V` as in `empty-target-accesses.md`, section 1; every role name **exactly as in the lost database**, the copy names them. Rehearsed in `proof.mjs` on a second server with an admin who is no superuser.

1. Stop the backup job and the mail run (disable both workflows, timer of the host too), so that no copy of an empty database is made and no mail leaves. Fetch the newest copy at once (step 4.1 above) and the one before it: the provider's rule goes on removing copies.
2. A new, empty database of the same or a later major version. `psql "$A" --no-psqlrc $V --file db/operations/prepare-empty-target.sql`
3. `psql "$A" --no-psqlrc $V --set=backup_role=<r> --set=plan_role=<r> --file scripts/backup/lost-database-before.sql` (leave out `plan_role` if there was none; `desk_role` in `V` likewise). It makes the two accesses and lends the admin the use of the owners until step 5.
4. The restore, in bash; nothing readable touches the disk. The shown errors can hold data: keep them on this screen.

   ```
   ulimit -c 0; set -o pipefail; read -rs PGPASSWORD; export PGPASSWORD
   age -d -i <path of the key> <copy> | pg_restore --exit-on-error --dbname="$A"; echo "exit $?"
   ```
5. In every case, also after an error: `psql "$A" --no-psqlrc $V --file scripts/backup/lost-database-after.sql`. If step 4 did not end with `exit 0`: delete this database and its roles and begin at step 2 with an empty one.
6. The desk login (its row rules came with the copy, its login did not): `psql "$A" --no-psqlrc $V --file db/operations/access-desk.sql`. Rights: `read-effective-rights.sql` as in `empty-target-accesses.md`, section 2, with `backup_role`, `plan_role` and `admin_role`: `GREEN`. Then `\password` for the logins.
7. Rows: `diff <(bash scripts/backup/copy-counts.sh <copy> <path of the key>) <(psql "<address of the backup login>" --no-psqlrc -q -A -t --set=schema=<s> --file scripts/backup/table-counts.sql | LC_ALL=C sort)` prints nothing.
8. **The copy is older than the loss.** Before anything is switched on: (a) people whose data was deleted after the copy are back: delete them again, from the list of completed requests in the mailbox; (b) rows past their date are back: one run of the deletion; (c) mails that already left can stand as unsent in the queue and would leave twice: look at `event_outbox` first; (d) migrations newer than the copy: `read-live-state.sql`, then the missing ones.
9. New addresses into the site and the jobs, one form sent as a test, then the first new copy (step 3 of the section above) and the timers on again.

## Operator recipes for what waits on the founder

All three read or change a LIVE database. Addresses and passwords are secrets: type them into the secret store or a shell variable that is not echoed, never into chat, notes or a PR. Before any recipe: `pnpm install --frozen-lockfile` in `main` at the commit named in the plan.

### WEB-183, read-only live plan with `migrate.mjs`

Needs: the migration role's connection string. Run on the operator's own machine (there is no Actions workflow for `plan`).

0. Prerequisite: the migration database address is in the founder's hands (YENI-24). Connect DIRECTLY to the database with `sslmode=verify-full`, never through an ssh tunnel, forward or proxy socket (YL-051: a loopback address without `verify-full` is refused unless `--throwaway-db` names it as a throwaway test database; never pass that flag here; see the address gate and tunnel notes in `scripts/db/migrate.mjs` near `isLocalHost` and in `docs/operations/migration-runner.md`).
1. Keep the password out of shell history and out of any argument: `read -rs MIGPW` (type it, nothing is echoed), then `export MIGRATION_DATABASE_URL="postgres://<migration role>:${MIGPW}@<host>:<port>/<database>?sslmode=verify-full"` (a non-local address must name `sslmode=verify-full` (`require` is refused) and carry user and password in the URL; the runner exits 2 otherwise; it reads the URL from its environment, not from argv). `export YULA_MIGRATE_SCHEMA=<schema>` (default `public`) and the six role names `YULA_MIGRATE_INTAKE_ROLE`, `_MAIL_ROLE`, `_PURGE_ROLE`, `_COUNT_ROLE`, `_TALLY_ROLE`, `_VIEW_OWNER_ROLE`. `PGUSER`, `PGPORT`, `PGDATABASE`, `PGOPTIONS`, `PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE`, `NODE_EXTRA_CA_CERTS`, `NODE_OPTIONS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_USE_SYSTEM_CA`, `NODE_PG_FORCE_NATIVE` must be unset. Not changed by YL-051 and not verified: the `psql` commands below still say `sslmode=require`, which in libpq encrypts but does not verify the certificate; prefer `sslmode=verify-full sslrootcert=system` (libpq 16 or later).
2. `node scripts/db/migrate.mjs plan` (never `apply` or `baseline`: both refuse a non-local address). It runs `BEGIN READ ONLY ... ROLLBACK` and creates nothing, not even the ledger.
3. Good output: one line per file in `db/operations/migration-order.json`, each `applied`, `baseline`, `pending` or `skipped`, exit 0. `skipped` is a status of the runner's `plan` only (`0004_studio_qualified_event.sql` once 0005 or 0006 is recorded in the runner ledger). On a live database that was migrated by the `apply-*.sql` files the runner ledger does not exist yet, so everything shows `pending`: that is NOT the state. Read the real state with `read -rs PGPASSWORD; export PGPASSWORD; PGOPTIONS='-c search_path=<schema>' psql "host=<host> port=<port> dbname=<database> user=<migration role> sslmode=require" --no-psqlrc --file db/operations/read-live-state.sql` (read-only; no password in the command line; columns `migration`, `durum`: uygulanmış / uygulanmamış / belirsiz) and put both outputs in the report. Expected: `0004_studio_qualified_event.sql` is ALWAYS `belirsiz` once `attributions` exists (it leaves no trace of its own and 0005/0006 supersede it): that one row is expected and excluded. Good = every other file `uygulanmış` (on a database that is not migrated yet: `uygulanmamış`).
4. Stop conditions: any `belirsiz` row OTHER than `0004_studio_qualified_event.sql`, a digest mismatch, a gap (`STOP:` lines, exit 1): stop and report, apply nothing. The `0005` row count belongs to this read-only plan (roadmap row WEB-183): in the same read-only session, with a role verified to see all rows, count the rows the two `UPDATE` conditions of `db/migrations/0005_studio_acceptance_metric.sql` would match and report the number: `db/operations/read-0005-count.sql` as the backup access; a login that does not see every row gets an error there, not a number. YENI-38 asks the founder for a word if the count is above 0, or if a file deletes or converts data.

### YENI-30, apply the needed migrations and roles to live and read them back

**Only for a database whose migration role has a login of its own.** A database made with [`empty-target-accesses.md`](empty-target-accesses.md) has none: there steps 1 to 4 below are replaced by its section "One file alone".

Prerequisites: YENI-38 answered if it applies; `0012` and `0013` applied together (WEB-205, founder 2026-12-21: 90 days, the number in `0013`; `0012` alone keeps an open request without an end; `0013` needs the step 2 grant like `0012`; both hold no `BEGIN`, so add `--single-transaction` to the step 4 command, or their last statement does not give the view-owner membership back); a fresh backup (the section above, or a provider snapshot) and a green WEB-183 plan. The runner cannot apply to live; the repository's route is `psql` with the `apply-*.sql` wrappers, as the migration role (the table owner), one file at a time, in the order of `migration-order.json` for the files the plan shows missing. Never re-run a file marked "never after ..." in that file (for example 0004 after 0008, or 0007/0008/0009 after 0010).

1. Roles (one time, as an admin; details in the headers of `db/operations/apply-0008-purge-count-view.sql` and `apply-0010-purge-request-gate.sql`): the five roles exist and are `NOSUPERUSER NOBYPASSRLS NOINHERIT` (0004 refuses a role that is not an isolated NOINHERIT login); the count role has `CONNECTION LIMIT` 1 to 5 and `statement_timeout = '10s'`; `REVOKE TEMPORARY ON DATABASE <db> FROM PUBLIC`; the view owner is NOLOGIN. Local rehearsal showed that 0008 and 0010 each stop with a plain message if one of these is missing, and roll back.
2. Around the files that need it (0008, 0010, 0012, 0013, 0017, 0018, 0021, 0022, 0023, 0024, 0025, 0026, 0027): `GRANT <view owner> TO <migration role> WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;` before, `REVOKE <view owner> FROM <migration role>;` after. Audit between runs, must return no row: `SELECT pg_get_userbyid(member), admin_option, inherit_option, set_option FROM pg_auth_members WHERE roleid = '<view owner>'::regrole;`.
3. Files with a wrapper: (`read -rs PGPASSWORD; export PGPASSWORD` first, never type the password into a command) `psql "host=<host> port=<port> dbname=<database> user=<migration role> sslmode=require" --no-psqlrc --set=target_schema=<schema> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --file db/operations/apply-0001-0004-atomic.sql`; `apply-0008-purge-count-view.sql` with exactly `--set=target_schema=<schema> --set=count_role=<dedicated role> --set=purge_role=<r> --set=view_owner_role=<NOLOGIN view owner>` (no intake or mail role); `apply-0009-request-gate.sql`; `apply-0010-purge-request-gate.sql` (all five roles). The same connection string (host, port, database, user, `sslmode=require`) goes into every `psql` below; the password stays in `PGPASSWORD`.
4. Files without a wrapper (0005, 0006, 0007, and 0011 to 0024 in that order; 0016 and 0017 need 0015, 0018 needs both, 0019 needs 0016, 0020 needs 0018 and 0019, 0021 needs 0020, 0022 needs 0021, 0023 needs 0022, 0024 needs 0023; then 0025, which needs 0022, then 0026, which needs 0017, and last 0027, which needs 0024 and the tally role of `visit-count.md`): `PGOPTIONS='-c search_path=<schema> -c yulalab.intake_role=<r> -c yulalab.mail_role=<r> -c yulalab.purge_role=<r> -c yulalab.count_role=<r> -c yulalab.tally_role=<r> -c yulalab.view_owner_role=<r>' psql "host=<host> port=<port> dbname=<database> user=<migration role> sslmode=require" --no-psqlrc -v ON_ERROR_STOP=1 --file db/migrations/<file>.sql`. **For 0012 to 0018 and 0020 to 0027 add `--single-transaction`** (also when 0013 is run again as the rollback of 0017): these files have no BEGIN/COMMIT of their own, so without it every block commits alone, a failed check leaves the change in place, and 0013 and 0017 leave the migration role a standing SET membership on the view owner (YL-061e, seen on a local copy; 0018 and 0020 to 0027 stop at once instead; the step 2 audit query shows it, `REVOKE <view owner> FROM <migration role> CASCADE;` removes it). 0005, 0006, 0007, 0011 and 0019 carry their own BEGIN/COMMIT: run them without it. NOT VERIFIED: this form follows `read-live-state.sql` and the settings the files read with `current_setting`, but no wrapper or test applies these files to a live-style target through `psql`; the local rehearsal used the runner. Rehearse it first on a copy.
5. If a file stops with a deadlock on a catalog table (autovacuum on `pg_proc` against the apply's locks), nothing of that file is applied: run the same command again (WEB-234 item c).
6. A backup access that exists already: run `access-backup.sql` again after a file that adds a table (0021, 0022, 0023, 0025, 0027) and take one backup; until then a dump stops at the new table.
7. Read back, and put the output (no values) in the report: `read-live-state.sql` as above (every file except `0004_studio_qualified_event.sql` is `uygulanmış`; that row stays `belirsiz`), `db/operations/read-mail-grants.sql` (`PGOPTIONS='-c search_path=<schema>' psql "host=... sslmode=require" --no-psqlrc --csv --file`), the role audit query of step 2 (no row), and `SELECT target, affected FROM <schema>.purge_pending_counts ORDER BY target;` as the count role (seven rows once 0010 is in, eight once 0021 is, nine once 0022 is, ten once 0025 is; the numbers are for the founder, not for a public place). Good: all files applied, no standing membership, count view answers.
8. Stop: any `STOP`/error, a count or row-visibility doubt (live apply stops; a founder word does not override it), a file that deletes or converts data without the founder's word (YENI-38).

### YENI-31, per-table read-only count (`purge-count.yml`, then the script)

How it is read: [`purge-count.md`](purge-count.md). Needs: every migration up to 0026 applied (YENI-30), the count role, secret `YULA_COUNT_DATABASE_URL` (the count role's address; never the delete-capable `YULA_PURGE_DATABASE_URL`, never `CRON_SECRET`).

1. Settings, Secrets and variables, Actions, secret `YULA_COUNT_DATABASE_URL`, entered as `postgres://` or `postgresql://` without a question mark and what follows it; Variables tab `YULA_DATABASE_SCHEMA`, the schema of the site (a plain lowercase name; without it the job looks in `public`).
2. Actions, left list "Check that expired data can be counted (manual, read-only)" (file `purge-count.yml`; not "Purge expired data (manual)"), Run workflow.
3. Good: the job is green and calls every table `readable`. It shows no number on purpose: its log is public. The numbers come from `scripts/ops/purge-count-report.ts` on an own machine; that table, shown to the founder, is the receipt.
4. **Stop condition the row names:** without the secret the job ends RED with "purge-count cannot count". A red run, `not readable` or `missing` is a failure to report, never a zero.
