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
}

# pgurl_check <url> <local|any>: validate only.
pgurl_check() {
  PGURL_IN="$1" PGURL_MODE="$2" perl "$_pgurl_dir/pgurl.pl" >/dev/null || fail_guard "connection URL refused ($2 mode)"
}

# pgurl_run <url> <local|any> <command...>: run the command with the URL expressed as PG* env vars.
pgurl_run() {
  local url="$1" mode="$2" assigns
  shift 2
  assigns="$(PGURL_IN="$url" PGURL_MODE="$mode" perl "$_pgurl_dir/pgurl.pl")" || return 2
  (
    unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGDATABASE PGPORT PGUSER PGPASSWORD PGSSLMODE PGCONNECT_TIMEOUT
    eval "$assigns"
    exec "$@"
  )
}

# pgurl_dbname <url> <local|any>: print only the (already gate-validated) database name. pg_restore never
# reads PGDATABASE, so it needs the name as --dbname=<name>; the name carries no host, port or password.
pgurl_dbname() {
  local assigns
  assigns="$(PGURL_IN="$1" PGURL_MODE="$2" perl "$_pgurl_dir/pgurl.pl")" || return 2
  printf '%s\n' "$assigns" | sed -n "s/^export PGDATABASE='\\(.*\\)'\$/\\1/p"
}
