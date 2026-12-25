#!/usr/bin/env bash
# Rows per table INSIDE an encrypted copy, one line "schema.table|rows": what a restored database must hold. Needs no
# database, so it also works when the source is lost. The decrypted copy goes through pipes only; no value is printed.
#
# Usage: bash scripts/backup/copy-counts.sh <encrypted-dump> <age-identity-file>
# Compare with a database: psql ... -X -q -A -t --set=schema=<s> --file scripts/backup/table-counts.sql | LC_ALL=C sort
# Exit codes: 0 ok, 2 guard refused, 1 tool failure or no table in the copy.
set -euo pipefail
ulimit -c 0

fail_guard() { printf 'copy-counts: %s\n' "$1" >&2; exit 2; }
# shellcheck source=lib-pgurl.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib-pgurl.sh"
[ "$#" -eq 2 ] || fail_guard "usage: copy-counts.sh <encrypted-dump> <age-identity-file>"
[ -f "$1" ] || fail_guard "encrypted dump not found"
identity_outside_repo "$2"

# In the text form every row is one line between "COPY ... FROM stdin;" and "\."; line breaks in values are written as \n.
pgurl_clean_run age -d -i "$2" "$1" \
  | pgurl_clean_run pg_restore --data-only --file=- 2>/dev/null \
  | pgurl_clean_run perl -ne '
      if (defined $t) { if ($_ eq "\\.\n") { undef $t } else { $n{$t}++ } next }
      if (/^COPY (.+?) \(.*\) FROM stdin;$/) { $t = $1; $n{$t} += 0 }
      END { die "copy-counts: the copy is cut or holds no table\n" if defined $t or not %n; print map { "$_|$n{$_}\n" } sort keys %n }' \
  || { echo "copy-counts: the copy could not be read to its end" >&2; exit 1; }
