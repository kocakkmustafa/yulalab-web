#!/usr/bin/env bash
# Encrypted PostgreSQL backup: pg_dump (custom format) is piped straight into age.
# No plaintext dump is ever written to disk, to a temp file or to an artifact.
#
# Usage:   scripts/backup/pg-backup.sh <output-dir>
# Inputs (names only, values come from the caller's environment):
#   YULA_BACKUP_DATABASE_URL    connection URL of the database to dump
#   YULA_BACKUP_AGE_RECIPIENT   age public key (age1...) of the backup recipient
# The URL is parsed (sslmode/connect_timeout are the only query keys accepted) and handed to pg_dump through
# PG* environment variables, so a password never shows in the process list.
# Exit codes: 0 ok, 2 guard refused (bad input), 1 tool failure.
set -euo pipefail
umask 077

fail_guard() { printf 'pg-backup: %s\n' "$1" >&2; exit 2; }
# shellcheck source=lib-pgurl.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib-pgurl.sh"
pgurl_refuse_env

[ "$#" -eq 1 ] || fail_guard "usage: pg-backup.sh <output-dir>"
[ -n "${YULA_BACKUP_AGE_RECIPIENT:-}" ] || fail_guard "YULA_BACKUP_AGE_RECIPIENT is not set"
[ -n "${YULA_BACKUP_DATABASE_URL:-}" ] || fail_guard "YULA_BACKUP_DATABASE_URL is not set"
case "$YULA_BACKUP_AGE_RECIPIENT" in
  age1*) ;;
  *) fail_guard "YULA_BACKUP_AGE_RECIPIENT must be an age public key (age1...)" ;;
esac

pgurl_check "$YULA_BACKUP_DATABASE_URL" any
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

command -v pg_dump >/dev/null 2>&1 || { echo "pg-backup: pg_dump not found" >&2; exit 1; }
command -v age >/dev/null 2>&1 || { echo "pg-backup: age not found" >&2; exit 1; }

stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$" # the process id keeps two backups started in the same second apart (YENI-27 rehearsal)
out_file="$out_dir/yula-backup-$stamp.dump.age"
[ ! -e "$out_file" ] || fail_guard "output file already exists"

# A failed pipeline removes the partial (encrypted) file.
cleanup_partial() { rm -f -- "$out_file"; }
trap cleanup_partial ERR INT TERM

# The URL reaches pg_dump only as libpq environment variables of that child process, never as an argument.
pgurl_run "$source_url" any pg_dump --format=custom \
  | pgurl_clean_run age -r "$YULA_BACKUP_AGE_RECIPIENT" -o "$out_file"

trap - ERR INT TERM
chmod 600 "$out_file"

if command -v shasum >/dev/null 2>&1; then
  sum="$(shasum -a 256 "$out_file" | cut -d' ' -f1)"
else
  sum="$(sha256sum "$out_file" | cut -d' ' -f1)"
fi
printf 'file=%s\nsha256=%s\n' "$out_file" "$sum"
