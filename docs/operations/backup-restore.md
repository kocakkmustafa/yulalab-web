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

- Target (`YULA_RESTORE_DRILL_URL`) must be `localhost` or `127.0.0.1` and the database name must start with `yula_restore_drill_`; otherwise exit 2. A `host` or `service` override in the query string is refused.
- After the restore, the script compares row counts per table between the source (`YULA_BACKUP_DATABASE_URL`) and the restored copy and writes JSON (`rto_seconds`, `all_tables_match`, per-table counts only, no row values). Exit 3 when a table differs.
- The drill needs the source to still be reachable; run it against a copy, not against production.

## Not covered by this PR

- Scheduler (no workflow, no cron): nothing runs these scripts automatically.
- Storage location and retention of the encrypted files.
- Any live or shared database: the database address (YENİ-24) and the public key (YENİ-28) are founder items; no value is in the repository.
- Key custody and rotation, backup monitoring and alerts.

## Tooling

`pg_dump` and `pg_restore` must match the server major version. `age` (https://github.com/FiloSottile/age) is BSD-3-Clause licensed.
