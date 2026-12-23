#!/usr/bin/env bash
# YL-081f: install Chromium and its Ubuntu packages from the Actions cache, so a slow package server costs nothing.
#   key      write the cache key to $GITHUB_OUTPUT
#   install  cache hit: offline install and a test launch; miss or anything wrong: the normal command
set -euo pipefail

debs="$HOME/.cache/apt-debs"
archives="${APT_ARCHIVES:-/var/cache/apt/archives}"

if [ "${1:-}" = key ]; then
  # ImageVersion is in the key: which packages apt adds or upgrades depends on the runner image.
  version="$(sed -n 's/^  playwright-core@\([^:]*\):$/\1/p' pnpm-lock.yaml)"
  version="${version%%$'\n'*}"
  echo "key=chromium-${ImageOS:?}-${ImageVersion:?}-pw${version:?}-$(git hash-object "$0")" >> "$GITHUB_OUTPUT"
  exit 0
fi
[ "${1:-}" = install ] || { echo "usage: $0 key|install" >&2; exit 2; }

SECONDS=0
dpkg_failed=0
report() { echo "install-chromium: $1 in ${SECONDS} s"; }

# Runs as an `if` condition, where `set -e` is off: every step returns its own failure.
from_cache() {
  local name deb package version status files=()
  [ -s "$debs/list" ] || return 1
  while IFS= read -r name; do
    [ -f "$debs/$name" ] || return 1
    files+=("$debs/$name")
  done < "$debs/list"
  sudo dpkg -i "${files[@]}" || { dpkg_failed=1; return 1; }
  for deb in "${files[@]}"; do
    package="$(dpkg -f "$deb" Package)" || return 1
    version="$(dpkg -f "$deb" Version)" || return 1
    status="$(dpkg -s "$package")" || return 1
    grep -qx 'Status: install ok installed' <<< "$status" || return 1
    grep -qxF "Version: $version" <<< "$status" || return 1
  done
  # Without --with-deps: nothing is fetched when the cached browsers are complete.
  pnpm exec playwright install chromium || return 1
  pnpm exec node -e 'require("@playwright/test").chromium.launch({ timeout: 60000 }).then((b) => b.close())' || return 1
}

# Keep the packages this run downloaded. `list` is written last: without it the cache is not used.
save_debs() {
  local new
  shopt -s nullglob
  new=("$archives"/*.deb)
  [ "${#new[@]}" -gt 0 ] || return 1
  mkdir -p "$debs" && cp "${new[@]}" "$debs/" && (cd "$debs" && ls -- *.deb > list)
}

result=miss
if [ -e "$debs" ]; then
  if from_cache; then
    report "cache hit"
    exit 0
  fi
  result=fallback
  report "cached install failed, running the normal command"
fi

if [ "$dpkg_failed" = 1 ]; then
  # A half-done dpkg run would stop the apt-get inside Playwright.
  sudo apt-get update
  sudo apt-get install -f -y
fi
sudo apt-get clean # afterwards the archive folder holds only what this run downloaded
pnpm exec playwright install --with-deps chromium
save_debs || echo "install-chromium: no .deb collected, packages are not cached"
report "cache $result"
