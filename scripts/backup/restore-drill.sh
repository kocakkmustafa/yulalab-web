#!/usr/bin/env bash
# Restore drill: decrypt with an age identity file and pipe straight into pg_restore.
# The decrypted dump is never written to disk. Only a local, throw-away database
# whose name starts with yula_restore_drill_ is accepted as the target.
#
# Usage:   scripts/backup/restore-drill.sh <encrypted-dump> <age-identity-file> <result.json>
# Inputs (names only):
#   YULA_BACKUP_DATABASE_URL   source database (read only, used for row counts)
#   YULA_RESTORE_DRILL_URL     target URL; host exactly localhost/127.0.0.1/[::1], NO query string,
#                              database name yula_restore_drill_[A-Za-z0-9_]+. PGHOST, PGHOSTADDR,
#                              PGSERVICE, PGSERVICEFILE, PGDATABASE must be unset (refused otherwise).
#   YULA_BACKUP_SCHEMA         optional: compare only this schema (when the copy was made with the same choice)
# URLs reach psql/pg_restore only as PG* environment variables of the child, never as arguments.
# Output: JSON with rto_seconds and a per-table row-count comparison (counts only).
# Exit codes: 0 ok and all tables match, 2 guard refused, 3 table mismatch, 1 tool failure.
set -euo pipefail
umask 077
ulimit -c 0 # no memory image with plain data after a crash

fail_guard() { printf 'restore-drill: %s\n' "$1" >&2; exit 2; }
# shellcheck source=lib-pgurl.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib-pgurl.sh"

[ "$#" -eq 3 ] || fail_guard "usage: restore-drill.sh <encrypted-dump> <age-identity-file> <result.json>"
[ -n "${YULA_RESTORE_DRILL_URL:-}" ] || fail_guard "YULA_RESTORE_DRILL_URL is not set"
[ -n "${YULA_BACKUP_DATABASE_URL:-}" ] || fail_guard "YULA_BACKUP_DATABASE_URL is not set"

pgurl_refuse_env
schema="$(backup_schema)"
target="$YULA_RESTORE_DRILL_URL"
# Fail closed: the target must be an exact local URL with no query string, a yula_restore_drill_ database,
# and none of PGHOST/PGHOSTADDR/PGSERVICE/PGSERVICEFILE/PGDATABASE in the environment (see lib-pgurl.sh, pgurl.pl).
pgurl_check "$target" local
pgurl_check "$YULA_BACKUP_DATABASE_URL" any
# Keep both URLs in shell variables only: they must not be exported to any child process.
source_url="$YULA_BACKUP_DATABASE_URL"
unset YULA_BACKUP_DATABASE_URL YULA_RESTORE_DRILL_URL
# pg_restore does NOT read PGDATABASE: without --dbname it prints the decrypted dump's SQL to stdout.
# The name below already passed the yula_restore_drill_ gate; host/port/user/password stay in PG* env.
target_db="$(pgurl_dbname "$target" local)"
[[ "$target_db" =~ ^yula_restore_drill_[A-Za-z0-9_]+$ ]] || fail_guard "target database name refused"

enc_file="$1"
identity="$2"
out_json="$3"
[ -f "$enc_file" ] || fail_guard "encrypted dump not found"
[ -f "$identity" ] || fail_guard "identity file not found"
rm -f -- "$out_json" # an earlier green result must not stand for this run

for tool in age pg_restore psql perl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "restore-drill: $tool not found" >&2; exit 1; }
done

now() { perl -MTime::HiRes=time -e 'printf "%.3f", time'; }

only=""
[ -z "$schema" ] || only=" and schemaname = '$schema'"
list_tables() {
  pgurl_run "$1" "$3" psql -X -A -t -q -v ON_ERROR_STOP=1 \
    -c "select quote_ident(schemaname)||'.'||quote_ident(tablename) from pg_tables where schemaname not in ('pg_catalog','information_schema') and schemaname not like 'pg_toast%'$only order by 1"
}
count_rows() {
  pgurl_run "$1" "$3" psql -X -A -t -q -v ON_ERROR_STOP=1 -c "select count(*) from $2"
}

# A copy of the schema "public" alone brings CREATE SCHEMA public with it, and every new database already has one. Without
# CASCADE: a drill database that is not empty stops here, nothing in it is lost.
if [ "$schema" = public ]; then
  pgurl_run "$target" local psql -X -q -v ON_ERROR_STOP=1 -c 'drop schema if exists public' >/dev/null 2>&1 \
    || { echo "restore-drill: the drill database is away or not empty" >&2; exit 1; }
fi

t0="$(now)"
# pg_restore's stderr can quote a dump data row (COPY CONTEXT, invalid input values), so it is never forwarded:
# restore_stderr_summary keeps only connection-failure lines and a count of the suppressed ones.
restore_stderr_summary() {
  local line n=0
  while IFS= read -r line; do
    n=$((n + 1))
    case "$line" in
      "pg_restore: error: connection to server"*|"pg_restore: error: could not connect"*) printf '%s\n' "$line" >&2 ;;
    esac
  done
  if [ "$n" -gt 0 ]; then
    printf 'restore-drill: pg_restore reported %s message line(s); text suppressed because it can contain dump data\n' "$n" >&2
  fi
}
{
  pgurl_clean_run age -d -i "$identity" "$enc_file" \
    | pgurl_run "$target" local pg_restore --dbname="$target_db" --no-owner --no-privileges --exit-on-error 2>&1 >/dev/null
} | restore_stderr_summary
t1="$(now)"
rto="$(perl -e 'printf "%.3f", $ARGV[1]-$ARGV[0]' "$t0" "$t1")"

all_match=true
rows_json=""
tables="$(list_tables "$source_url" x any)"
restored_tables="$(list_tables "$target" x local)"
[ -n "$tables" ] || { echo "restore-drill: the source shows no table; nothing was compared" >&2; exit 1; }
[ "$tables" = "$restored_tables" ] || all_match=false

while IFS= read -r -u 3 t; do
  [ -n "$t" ] || continue
  s="$(count_rows "$source_url" "$t" any)"
  r="$(count_rows "$target" "$t" local 2>/dev/null || echo -1)"
  m=true
  [ "$s" = "$r" ] || { m=false; all_match=false; }
  [ -z "$rows_json" ] || rows_json="$rows_json,"
  t_json="${t//\\/\\\\}"
  t_json="${t_json//\"/\\\"}"
  rows_json="$rows_json{\"table\":\"$t_json\",\"source_rows\":$s,\"restored_rows\":$r,\"match\":$m}"
done 3<<< "$tables"

printf '{"rto_seconds":%s,"tables_checked":%s,"all_tables_match":%s,"tables":[%s]}\n' \
  "$rto" "$(printf '%s\n' "$tables" | grep -c . || true)" "$all_match" "$rows_json" > "$out_json"
cat "$out_json"
[ "$all_match" = true ] || exit 3
