#!/usr/bin/env bash
# Shared helpers (sourced). Connection URLs are turned into libpq environment variables that exist only
# in the child process; the URL (and any password in it) is never put on a command line.
# Expects the caller to define fail_guard().

_pgurl_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

# Refuse when the environment could silently redirect libpq (fail closed).
pgurl_refuse_env() {
  local v
  for v in PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGDATABASE; do
    if [ -n "${!v:-}" ]; then fail_guard "$v must not be set in the environment"; fi
  done
  # PGSSLMODE is the one PG* variable the caller may set: it is kept (see pgurl_run) unless the URL names a sslmode.
  case "${PGSSLMODE:-}" in
    ""|disable|allow|prefer|require|verify-ca|verify-full) ;;
    *) fail_guard "PGSSLMODE has an unknown value" ;;
  esac
}

# Variables a child process may inherit from the caller; everything else (including YULA_*_URL) is dropped.
_pgurl_pass_vars="PATH HOME LANG LC_ALL LC_CTYPE LC_MESSAGES TMPDIR TZ"

# _pgurl_envrun "<extra variable names>" <command...>: run with every variable outside the allow-list unset.
# Done in a subshell with unset/exec (not `env -i NAME=value`) so that no value, password included, is ever
# an argument of another process (it would show in `ps`).
_pgurl_envrun() {
  local names=" $_pgurl_pass_vars $1 "
  shift
  (
    for _v in $(compgen -e); do
      case "$names" in
        *" $_v "*) ;;
        *) unset "$_v" 2>/dev/null || true ;;
      esac
    done
    exec "$@"
  )
}

# pgurl_clean_run <command...>: run with the scrubbed environment and no PG* variables.
pgurl_clean_run() { _pgurl_envrun "" "$@"; }

# pgurl_check <url> <local|any>: validate only.
pgurl_check() {
  local out
  out="$(PGURL_IN="$1" PGURL_MODE="$2" perl "$_pgurl_dir/pgurl.pl")" || fail_guard "connection URL refused ($2 mode)"
  # An inherited PGSSLMODE weaker than require must not silently apply to a remote database.
  case "$out" in
    *"export PGSSLMODE="*) ;;
    *)
      case "${PGSSLMODE:-}" in
        disable|allow|prefer)
          case "$out" in
            *"export PGHOST='localhost'"*|*"export PGHOST='127.0.0.1'"*|*"export PGHOST='::1'"*) ;;
            *) fail_guard "inherited PGSSLMODE=$PGSSLMODE is weaker than require for a non-loopback database; set sslmode in the URL" ;;
          esac ;;
      esac ;;
  esac
}

# pgurl_run <url> <local|any> <command...>: run the command with the URL expressed as PG* env vars.
pgurl_run() {
  local url="$1" mode="$2" assigns
  shift 2
  assigns="$(PGURL_IN="$url" PGURL_MODE="$mode" perl "$_pgurl_dir/pgurl.pl")" || return 2
  (
    local_ssl_set="${PGSSLMODE:+x}" local_ssl="${PGSSLMODE:-}"
    unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGDATABASE PGPORT PGUSER PGPASSWORD PGSSLMODE PGSSLROOTCERT PGCONNECT_TIMEOUT
    eval "$assigns"
    # The caller's PGSSLMODE survives unless the URL carried an explicit sslmode (which wins).
    if [ -z "${PGSSLMODE+x}" ] && [ -n "$local_ssl_set" ]; then export PGSSLMODE="$local_ssl"; fi
    _pgurl_envrun "PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGSSLROOTCERT PGCONNECT_TIMEOUT" "$@"
  )
}

# pgurl_dbname <url> <local|any>: print only the (already gate-validated) database name. pg_restore never
# reads PGDATABASE, so it needs the name as --dbname=<name>; the name carries no host, port or password.
pgurl_dbname() {
  local assigns
  assigns="$(PGURL_IN="$1" PGURL_MODE="$2" perl "$_pgurl_dir/pgurl.pl")" || return 2
  printf '%s\n' "$assigns" | sed -n "s/^export PGDATABASE='\\(.*\\)'\$/\\1/p"
}

# pgurl_require_verified <url>: a database that is not on this machine must prove who it is. Without a checked
# certificate the login and every row could go to somebody in between.
pgurl_require_verified() {
  local out mode
  out="$(PGURL_IN="$1" PGURL_MODE=any perl "$_pgurl_dir/pgurl.pl")" || fail_guard "connection URL refused (any mode)"
  case "$out" in
    *"export PGHOST='localhost'"*|*"export PGHOST='127.0.0.1'"*|*"export PGHOST='::1'"*) return 0 ;;
  esac
  mode="$(printf '%s\n' "$out" | sed -n "s/^export PGSSLMODE='\\(.*\\)'\$/\\1/p")"
  [ "${mode:-${PGSSLMODE:-}}" = "verify-full" ] || fail_guard "a database that is not on this machine needs sslmode=verify-full (PGSSLMODE or the URL)"
}

# backup_schema: the one schema to copy or compare (YULA_BACKUP_SCHEMA); empty = the whole database.
backup_schema() {
  local s="${YULA_BACKUP_SCHEMA:-}"
  [ -z "$s" ] || [[ "$s" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || fail_guard "YULA_BACKUP_SCHEMA must be one plain lowercase name"
  printf '%s' "$s"
}

# identity_outside_repo <file>: the private key must exist and must not lie in this checkout, where one `git add` publishes it.
identity_outside_repo() {
  local dir
  [ -f "$1" ] || fail_guard "identity file not found"
  dir="$(cd "$(dirname "$1")" && pwd -P)"
  case "$dir/" in
    "$(cd "$_pgurl_dir/../.." && pwd -P)"/*) fail_guard "the private key lies inside the repository; move it out first" ;;
  esac
}

# pg_said <script name>: reads the error text of a PostgreSQL tool and names only the kind of fault. The text itself
# can hold the server's address, a login or a row, and the log of a public repository is public.
pg_said() {
  local line n=0 known=""
  while IFS= read -r line; do
    n=$((n + 1))
    case "$line" in
      *certificate*|*SSL*) known="$known certificate-or-tls" ;;
      *"password authentication failed"*|*"no password supplied"*) known="$known login-refused" ;;
      *"connection to server"*|*"could not translate host name"*) known="$known no-connection" ;;
      *"row-level security"*) known="$known login-does-not-bypass-row-rules" ;;
      *"permission denied"*) known="$known permission-denied" ;;
      *"server version mismatch"*) known="$known client-version-differs-from-server" ;;
      *"no matching schemas"*) known="$known schema-not-found" ;;
    esac
  done
  [ "$n" -eq 0 ] || printf '%s: the database tool reported:%s (%s line(s); the text is kept back, it can hold an address or data)\n' "$1" "${known:- unknown}" "$n" >&2
}
