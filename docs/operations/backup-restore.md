# Encrypted backup and restore drill (WEB-189, preparation slice)

Scripts: `scripts/backup/pg-backup.sh` and `scripts/backup/restore-drill.sh`. Guard tests: `tests/backup-scripts.test.ts`.

## Targets

- RPO 24 hours (one backup per day at most 24 hours old).
- RTO 4 hours (from the decision to restore until the restored database passes the row-count check).

These are targets. The drill below measures the restore step on a throw-away local database; the number it reports (`rto_seconds`) covers decrypt plus `pg_restore` only, not provisioning or DNS.

## Backup flow

```
pg_dump --format=custom  |  age -r <public key>  >  yula-backup-<UTC stamp>.dump.age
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

- Scheduler (no workflow, no cron): nothing runs these scripts automatically.
- Storage location and retention of the encrypted files.
- Any live or shared database: the database address (YENİ-24) and the public key (YENİ-28) are founder items; no value is in the repository.
- Key custody and rotation, backup monitoring and alerts.

## Tooling

`pg_dump` and `pg_restore` must match the server major version. `age` (https://github.com/FiloSottile/age) is BSD-3-Clause licensed. `perl` (any 5.x; no extra modules) is required: the scripts use it to parse connection URLs and to time the drill.
