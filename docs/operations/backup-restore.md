# Encrypted backup and restore drill (WEB-189, preparation slice)

Scripts: `scripts/backup/pg-backup.sh` and `scripts/backup/restore-drill.sh`. Guard tests: `tests/backup-scripts.test.ts`.

## Targets

- RPO 24 hours (one backup per day at most 24 hours old).
- RTO 4 hours (from the decision to restore until the restored database passes the row-count check).

These are targets. The drill below measures the restore step on a throw-away local database; the number it reports (`rto_seconds`) covers decrypt plus `pg_restore` only, not provisioning or DNS.

## Backup flow

```
pg_dump --format=custom  |  age -r <public key>  >  yula-backup-<UTC stamp>-<pid>.dump.age
```

- The dump goes through a pipe straight into `age`. No plaintext dump is written to disk, to a temporary file or to an artifact.
- Inputs (names only): `YULA_BACKUP_DATABASE_URL`, `YULA_BACKUP_AGE_RECIPIENT` (an `age1...` public key). Output directory is the single argument.
- Guards (exit 2): missing or malformed recipient, missing URL, output directory inside this repository.
- File mode is 600; a failed pipeline removes the partial file; the script ends by printing the SHA-256 of the encrypted file.
- Only the public key is ever needed to back up. The private identity stays with the key holder.

## Restore drill flow

```
age -d -i <identity file> <backup>  |  pg_restore --no-owner --no-privileges --exit-on-error  ->  local drill database
```

- A copy restored this way is for counting only, never for the site: without the owners and rights a valid link of a data request answers "not valid" and nothing reports an error. A database that takes over needs its owners and rights, and `read-effective-rights.sql` has to say `GREEN` before the site uses it.
- Target (`YULA_RESTORE_DRILL_URL`) is allow-listed and fails closed (exit 2): host exactly `localhost`, `127.0.0.1` or `[::1]`; no query string at all (so no `host`, `hostaddr`, `dbname`, percent-coded or any other parameter); database name `yula_restore_drill_[A-Za-z0-9_]+`. It is also refused when `PGHOST`, `PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE` or `PGDATABASE` is set in the environment, because libpq would connect elsewhere.
- Connection URLs (which may hold a password) are never passed as command-line arguments: the scripts parse them and give `pg_dump`/`psql`/`pg_restore` libpq environment variables (`PGHOST`, `PGUSER`, `PGPASSWORD`, ...) that exist only in that child process. The source URL may carry only `sslmode` and `connect_timeout`. Messages never print the URL.
- After the restore, the script compares row counts per table between the source (`YULA_BACKUP_DATABASE_URL`) and the restored copy and writes JSON (`rto_seconds`, `all_tables_match`, per-table counts only, no row values). Exit 3 when a table differs.
- The drill needs the source to still be reachable; run it against a copy, not against production.

## Environment and output hardening (WEB-199)

- Child processes (`pg_dump`, `psql`, `pg_restore`, `age`) start with an empty environment plus `PATH`, `HOME`, `LANG`, `LC_*`, `TMPDIR`, `TZ`; `pg_dump`/`psql`/`pg_restore` additionally get the `PG*` variables parsed from the URL. `YULA_*_URL` is unset in the script after validation and never reaches a child. Other caller variables (for example `PGOPTIONS`, `PGPASSFILE`, `PGSSLROOTCERT`) are not inherited.
- A `PGSSLMODE` set by the caller is kept for the children (accepted values: `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full`; any other value is refused with exit 2). A `sslmode` in the source URL wins over it. The local drill target takes the caller's value too. An inherited `disable`, `allow` or `prefer` is refused (exit 2) for a non-loopback source unless the URL sets its own `sslmode`.
- The environment is scrubbed inside a subshell (unset everything outside the allow-list, then `exec`), never with `env NAME=value`, so no password, user or address is ever an argument of any process.
- `pg_restore` stderr is never forwarded (COPY errors can quote a data row). On failure the drill prints only connection-failure lines and a count of suppressed message lines; run `pg_restore` by hand against a throw-away copy to see details.
- Table names are JSON-escaped (`"` and `\`) in the result file.

## Not covered by this PR

- Scheduler: `.github/workflows/db-backup.yml` exists but is disabled (manual trigger only, no cron; see "Real backup job" below). Nothing runs these scripts automatically.
- Storage location and retention of the encrypted files.
- Any live or shared database: the database address (YENİ-24) and the public key (YENİ-28) are founder items; no value is in the repository.
- Key custody and rotation, backup monitoring and alerts.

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

RPO is the schedule (one run per day = at most 24 h of loss, once the job is switched on). RTO measured here is decrypt plus restore only, on a 20,000-row database: it says the script works, not that 4 h is met for the live size. The live number must come from the first real drill (recipe below).

Findings (all raised loudly by the tools, none silent):

1. **The backup role must bypass row security.** The tables use FORCE ROW LEVEL SECURITY. `pg_dump` as the table owner (a normal login role) stops with `query would be affected by row-level security policy`; only a superuser or `BYPASSRLS` role dumps. Use such a role in `YULA_BACKUP_DATABASE_URL` (a dedicated read-only dump role with BYPASSRLS if the provider allows it).
2. **The drill target cluster needs the same role names.** The dump carries `CREATE POLICY ... TO <role>`; restoring into a cluster without `yulalab.*` roles fails with `role "..." does not exist` (the drill prints only a suppressed-lines count). Create the five roles (any attributes, `NOLOGIN` is fine) on the drill cluster first.
3. Fixed: two backups in the same second used to stop with "output file already exists"; the file name now ends with the process id (`yula-backup-<UTC stamp>-<pid>.dump.age`). Test: `tests/backup-scripts.test.ts`.
4. Not exercised here: a TLS (`sslmode=require`) source, a PostgreSQL 17 server, a database of live size.

## Real backup job (`.github/workflows/db-backup.yml`)

Disabled: only `workflow_dispatch`, no schedule. Fails RED (first step) when `YULA_BACKUP_DATABASE_URL` or `YULA_BACKUP_AGE_RECIPIENT` is missing. Installs `postgresql-client-<major>` (Actions variable `YULA_BACKUP_PG_MAJOR`, default 17) and `age`, runs `scripts/backup/pg-backup.sh` with output outside the checkout, checks the age header, uploads only the `.dump.age` file (retention 7 days). Guard test: `tests/db-backup-workflow.test.ts`. Not run on GitHub (no Actions run was possible from here): the first manual run is the proof.

**Founder / operator steps (names only, never values):**

1. Founder generates the key pair on his own machine: `age-keygen -o backup-identity.txt` (keep the file private, back it up offline; it is never put in GitHub). The line `Public key: age1...` is the public key (YENI-28).
2. GitHub, repository, Settings, Secrets and variables, Actions, New repository secret: `YULA_BACKUP_AGE_RECIPIENT` = the `age1...` public key; `YULA_BACKUP_DATABASE_URL` = connection string of a BYPASSRLS/superuser dump role, with `?sslmode=require` (or `verify-full`) at the end. Variables tab, only if the server is not PostgreSQL 17: `YULA_BACKUP_PG_MAJOR`.
3. Actions, "Encrypted database backup (disabled until the founder steps)", Run workflow. Good: green, one artifact `yula-backup-<run id>` holding one `.dump.age` file of plausible size. Bad: red with `::error::db-backup: Actions secret(s) not set` (a secret is missing), `pg_dump: error` (role cannot bypass row security, address or TLS wrong, client major differs from the server).
4. Download the artifact, then on a machine with `age` and PostgreSQL client tools and a local throw-away database named `yula_restore_drill_<x>` (with the five roles created, finding 2): run `scripts/backup/restore-drill.sh <file> backup-identity.txt result.json` with `YULA_BACKUP_DATABASE_URL` = the address of a restored COPY or snapshot of the database taken at backup time, never production (the drill is run against a copy), read with the same BYPASSRLS dump role as the backup (the tables use FORCE ROW LEVEL SECURITY, so a plain `count(*)` as any other role returns a wrong number; `restore-drill.sh` counts as whatever role the URL names), and `YULA_RESTORE_DRILL_URL=postgres://<user>@localhost:<port>/yula_restore_drill_<x>`. Good: exit 0, `all_tables_match: true`, `rto_seconds` well under 14400. Exit 3 = a table differs. Against a busy source a small drift is expected: compare with counts taken at backup time (a copy or snapshot of that moment has none); a large or unexplained difference: stop.
5. Only after step 4 is good: add under `on:` in `db-backup.yml` the block `schedule:` / `- cron: '17 2 * * *'` (that needs a code change and a PR; `tests/db-backup-workflow.test.ts` must be updated in the same change to allow exactly that trigger).

## Operator recipes for what waits on the founder

All three read or change a LIVE database. Addresses and passwords are secrets: type them into the secret store or a shell variable that is not echoed, never into chat, notes or a PR. Before any recipe: `pnpm install --frozen-lockfile` in `main` at the commit named in the plan.

### WEB-183, read-only live plan with `migrate.mjs`

Needs: the migration role's connection string. Run on the operator's own machine (there is no Actions workflow for `plan`).

0. Prerequisite: the migration database address is in the founder's hands (YENI-24). Connect DIRECTLY to the database with `sslmode=verify-full`, never through an ssh tunnel, forward or proxy socket (YL-051: a loopback address without `verify-full` is refused unless `--throwaway-db` names it as a throwaway test database; never pass that flag here; see the address gate and tunnel notes in `scripts/db/migrate.mjs` near `isLocalHost` and in `docs/operations/migration-runner.md`).
1. Keep the password out of shell history and out of any argument: `read -rs MIGPW` (type it, nothing is echoed), then `export MIGRATION_DATABASE_URL="postgres://<migration role>:${MIGPW}@<host>:<port>/<database>?sslmode=verify-full"` (a non-local address must name `sslmode=verify-full` (`require` is refused) and carry user and password in the URL; the runner exits 2 otherwise; it reads the URL from its environment, not from argv). `export YULA_MIGRATE_SCHEMA=<schema>` (default `public`) and the five role names `YULA_MIGRATE_INTAKE_ROLE`, `_MAIL_ROLE`, `_PURGE_ROLE`, `_COUNT_ROLE`, `_VIEW_OWNER_ROLE`. `PGUSER`, `PGPORT`, `PGDATABASE`, `PGOPTIONS`, `PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE`, `NODE_EXTRA_CA_CERTS`, `NODE_OPTIONS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_USE_SYSTEM_CA`, `NODE_PG_FORCE_NATIVE` must be unset. Not changed by YL-051 and not verified: the `psql` commands below still say `sslmode=require`, which in libpq encrypts but does not verify the certificate; prefer `sslmode=verify-full sslrootcert=system` (libpq 16 or later).
2. `node scripts/db/migrate.mjs plan` (never `apply` or `baseline`: both refuse a non-local address). It runs `BEGIN READ ONLY ... ROLLBACK` and creates nothing, not even the ledger.
3. Good output: one line per file in `db/operations/migration-order.json`, each `applied`, `baseline`, `pending` or `skipped`, exit 0. `skipped` is a status of the runner's `plan` only (`0004_studio_qualified_event.sql` once 0005 or 0006 is recorded in the runner ledger). On a live database that was migrated by the `apply-*.sql` files the runner ledger does not exist yet, so everything shows `pending`: that is NOT the state. Read the real state with `read -rs PGPASSWORD; export PGPASSWORD; PGOPTIONS='-c search_path=<schema>' psql "host=<host> port=<port> dbname=<database> user=<migration role> sslmode=require" --no-psqlrc --file db/operations/read-live-state.sql` (read-only; no password in the command line; columns `migration`, `durum`: uygulanmış / uygulanmamış / belirsiz) and put both outputs in the report. Expected: `0004_studio_qualified_event.sql` is ALWAYS `belirsiz` once `attributions` exists (it leaves no trace of its own and 0005/0006 supersede it): that one row is expected and excluded. Good = every other file `uygulanmış` (on a database that is not migrated yet: `uygulanmamış`).
4. Stop conditions: any `belirsiz` row OTHER than `0004_studio_qualified_event.sql`, a digest mismatch, a gap (`STOP:` lines, exit 1): stop and report, apply nothing. The `0005` row count belongs to this read-only plan (roadmap row WEB-183): in the same read-only session, with a role verified to see all rows, count the rows the two `UPDATE` conditions of `db/migrations/0005_studio_acceptance_metric.sql` would match and report the number; a role whose row visibility is not verified: stop. YENI-38 asks the founder for a word if the count is above 0, or if a file deletes or converts data.

### YENI-30, apply the needed migrations and roles to live and read them back

Prerequisites: YENI-38 answered if it applies; `0012` and `0013` applied together (WEB-205, founder 2026-12-21: 90 days, the number in `0013`; `0012` alone keeps an open request without an end; `0013` needs the step 2 grant like `0012`; both hold no `BEGIN`, so add `--single-transaction` to the step 4 command, or their last statement does not give the view-owner membership back); a fresh backup (the section above, or a provider snapshot) and a green WEB-183 plan. The runner cannot apply to live; the repository's route is `psql` with the `apply-*.sql` wrappers, as the migration role (the table owner), one file at a time, in the order of `migration-order.json` for the files the plan shows missing. Never re-run a file marked "never after ..." in that file (for example 0004 after 0008, or 0007/0008/0009 after 0010).

1. Roles (one time, as an admin; details in the headers of `db/operations/apply-0008-purge-count-view.sql` and `apply-0010-purge-request-gate.sql`): the five roles exist and are `NOSUPERUSER NOBYPASSRLS NOINHERIT` (0004 refuses a role that is not an isolated NOINHERIT login); the count role has `CONNECTION LIMIT` 1 to 5 and `statement_timeout = '10s'`; `REVOKE TEMPORARY ON DATABASE <db> FROM PUBLIC`; the view owner is NOLOGIN. Local rehearsal showed that 0008 and 0010 each stop with a plain message if one of these is missing, and roll back.
2. Around the files that need it (0008, 0010, 0012, 0013, 0017, 0018, 0021, 0022, 0023, 0024, 0025, 0026): `GRANT <view owner> TO <migration role> WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;` before, `REVOKE <view owner> FROM <migration role>;` after. Audit between runs, must return no row: `SELECT pg_get_userbyid(member), admin_option, inherit_option, set_option FROM pg_auth_members WHERE roleid = '<view owner>'::regrole;`.
3. Files with a wrapper: (`read -rs PGPASSWORD; export PGPASSWORD` first, never type the password into a command) `psql "host=<host> port=<port> dbname=<database> user=<migration role> sslmode=require" --no-psqlrc --set=target_schema=<schema> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --file db/operations/apply-0001-0004-atomic.sql`; `apply-0008-purge-count-view.sql` with exactly `--set=target_schema=<schema> --set=count_role=<dedicated role> --set=purge_role=<r> --set=view_owner_role=<NOLOGIN view owner>` (no intake or mail role); `apply-0009-request-gate.sql`; `apply-0010-purge-request-gate.sql` (all five roles). The same connection string (host, port, database, user, `sslmode=require`) goes into every `psql` below; the password stays in `PGPASSWORD`.
4. Files without a wrapper (0005, 0006, 0007, and 0011 to 0024 in that order; 0016 and 0017 need 0015, 0018 needs both, 0019 needs 0016, 0020 needs 0018 and 0019, 0021 needs 0020, 0022 needs 0021, 0023 needs 0022, 0024 needs 0023; then 0025, which needs 0022, and last 0026, which needs 0017): `PGOPTIONS='-c search_path=<schema> -c yulalab.intake_role=<r> -c yulalab.mail_role=<r> -c yulalab.purge_role=<r> -c yulalab.count_role=<r> -c yulalab.view_owner_role=<r>' psql "host=<host> port=<port> dbname=<database> user=<migration role> sslmode=require" --no-psqlrc -v ON_ERROR_STOP=1 --file db/migrations/<file>.sql`. **For 0012 to 0018 and 0020 to 0026 add `--single-transaction`** (also when 0013 is run again as the rollback of 0017): these files have no BEGIN/COMMIT of their own, so without it every block commits alone, a failed check leaves the change in place, and 0013 and 0017 leave the migration role a standing SET membership on the view owner (YL-061e, seen on a local copy; 0018 and 0020 to 0026 stop at once instead; the step 2 audit query shows it, `REVOKE <view owner> FROM <migration role> CASCADE;` removes it). 0005, 0006, 0007, 0011 and 0019 carry their own BEGIN/COMMIT: run them without it. NOT VERIFIED: this form follows `read-live-state.sql` and the settings the files read with `current_setting`, but no wrapper or test applies these files to a live-style target through `psql`; the local rehearsal used the runner. Rehearse it first on a copy.
5. If a file stops with a deadlock on a catalog table (autovacuum on `pg_proc` against the apply's locks), nothing of that file is applied: run the same command again (WEB-234 item c).
6. A backup access that exists already: run `access-backup.sql` again after a file that adds a table (0021, 0022, 0023, 0025) and take one backup; until then a dump stops at the new table.
7. Read back, and put the output (no values) in the report: `read-live-state.sql` as above (every file except `0004_studio_qualified_event.sql` is `uygulanmış`; that row stays `belirsiz`), `db/operations/read-mail-grants.sql` (`PGOPTIONS='-c search_path=<schema>' psql "host=... sslmode=require" --no-psqlrc --csv --file`), the role audit query of step 2 (no row), and `SELECT target, affected FROM <schema>.purge_pending_counts ORDER BY target;` as the count role (seven rows once 0010 is in, eight once 0021 is, nine once 0022 is, ten once 0025 is; the numbers are for the founder, not for a public place). Good: all files applied, no standing membership, count view answers.
8. Stop: any `STOP`/error, a count or row-visibility doubt (live apply stops; a founder word does not override it), a file that deletes or converts data without the founder's word (YENI-38).

### YENI-31, per-table read-only count (`purge-count.yml`, then the script)

How it is read: [`purge-count.md`](purge-count.md). Needs: every migration up to 0026 applied (YENI-30), the count role, secret `YULA_COUNT_DATABASE_URL` (the count role's address; never the delete-capable `YULA_PURGE_DATABASE_URL`, never `CRON_SECRET`).

1. Settings, Secrets and variables, Actions, secret `YULA_COUNT_DATABASE_URL`; Variables tab `YULA_DATABASE_SCHEMA`, the schema of the site (a plain lowercase name; without it the job looks in `public`).
2. Actions, left list "Check that expired data can be counted (manual, read-only)" (file `purge-count.yml`; not "Purge expired data (manual)"), Run workflow.
3. Good: the job is green and calls every table `readable`. It shows no number on purpose: its log is public. The numbers come from `scripts/ops/purge-count-report.ts` on an own machine; that table, shown to the founder, is the receipt.
4. **Stop condition the row names:** without the secret the job ends RED with "purge-count cannot count". A red run, `not readable` or `missing` is a failure to report, never a zero.
