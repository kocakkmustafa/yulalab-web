"""Daily store readback (WEB-084, founder decision K9).

Compares the public store and web records with the expected values in
`scripts/release/store-manifest.json` (product x surface x region x expected version, each with its
source and verifiedAt/expiresAt) and reports one discrete result per row:

  ok             record resolves and matches the manifest
  not_found      HTTP 404 from the store page or the web page
  no_listing     Apple lookup answered with resultCount 0
  network_error  any other HTTP status, real timeout, connection or malformed-answer failure
  budget_exhausted  the whole-run time budget ran out before or during the request (not a store fault;
                 a real timeout of one request stays network_error with detail TimeoutError)
  wrong_version  Apple lookup version differs from the manifest version
  stale_record   the manifest row's expiresAt is before today (Europe/Istanbul date); nothing is read

Anything but `ok` makes the run fail. Standard library only; run isolated.
Usage: python3 -I scripts/release/store-readback.py [--dry-run] [--manifest PATH]
  --dry-run  validates the manifest and prints the plan; no network.
Istanbul has been on a fixed UTC+3 since 2016, so the day boundary uses that offset (no tz database).
"""
import argparse
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_MANIFEST = os.path.join(HERE, "store-manifest.json")
ISTANBUL = timezone(timedelta(hours=3))
RESULTS = ("ok", "not_found", "no_listing", "network_error", "budget_exhausted", "wrong_version", "stale_record")
SURFACES = ("ios", "android", "web")
REGIONS = ("us", "tr", "de")
KEYS = ("product", "surface", "region", "url", "version", "source", "verifiedAt", "expiresAt")
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def istanbul_today(now=None):
    """Calendar date in Europe/Istanbul; `now` (aware datetime) is injectable for tests."""
    return (now or datetime.now(timezone.utc)).astimezone(ISTANBUL).date()


def parse_date(text):
    if not isinstance(text, str) or not ISO_DATE.match(text):
        raise ValueError(f"not a YYYY-MM-DD date: {text!r}")
    return date.fromisoformat(text)


def validate_manifest(manifest):
    """Return the entries list; raise ValueError with every problem found."""
    problems = []
    entries = manifest.get("entries") if isinstance(manifest, dict) else None
    if manifest.get("schemaVersion") != 1 if isinstance(manifest, dict) else True:
        problems.append("schemaVersion must be 1")
    if not isinstance(entries, list) or not entries:
        problems.append("entries must be a non-empty list")
        raise ValueError("; ".join(problems))
    seen = set()
    for index, entry in enumerate(entries):
        label = f"entries[{index}]"
        if not isinstance(entry, dict) or tuple(entry.keys()) != KEYS:
            problems.append(f"{label}: keys must be exactly {list(KEYS)} in order")
            continue
        label = f"entries[{index}] {entry['product']}/{entry['surface']}/{entry['region']}"
        if entry["surface"] not in SURFACES:
            problems.append(f"{label}: surface must be one of {SURFACES}")
        # Web pages are region-independent (null); store surfaces name us, tr or de.
        if entry["surface"] == "web":
            if entry["region"] is not None:
                problems.append(f"{label}: web region must be null")
        elif entry["region"] not in REGIONS:
            problems.append(f"{label}: region must be one of {REGIONS}")
        if not isinstance(entry["url"], str) or not entry["url"].startswith("https://"):
            problems.append(f"{label}: url must be https")
        if entry["version"] is not None and not isinstance(entry["version"], str):
            problems.append(f"{label}: version must be a string or null")
        if entry["surface"] == "ios" and not re.search(r"/id(\d+)", str(entry["url"])):
            problems.append(f"{label}: ios url needs /id<digits>")
        if not isinstance(entry["source"], str) or not entry["source"]:
            problems.append(f"{label}: source required")
        try:
            verified, expires = parse_date(entry["verifiedAt"]), parse_date(entry["expiresAt"])
            if expires <= verified:
                problems.append(f"{label}: expiresAt must be after verifiedAt")
        except ValueError as error:
            problems.append(f"{label}: {error}")
        key = (entry["product"], entry["surface"], entry["region"])
        if key in seen:
            problems.append(f"{label}: duplicate row")
        seen.add(key)
    if problems:
        raise ValueError("; ".join(problems))
    return entries


RETRY_PAUSES = (2, 6)  # seconds before the 2nd and 3rd attempt (WEB-195)


class BudgetExhausted(Exception):
    """The run's time budget ended; distinct from a real timeout (TimeoutError) of one request."""


def _transient(error):
    """True for a timeout, connection failure, HTTP 429 or HTTP 5xx; a 404 or other 4xx is final."""
    if isinstance(error, BudgetExhausted):
        return False
    if isinstance(error, urllib.error.HTTPError):
        return error.code == 429 or error.code >= 500
    return True


BUDGET_SECONDS = 120  # whole run; the job limit is 180 s, so the per-row summary is always written
_deadline = None  # monotonic time at which the budget ends; set by main() for real runs


def _is_timeout(error):
    reason = getattr(error, "reason", error)
    return isinstance(error, TimeoutError) or isinstance(reason, TimeoutError)


def _open_and_read(request, limit, socket_limit=None):
    """urlopen + read under one wall-clock limit. The socket timeout alone covers neither DNS resolution
    nor a slow trickle of bytes, so the work runs in a daemon thread and the caller stops waiting at
    `limit` seconds. Returns (status, body) or raises what urlopen raised; None on no answer in time."""
    box = {}

    def work():
        try:
            with urllib.request.urlopen(request, timeout=socket_limit or limit) as response:
                box["out"] = (response.status, response.read())
        except BaseException as error:  # handed to the caller below
            box["err"] = error

    worker = threading.Thread(target=work, daemon=True)
    worker.start()
    worker.join(limit)
    if worker.is_alive():
        return None
    if "err" in box:
        raise box["err"]
    return box["out"]


def http_get(url, timeout=20, sleep=time.sleep, clock=time.monotonic):
    request = urllib.request.Request(url, headers={"User-Agent": "yulalab-store-readback"})
    for attempt in range(len(RETRY_PAUSES) + 1):
        left = None if _deadline is None else _deadline - clock()
        if left is not None and left <= 0:
            raise BudgetExhausted("run time budget used up")
        budget_limits = left is not None and left < timeout
        try:
            # With a budget-shortened limit the socket gets a little more than the join, so the wall-clock
            # limit (not the socket) ends the wait; any timeout-type error then still means the budget.
            out = _open_and_read(request, left if budget_limits else timeout,
                                 left + 1 if budget_limits else None)
            if out is None:  # no complete answer within the wall-clock limit
                if budget_limits:
                    raise BudgetExhausted("run time budget used up during the request")
                raise TimeoutError(f"no complete answer within {timeout} s")
            return out
        except Exception as error:
            if budget_limits and _is_timeout(error) and clock() >= _deadline - 1:
                raise BudgetExhausted("run time budget used up during the request") from error
            if attempt == len(RETRY_PAUSES) or not _transient(error):
                raise
            pause = RETRY_PAUSES[attempt]
            if _deadline is not None and _deadline - clock() <= pause:
                raise
            sleep(pause)


def _get(fetch, url):
    """Return (kind, payload): ('ok', (status, body)), ('not_found', None), ('budget_exhausted', detail)
    or ('network_error', detail)."""
    try:
        status, body = fetch(url)
    except BudgetExhausted as error:
        return "budget_exhausted", str(error)
    except urllib.error.HTTPError as error:
        return ("not_found", None) if error.code == 404 else ("network_error", f"HTTP {error.code}")
    except Exception as error:  # URLError, timeout, reset, ...
        return "network_error", type(error).__name__
    if status == 404:
        return "not_found", None
    if status != 200:
        return "network_error", f"HTTP {status}"
    return "ok", (status, body)


def check_entry(entry, fetch, today):
    """Classify one manifest row. Returns (result, detail). `fetch(url) -> (status, bytes)`."""
    if parse_date(entry["expiresAt"]) < today:
        return "stale_record", f"expired {entry['expiresAt']}, today {today.isoformat()}"
    if entry["surface"] == "ios":
        app_id = re.search(r"/id(\d+)", entry["url"]).group(1)
        kind, payload = _get(fetch, f"https://apps.apple.com/{entry['region']}/app/id{app_id}")
        if kind != "ok":
            return kind, payload or "store page"
        kind, payload = _get(fetch, f"https://itunes.apple.com/lookup?id={app_id}&country={entry['region']}")
        if kind != "ok":
            return ("network_error", "lookup 404") if kind == "not_found" else (kind, payload)
        try:
            results = json.loads(payload[1]).get("results", [])
        except (ValueError, AttributeError):
            return "network_error", "malformed lookup answer"
        if len(results) != 1:
            return "no_listing", "resultCount 0" if not results else f"resultCount {len(results)}"
        live = results[0].get("version")
        detail = f"{results[0].get('trackName')} {live}"
        if entry["version"] is not None and live != entry["version"]:
            return "wrong_version", f"{detail}, expected {entry['version']}"
        return "ok", detail
    kind, payload = _get(fetch, entry["url"])
    return (kind, payload or "page") if kind != "ok" else ("ok", f"HTTP {payload[0]}")


def run(entries, fetch, today):
    return [(entry, *check_entry(entry, fetch, today)) for entry in entries]


def render_summary(rows, today):
    lines = ["## Store readback", "", f"Istanbul date {today.isoformat()}", "",
             "| Product | Surface | Region | Expected | Result | Detail |", "|---|---|---|---|---|---|"]
    for entry, result, detail in rows:
        lines.append(f"| {entry['product']} | {entry['surface']} | {entry['region'] or '-'} | "
                     f"{entry['version'] or '-'} | {result} | {str(detail).replace('|', '/')} |")
    return "\n".join(lines) + "\n"


def main(argv=None, fetch=http_get, now=None):
    parser = argparse.ArgumentParser(description="Compare public store records with the manifest.")
    parser.add_argument("--dry-run", action="store_true", help="validate the manifest only; no network")
    parser.add_argument("--manifest", default=DEFAULT_MANIFEST)
    args = parser.parse_args(argv)
    try:
        with open(args.manifest, encoding="utf-8") as handle:
            entries = validate_manifest(json.load(handle))
    except (OSError, ValueError) as error:
        print(f"manifest invalid: {error}", file=sys.stderr)
        return 2
    today = istanbul_today(now)
    if args.dry_run:
        print(f"manifest ok: {len(entries)} rows, Istanbul date {today.isoformat()}, no network")
        for entry in entries:
            print(f"  {entry['product']} {entry['surface']} {entry['region'] or '-'} "
                  f"{entry['version'] or '-'} (expires {entry['expiresAt']})")
        return 0
    global _deadline
    _deadline = time.monotonic() + BUDGET_SECONDS
    rows = run(entries, fetch, today)
    summary = render_summary(rows, today)
    print(summary)
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if target:
        with open(target, "a", encoding="utf-8") as handle:
            handle.write(summary)
    bad = [f"{e['product']} {e['surface']} {e['region'] or '-'}: {r}" for e, r, _ in rows if r != "ok"]
    if bad:
        print("Not ok: " + "; ".join(bad), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
