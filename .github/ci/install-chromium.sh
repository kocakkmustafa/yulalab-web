#!/usr/bin/env bash
# YL-081f: Chromium and its Ubuntu packages, with a slow package server costing a bounded time.
# The packages still come from Ubuntu through apt. Only downloading is ever cut off, never a running dpkg.
set -euo pipefail

mirrors="${APT_MIRRORS:-/etc/apt/apt-mirrors.txt}"
limit=70 # seconds for the first try
server=normal
SECONDS=0

# Downloads what the last command below would download, so that it finds the packages already there.
first_try() {
  local names left
  sudo timeout -k 5 45 apt-get update || return 1
  # The dry run exits 1 when packages are missing and lists them indented by two spaces.
  names="$(pnpm exec playwright install-deps --dry-run chromium | sed -n 's/^  \([a-z0-9][a-z0-9.+:-]*\)$/\1/p')" || true
  [ -n "$names" ] || return 0
  left=$((limit - SECONDS))
  [ "$left" -gt 0 ] || return 1
  xargs sudo timeout -k 5 "$left" apt-get install -y --no-install-recommends --download-only <<< "$names"
}

# Without the azure line, apt takes the next server of the list.
other_server() {
  local rest
  [ -f "$mirrors" ] || return 0
  rest="$(grep -v 'azure\.archive\.ubuntu\.com' "$mirrors")" || return 0
  grep -q '^[[:space:]]*[a-z+]*://' <<< "$rest" || return 0
  [ "$rest" != "$(cat "$mirrors")" ] || return 0
  printf '%s\n' "$rest" | sudo tee "$mirrors" > /dev/null || return 0
  server=other
}

pnpm exec playwright install chromium & # the browser, meanwhile
browser=$!
if ! first_try; then
  # A killed apt-get must be gone before the next one asks for its lock.
  for _ in $(seq 30); do
    pgrep -x apt-get > /dev/null || break
    sleep 1
  done
  other_server
fi
wait "$browser" || true

# Unchanged: it alone decides what is installed and whether the step passes.
status=0
pnpm exec playwright install --with-deps chromium || status=$?
echo "install-chromium: $server server, $SECONDS s"
exit "$status"
