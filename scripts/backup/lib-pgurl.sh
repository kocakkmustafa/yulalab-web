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
    unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGDATABASE PGPORT PGUSER PGPASSWORD PGSSLMODE PGCONNECT_TIMEOUT
    eval "$assigns"
    # The caller's PGSSLMODE survives unless the URL carried an explicit sslmode (which wins).
    if [ -z "${PGSSLMODE+x}" ] && [ -n "$local_ssl_set" ]; then export PGSSLMODE="$local_ssl"; fi
    _pgurl_envrun "PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGCONNECT_TIMEOUT" "$@"
  )
}

# pgurl_dbname <url> <local|any>: print only the (already gate-validated) database name. pg_restore never
# reads PGDATABASE, so it needs the name as --dbname=<name>; the name carries no host, port or password.
pgurl_dbname() {
  local assigns
  assigns="$(PGURL_IN="$1" PGURL_MODE="$2" perl "$_pgurl_dir/pgurl.pl")" || return 2
  printf '%s\n' "$assigns" | sed -n "s/^export PGDATABASE='\\(.*\\)'\$/\\1/p"
}
