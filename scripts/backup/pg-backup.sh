#!/usr/bin/env bash
# Encrypted PostgreSQL backup: pg_dump (custom format) is piped straight into age.
# No plaintext dump is ever written to disk, to a temp file or to an artifact.
#
# Usage:   bash scripts/backup/pg-backup.sh <output-dir>
# Inputs (names only, values come from the caller's environment):
#   YULA_BACKUP_DATABASE_URL    connection URL of the database to dump
#   YULA_BACKUP_AGE_RECIPIENT   age public key (age1...) of the backup recipient
#   YULA_BACKUP_SCHEMA          optional: copy only this schema (a database shared with something else)
# The URL is parsed (sslmode, sslrootcert and connect_timeout are the only query keys accepted) and handed to pg_dump
# through PG* environment variables, so a password never shows in the process list. A database that is not on this
# machine needs sslmode=verify-full.
# While it is written the file is called *.partial; it gets its name only when it is complete.
# Exit codes: 0 ok, 2 guard refused (bad input), 1 tool failure.
set -euo pipefail
umask 077
ulimit -c 0 # a crash of pg_dump must not leave its memory, which is plain data, on the disk

fail_guard() { printf 'pg-backup: %s\n' "$1" >&2; exit 2; }
# shellcheck source=lib-pgurl.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib-pgurl.sh"
pgurl_refuse_env

[ "$#" -eq 1 ] || fail_guard "usage: pg-backup.sh <output-dir>"
[ -n "${YULA_BACKUP_AGE_RECIPIENT:-}" ] || fail_guard "YULA_BACKUP_AGE_RECIPIENT is not set"
[ -n "${YULA_BACKUP_DATABASE_URL:-}" ] || fail_guard "YULA_BACKUP_DATABASE_URL is not set"
# The private key has no place where copies are made. Looked for in every variable, never printed.
for v in $(compgen -e); do
  case "${!v}" in
    *AGE-SECRET-KEY-*) fail_guard "a private age key is in the environment; it must never be where the copy is made" ;;
  esac
done
case "$YULA_BACKUP_AGE_RECIPIENT" in
  age1*) ;;
  *) fail_guard "YULA_BACKUP_AGE_RECIPIENT must be an age public key (age1...)" ;;
esac
schema="$(backup_schema)"

pgurl_check "$YULA_BACKUP_DATABASE_URL" any
pgurl_require_verified "$YULA_BACKUP_DATABASE_URL"
# Keep the URL in a shell variable only: it must not be exported to any child process.
source_url="$YULA_BACKUP_DATABASE_URL"
unset YULA_BACKUP_DATABASE_URL

out_dir_arg="$1"
[ -d "$out_dir_arg" ] || fail_guard "output directory does not exist"
out_dir="$(cd "$out_dir_arg" && pwd -P)"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd "$script_dir/../.." && pwd -P)"
case "$out_dir/" in
  "$repo_root"/*) fail_guard "output directory is inside the repository; refused" ;;
esac

for tool in pg_dump psql age perl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "pg-backup: $tool not found" >&2; exit 1; }
done

stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$" # the process id keeps two backups started in the same second apart (YENI-27 rehearsal)
out_file="$out_dir/yula-backup-$stamp.dump.age"
[ ! -e "$out_file" ] || fail_guard "output file already exists"

# Whatever ends this script early, the partial (encrypted) file goes. After a kill -9 it can stay: encrypted, and never
# under the name of a finished copy.
part_file="$out_file.partial"
trap 'rm -f -- "$part_file"' EXIT
trap 'exit 1' INT TERM HUP

# A wrong address or an empty database gives a perfect copy of nothing: that must not be green.
where="n.nspname !~ '^pg_' and n.nspname <> 'information_schema'"
[ -z "$schema" ] || where="n.nspname = '$schema'"
tables="$({ pgurl_run "$source_url" any psql -X -A -t -q -v ON_ERROR_STOP=1 \
  -c "select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and $where" 2>&3; } 3> >(pg_said pg-backup))" \
  || { echo "pg-backup: the database could not be read" >&2; exit 1; }
[[ "$tables" =~ ^[1-9][0-9]*$ ]] || { echo "pg-backup: no table in the chosen place; a copy of nothing is a fault" >&2; exit 1; }
# Tables alone are not enough: a new, empty database has them too. One row anywhere is; what the migrations and
# the set-up write themselves does not count. No number is printed: the log is public. A login that the row rules hold back stops here with an error.
filled="$({ pgurl_run "$source_url" any psql -X -A -t -q -v ON_ERROR_STOP=1 2>&3 <<SQL
set row_security = off;
select format('select 1 from %I.%I limit 1', n.nspname, c.relname) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and c.relname not in ('yulalab_migration_ledger', 'yulalab_migration_runner_ledger', 'mail_drain_lease', 'data_request_completion_key') and $where \\gexec
SQL
} 3> >(pg_said pg-backup))" || { echo "pg-backup: the rows could not be read" >&2; exit 1; }
[ -n "$filled" ] || { echo "pg-backup: the tables hold not one row; a copy of an empty database is a fault" >&2; exit 1; }

# The URL reaches pg_dump only as libpq environment variables of that child process, never as an argument.
dump_args=(--format=custom)
[ -z "$schema" ] || dump_args+=("--schema=$schema")
{
  pgurl_run "$source_url" any pg_dump "${dump_args[@]}" 2>&3 3>&- \
    | pgurl_clean_run age -r "$YULA_BACKUP_AGE_RECIPIENT" -o "$part_file" 3>&-
} 3>&1 | pg_said pg-backup

chmod 600 "$part_file"
mv -- "$part_file" "$out_file"

if command -v shasum >/dev/null 2>&1; then
  sum="$(shasum -a 256 "$out_file" | cut -d' ' -f1)"
else
  sum="$(sha256sum "$out_file" | cut -d' ' -f1)"
fi
printf 'file=%s\nsha256=%s\n' "$out_file" "$sum"
