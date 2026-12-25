"""Store readback (WEB-084, founder decision K9; YL-030: every target in one run).

Reads the public store and web pages and compares them with what is recorded. The targets come from two files that must
name the same ones: `scripts/release/store-manifest.json` (what each store listing must show) and
`public/portfolio-registry.json` (the export of the one record: stores, countries, and every page address a store holds).
A target only one of them names, or one without a result at the end, is red.

  App Store     per product and country: store page and Apple's lookup (name, version, price, country)
  Google Play   per product: not public yet, so a public page is the wrong answer
  pages         every address a store holds: final address, language, and that it is the right page

Three verdicts, never mixed up: `right`, `wrong` (it was read and differs) and `unread` (nobody knows). An unread target is
never right. The code says why:

  right   ok
  wrong   not_found, no_listing, wrong_version, wrong_name, wrong_price, wrong_country, wrong_page, now_public,
          known_gone, known_late (see below)
  unread  network_error, cut_off, too_many_requests, budget_exhausted (the time of the whole run, not a store fault),
          unknown_layout (something came, but not a page in the form we know: redesigned, a consent or a waiting page),
          other_host (it ends at another site: a sign-in, a block page or a sold name), stale_record (nothing is read),
          missing (named by one file only), reader_fault

A known difference is a fourth answer, never `right`: `knownDifferences` in the manifest names one field of one App Store row,
the value that stands there today, the wanted one and a last day. Exactly that value is counted as known and keeps the run
green. Any other value is wrong as ever; the wanted value is `known_gone` (take the entry out), the last day over `known_late`.

Apart from the verdicts: a record that ends within `renewal.warnDays` days makes the run red, with the role that renews it.
No script moves a date, and a date without evidence of its own day is refused (docs/operations/store-readback.md).

Exit 0: everything right or a known difference, nothing to renew. 1: anything else. 2: a file is invalid.
Usage: python3 -I scripts/release/store-readback.py [--dry-run | --dates] [--report FILE] [--public]
  --dry-run  checks both files and prints the targets; no network.
  --report   also writes the full report to FILE. Keep it outside this public repository.
  --public   (always on in GitHub Actions) the log is public: what is not right is counted, not named.
Standard library only; run isolated. Istanbul has been on a fixed UTC+3 since 2016 (no tz database needed).
"""
import argparse
import html
import http.client
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import namedtuple
from datetime import date, datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_MANIFEST = os.path.join(HERE, "store-manifest.json")
DEFAULT_REGISTRY = os.path.join(HERE, "..", "..", "public", "portfolio-registry.json")
SITE = "https://yulalab.com"
ISTANBUL = timezone(timedelta(hours=3))
VERDICTS = {
    "ok": "right",
    "known_difference": "known",
    **dict.fromkeys(("not_found", "no_listing", "wrong_version", "wrong_name", "wrong_price", "wrong_country",
                     "wrong_page", "now_public", "known_gone", "known_late"), "wrong"),
    **dict.fromkeys(("network_error", "cut_off", "too_many_requests", "budget_exhausted", "unknown_layout",
                     "other_host", "stale_record", "missing", "reader_fault"), "unread"),
}
RESULTS = tuple(VERDICTS)
SURFACES = ("ios", "android", "web")
REGIONS = ("us", "tr", "de")
KEYS = ("product", "surface", "region", "url", "name", "version", "price", "currency", "source", "verifiedAt", "expiresAt")
NOT_PUBLIC_KEYS = ("product", "surface", "url", "source", "verifiedAt", "expiresAt")
SITE_KEYS = ("finalHost", "lang", "rootLang", "title")
# The languages of our own site, as they stand in an address.
OWN_LANG = re.compile(r"/(tr|en|ar|de|es-419|fr|hi|id|it|ja|ko|pl|pt-BR|zh-Hans)(?=/|$)")
KNOWN_KEYS = ("store", "product", "region", "language", "field", "standsToday", "wanted", "reason", "addedAt", "lastDay")
KNOWN_FIELDS = ("name", "version", "price")
# What the store itself writes behind the name in the title of its page. The German store joins its "App" to the name
# with a hyphen that does not break (U+2011) and writes spaces that do not break (U+00A0), read on 2026-12-24.
STORE_ENDING = re.compile(r"((\s+|\u2011)App)?\s+(-|–|—|on the|im)\s+App\sStore")
LANGUAGES = {"us": "en", "tr": "tr", "de": "de"}  # the language a store page is read in, per country
MAX_WINDOW_DAYS = 60  # the same limit as tests/registry-single-source.test.ts
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

# key: unique name of the target; kind: ios, android, web, not_public, page or missing; data: its record.
Target = namedtuple("Target", "key kind data")
Row = namedtuple("Row", "target code expected found at")


def istanbul_today(now=None):
    """Calendar date in Europe/Istanbul; `now` (aware datetime) is injectable for tests."""
    return (now or datetime.now(timezone.utc)).astimezone(ISTANBUL).date()


def parse_date(text):
    if not isinstance(text, str) or not ISO_DATE.match(text):
        raise ValueError(f"not a YYYY-MM-DD date: {text!r}")
    return date.fromisoformat(text)


# --- the two files -----------------------------------------------------------------------------------------------------

def _record_problems(label, record, today):
    """Dates and evidence of one record: a date alone is never a renewal (YL-022 c)."""
    if not isinstance(record["source"], str) or not record["source"]:
        return [f"{label}: source required"]
    try:
        verified, expires = parse_date(record["verifiedAt"]), parse_date(record["expiresAt"])
    except ValueError as error:
        return [f"{label}: {error}"]
    problems = []
    if expires <= verified:
        problems.append(f"{label}: expiresAt must be after verifiedAt")
    if (expires - verified).days > MAX_WINDOW_DAYS:
        problems.append(f"{label}: more than {MAX_WINDOW_DAYS} days; expiresAt was moved without a new read")
    if record["verifiedAt"] not in record["source"]:
        problems.append(f"{label}: source does not name the read of {record['verifiedAt']}; a date alone is no evidence")
    if today is not None and verified > today:
        problems.append(f"{label}: verifiedAt is in the future")
    return problems


def _known_problems(known, rows, today):
    """Faults of the list of known differences. `rows`: the App Store rows by (product, region)."""
    if not isinstance(known, list):
        return ["knownDifferences must be a list"]
    problems, seen = [], set()
    for index, item in enumerate(known):
        label = f"knownDifferences[{index}]"
        if not isinstance(item, dict) or tuple(item) != KNOWN_KEYS:
            problems.append(f"{label}: keys must be exactly {list(KNOWN_KEYS)} in order")
            continue
        row = rows.get((item["product"], item["region"])) if item["store"] == "apple" else None
        if row is None or item["language"] != LANGUAGES.get(item["region"]) or item["field"] not in KNOWN_FIELDS:
            problems.append(f"{label}: names no field of an App Store row of this manifest")
            continue
        label += f" {item['product']}/{item['region']}/{item['field']}"
        if (item["product"], item["region"]) in seen:
            problems.append(f"{label}: one known difference per row")
        seen.add((item["product"], item["region"]))
        if item["wanted"] != row[item["field"]]:
            problems.append(f"{label}: wanted is not what the row expects")
        kind = (int, float) if item["field"] == "price" else str
        if not isinstance(item["standsToday"], kind) or isinstance(item["standsToday"], bool) or item["standsToday"] in ("", item["wanted"]):
            problems.append(f"{label}: standsToday must be another value of the same kind")
        if not isinstance(item["reason"], str) or not item["reason"].strip() or "@" in item["reason"]:
            problems.append(f"{label}: a reason in words, without an address")
        try:
            added, last = parse_date(item["addedAt"]), parse_date(item["lastDay"])
        except ValueError as error:
            problems.append(f"{label}: {error}")
            continue
        if not 0 < (last - added).days <= MAX_WINDOW_DAYS:
            problems.append(f"{label}: lastDay must be 1 to {MAX_WINDOW_DAYS} days after addedAt")
        if today is not None and added > today:
            problems.append(f"{label}: addedAt is in the future")
    return problems


def validate_manifest(manifest, today=None):
    """Return the entries list; raise ValueError with every problem found."""
    problems = []
    manifest = manifest if isinstance(manifest, dict) else {}
    if manifest.get("schemaVersion") != 2:
        problems.append("schemaVersion must be 2")
    renewal = manifest.get("renewal")
    if not isinstance(renewal, dict) or not all(isinstance(renewal.get(k), str) and renewal[k] for k in ("renewedBy", "evidenceFrom")) \
            or not isinstance(renewal.get("warnDays"), int) or renewal["warnDays"] < 1:
        problems.append("renewal needs renewedBy, evidenceFrom and warnDays (1 or more)")
    elif "@" in json.dumps(renewal):
        problems.append("renewal names a role, never an address")
    for name in ("sites", "pageCounts"):
        if not isinstance(manifest.get(name), dict):
            problems.append(f"{name} must be an object")
    for host, site in (manifest.get("sites") or {}).items():
        if not isinstance(site, dict) or tuple(site) != SITE_KEYS or not site["finalHost"] or not isinstance(site["title"], str) \
                or site["lang"] == "" or (site["lang"] is None) != (site["rootLang"] in ("tr", "en")):
            problems.append(f"sites {host}: keys must be exactly {list(SITE_KEYS)}; lang null means that the path says it, "
                            "and then rootLang (tr or en) is the language of a path that names none")
    if not isinstance(manifest.get("notPublic"), list):
        problems.append("notPublic must be a list")
    entries = manifest.get("entries")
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
        if entry["surface"] == "ios":
            if not re.search(r"/id(\d+)", str(entry["url"])):
                problems.append(f"{label}: ios url needs /id<digits>")
            if not isinstance(entry["version"], str) or not entry["version"] or not isinstance(entry["currency"], str) \
                    or isinstance(entry["price"], bool) or not isinstance(entry["price"], (int, float)):
                problems.append(f"{label}: ios needs version, price and currency")
        if entry["surface"] in ("ios", "android") and (not isinstance(entry["name"], str) or not entry["name"]):
            problems.append(f"{label}: a store row needs the name")
        problems += _record_problems(label, entry, today)
        key = (entry["product"], entry["surface"], entry["region"])
        if key in seen:
            problems.append(f"{label}: duplicate row")
        seen.add(key)
    for index, record in enumerate(manifest.get("notPublic") or []):
        label = f"notPublic[{index}]"
        if not isinstance(record, dict) or tuple(record.keys()) != NOT_PUBLIC_KEYS:
            problems.append(f"{label}: keys must be exactly {list(NOT_PUBLIC_KEYS)} in order")
            continue
        if record["surface"] != "android" or not re.fullmatch(r"https://play\.google\.com/store/apps/details\?id=[\w.]+", str(record["url"])):
            problems.append(f"{label}: only a Google Play address can be not public")
        problems += _record_problems(label, record, today)
        if (record["product"], "android") in {k[:2] for k in seen}:
            problems.append(f"{label}: duplicate row, or public and not public at once")
        seen.add((record["product"], "android", None))
    if not problems:  # the rows are sound, so they can be compared with
        problems += _known_problems(manifest.get("knownDifferences", []),
                                    {(e["product"], e["region"]): e for e in entries if e["surface"] == "ios"}, today)
    if problems:
        raise ValueError("; ".join(problems))
    return entries


def build_targets(manifest, registry):
    """Every target of one run. What only one of the two files names comes back with the kind `missing`."""
    entries = {(e["product"], e["surface"], e["region"]): e for e in manifest["entries"]}
    closed = {r["product"]: r for r in manifest["notPublic"]}
    wanted, pages, targets = set(), {}, []

    def missing(name, where):
        targets.append(Target(name, "missing", where))

    reads = {(r["product"], r["store"]): r for r in registry["storeAddresses"]}
    for product in registry["products"]:
        slug = product["slug"]
        live = {s["kind"] for s in product["surfaces"] if s["status"] == "live"}
        if "web" in live:
            wanted.add((slug, "web", None))
        if "android" in live:  # a public listing; its countries are whatever the manifest names, at least one
            wanted |= {k for k in entries if k[:2] == (slug, "android")} or {(slug, "android", "?")}
        for surface, store in (("ios", "apple"), ("android", "google-play")):
            if surface in live and not (reads.get((slug, store)) or {}).get("languages"):
                missing(f"{slug} {store}", "live in the registry, but no store read is recorded")
    for (slug, store), read in reads.items():
        if store == "apple":
            wanted |= {(slug, "ios", region) for region in read["countriesRead"]}
        elif read["liveVersion"] is None and not any(k[:2] == (slug, "android") for k in wanted):
            wanted.add((slug, "android", None))
        addresses = {value["url"] for fields in read["languages"].values() for value in fields.values() if value["state"] == "set"}
        for url in sorted(addresses):
            pages.setdefault(urllib.parse.urljoin(SITE, url), []).append(f"{slug}/{store}")
        if manifest["pageCounts"].get(f"{slug}/{store}") != len(addresses):
            missing(f"{slug} {store} pages", f"the registry has {len(addresses)} addresses, the manifest expects {manifest['pageCounts'].get(f'{slug}/{store}')}")
    for name in manifest["pageCounts"]:
        if tuple(name.split("/")) not in reads:
            missing(f"{name} pages", "the registry has no such store read")

    have = set(entries) | {(slug, "android", None) for slug in closed}
    for slug, surface, region in sorted(wanted | have, key=str):
        name = f"{slug} {surface} {region or '-'}"
        if (slug, surface, region) not in have:
            missing(name, "in the registry, not in the manifest")
        elif (slug, surface, region) not in wanted:
            missing(name, "in the manifest, not in the registry")
        elif (slug, surface, region) in entries:
            targets.append(Target(name, surface, entries[(slug, surface, region)]))
        else:
            targets.append(Target(name, "not_public", closed[slug]))
    for url, users in sorted(pages.items()):
        host = urllib.parse.urlsplit(url).hostname
        targets.append(Target(f"page {url}", "page", {"url": url, "users": users, "site": manifest["sites"].get(host)}))
    return targets


# --- reading -----------------------------------------------------------------------------------------------------------

RETRY_PAUSES = (2, 6)  # seconds before the 2nd and 3rd attempt (WEB-195)
LONGEST_WAIT = 30  # a server that asks for more patience than this is left alone for the rest of the run
HOST_GAP = 2  # seconds between two requests to the same host
HOST_GAPS = {"itunes.apple.com": 4}  # Apple asks for about 20 lookups a minute at most
USER_AGENT = "store-readback/2.0"  # generic on purpose: no name, no address


class BudgetExhausted(Exception):
    """The run's time budget ended; distinct from a real timeout (TimeoutError) of one request."""


class TooManyRequests(Exception):
    """The server answered 429 to the end, or had done so before in this run."""


def _transient(error):
    """True for a timeout, connection failure, HTTP 429 or HTTP 5xx; a 404 or other 4xx is final."""
    if isinstance(error, BudgetExhausted):
        return False
    if isinstance(error, urllib.error.HTTPError):
        return error.code == 429 or error.code >= 500
    return True


BUDGET_SECONDS = 480  # whole run; the job limit is 600 s, so the report is always written
_deadline = None  # monotonic time at which the budget ends; set by main() for real runs


def _is_timeout(error):
    reason = getattr(error, "reason", error)
    return isinstance(error, TimeoutError) or isinstance(reason, TimeoutError)


def _retry_after(error):
    """Seconds the server asks us to wait, or 0. The date form counts as `longer than we wait`."""
    text = (error.headers.get("Retry-After") if isinstance(error, urllib.error.HTTPError) and error.headers else None) or "0"
    return int(text) if text.strip().isdigit() else LONGEST_WAIT + 1


def _open_and_read(request, limit, socket_limit=None):
    """urlopen + read under one wall-clock limit. The socket timeout alone covers neither DNS resolution
    nor a slow trickle of bytes, so the work runs in a daemon thread and the caller stops waiting at
    `limit` seconds. Returns (status, body, final address) or raises what urlopen raised; None on no answer in time."""
    box = {}

    def work():
        try:
            with urllib.request.urlopen(request, timeout=socket_limit or limit) as response:
                box["out"] = (response.status, response.read(), response.geturl())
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
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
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
            asked = _retry_after(error)
            if attempt == len(RETRY_PAUSES) or not _transient(error) or asked > LONGEST_WAIT:
                raise
            pause = max(RETRY_PAUSES[attempt], asked, HOST_GAPS.get(urllib.parse.urlsplit(url).hostname, 0))
            if _deadline is not None and _deadline - clock() <= pause:
                raise
            sleep(pause)


class PoliteReader:
    """One request per address and run, a pause between two requests to a host, and none to a host that said 429
    or asked for a longer wait than ours."""

    def __init__(self, fetch, sleep=time.sleep, clock=time.monotonic):
        self.fetch, self.sleep, self.clock = fetch, sleep, clock
        self.answers, self.last, self.closed = {}, {}, set()

    def __call__(self, url):
        if url not in self.answers:
            try:
                self.answers[url] = (self._read(url), None)
            except Exception as error:
                self.answers[url] = (None, error)
        answer, error = self.answers[url]
        if error:
            raise error
        return answer

    def _read(self, url):
        host = urllib.parse.urlsplit(url).hostname
        if host in self.closed:
            raise TooManyRequests("the server had asked us to stop")
        if host in self.last:
            wait = self.last[host] + HOST_GAPS.get(host, HOST_GAP) - self.clock()
            if _deadline is not None and _deadline - self.clock() <= wait:
                raise BudgetExhausted("run time budget used up")  # no pause for a request that can no longer be sent
            if wait > 0:
                self.sleep(wait)
        try:
            return self.fetch(url)
        except urllib.error.HTTPError as error:
            if error.code == 429 or _retry_after(error) > LONGEST_WAIT:
                self.closed.add(host)
            raise
        finally:
            self.last[host] = self.clock()


def _get(fetch, url):
    """Return (code, payload): ('ok', (body text, final address)), ('not_found', detail) or an unread code with its detail."""
    try:
        status, body, final = fetch(url)
    except BudgetExhausted as error:
        return "budget_exhausted", str(error)
    except TooManyRequests as error:
        return "too_many_requests", str(error)
    except urllib.error.HTTPError as error:
        if error.code in (404, 410):
            return "not_found", f"HTTP {error.code}"
        return ("too_many_requests" if error.code == 429 else "network_error"), f"HTTP {error.code}"
    except http.client.IncompleteRead:
        return "cut_off", "the answer ended too early"
    except Exception as error:  # URLError, timeout, reset, ...
        return "network_error", type(error).__name__
    if status in (404, 410):
        return "not_found", f"HTTP {status}"
    if status != 200:
        return "network_error", f"HTTP {status}"
    return "ok", (body.decode("utf-8", "replace"), final)


# --- comparing ---------------------------------------------------------------------------------------------------------

def _attribute(tag, name):
    found = re.search(rf"""\s{name}\s*=\s*(?:"([^"]*)"|'([^']*)')""", tag)
    return html.unescape(found.group(1) or found.group(2) or "") if found else None


def page_facts(text):
    """What a page says about itself; None where it says nothing. `complete` is False for a page that was cut off."""
    facts = {"lang": None, "canonical": None, "og_title": None, "complete": bool(re.search(r"</html>\s*$", text, re.I))}
    root = re.search(r"<html\b[^>]*>", text, re.I)
    facts["lang"] = _attribute(root.group(0), "lang") if root else None
    title = re.search(r"<title[^>]*>(.*?)</title>", text, re.I | re.S)
    facts["title"] = html.unescape(title.group(1)).strip() if title else None
    for tag in re.findall(r"<(?:link|meta)\b[^>]*>", text, re.I):
        if _attribute(tag, "rel") == "canonical":
            facts["canonical"] = _attribute(tag, "href")
        elif _attribute(tag, "property") == "og:title":
            facts["og_title"] = _attribute(tag, "content")
    return facts


def _money(price, currency):
    return f"{price:g} {currency}"


def _apple(address):
    """(country, app id) of an App Store address, or None."""
    parts = urllib.parse.urlsplit(address or "")
    found = re.fullmatch(r"/([a-z]{2})/app/(?:[^/]+/)?id(\d+)", parts.path)
    return found.groups() if parts.hostname == "apps.apple.com" and found else None


def _check_ios(entry, fetch, exact=False):
    app_id, region = re.search(r"/id(\d+)", entry["url"]).group(1), entry["region"]
    # The lookup comes first: it says plainly whether the app is there.
    code, payload = _get(fetch, f"https://itunes.apple.com/lookup?id={app_id}&country={region}")
    if code != "ok":
        return ("network_error", "lookup 404") if code == "not_found" else (code, f"lookup: {payload}")
    try:
        results = json.loads(payload[0])["results"]
        if not isinstance(results, list) or not all(isinstance(r, dict) for r in results):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        return ("unknown_layout" if payload[0].rstrip().endswith("}") else "cut_off"), "malformed lookup answer"
    if len(results) != 1:
        return ("no_listing", "resultCount 0") if not results else ("unknown_layout", f"resultCount {len(results)}")
    app = results[0]
    place = _apple(app.get("trackViewUrl"))
    if not place or not isinstance(app.get("price"), (int, float)) or not all(isinstance(app.get(k), str) for k in ("trackName", "version", "currency")):
        return "unknown_layout", "the lookup answer lacks name, version, price, currency or address"
    found = f"{app['trackName']}, {app['version']}, {_money(app['price'], app['currency'])}, country {place[0]}"
    for code, right in (("wrong_page", place[1] == app_id),
                        ("wrong_country", place[0] == region and app["currency"] == entry["currency"]),
                        ("wrong_name", app["trackName"] == entry["name"]),
                        ("wrong_version", app["version"] == entry["version"]),
                        ("wrong_price", app["price"] == entry["price"])):
        if not right:
            return code, found
    code, payload = _get(fetch, f"https://apps.apple.com/{region}/app/id{app_id}")
    if code != "ok":
        return code, f"store page: {payload}"
    facts = page_facts(payload[0])
    if not facts["complete"]:
        return "cut_off", "store page without an end"
    place = _apple(facts["canonical"])
    if not place or not facts["og_title"]:
        return "unknown_layout", "store page without its own address or name in the known form"
    if place[1] != app_id:
        return "wrong_page", f"store page of app {place[1]}"
    if place[0] != region:
        return "wrong_country", f"store page of country {place[0]}"
    title, name = facts["og_title"], entry["name"]
    if not title.startswith(name) or exact and title != name and not STORE_ENDING.fullmatch(title[len(name):]):
        return "wrong_name", f"store page: {facts['og_title']}"
    return "ok", found


def _check_play(entry, fetch):
    """A public Google Play listing. Its page states no version we could compare; the expectation says so."""
    code, payload = _get(fetch, f"{entry['url']}&hl=en&gl={entry['region'].upper()}")
    if code != "ok":
        return code, payload
    facts = page_facts(payload[0])
    if not facts["complete"]:
        return "cut_off", "store page without an end"
    if not facts["og_title"]:
        return "unknown_layout", "store page without its name in the known form"
    return ("ok" if facts["og_title"].startswith(entry["name"]) else "wrong_name"), facts["og_title"]


def _check_not_public(record, fetch):
    """Asked for each country: a listing can be public in one of them only. The first other answer decides."""
    app = urllib.parse.urlsplit(record["url"])
    for region in REGIONS:
        code, payload = _get(fetch, f"{record['url']}&hl=en&gl={region.upper()}")
        if code == "not_found":
            continue
        if code != "ok":
            return code, f"{region}: {payload}"
        final, facts = urllib.parse.urlsplit(payload[1]), page_facts(payload[0])
        if final.hostname != app.hostname:
            return "other_host", f"{region}: ends at {final.hostname}"
        if not facts["complete"]:
            return "cut_off", f"{region}: page without an end"
        if final.path != app.path or app.query not in final.query.split("&") or not facts["og_title"]:
            return "unknown_layout", f"{region}: an answer that is no store page in the known form"
        return "now_public", f"{region}: {facts['og_title']}"
    return "ok", f"no public page in {', '.join(REGIONS)}"


def _same_address(a, b):
    return a is not None and urllib.parse.urldefrag(a).url.rstrip("/") == urllib.parse.urldefrag(b).url.rstrip("/")


def _expected_page(url, site):
    """(final address, language) for a page a store holds. On our own site one language has no prefix, `rootLang` of the manifest:
    Turkish on the version before YL-LANG, English since. A stored address that names this language ends at the one without it."""
    path = urllib.parse.urlsplit(url).path
    if site["lang"]:
        return f"https://{site['finalHost']}{path}", site["lang"]
    named = OWN_LANG.match(path)
    lang = named.group(1) if named else site["rootLang"]
    path = path[3:] if named and lang == site["rootLang"] else path
    return f"https://{site['finalHost']}{path}", lang


def _check_page(page, fetch):
    site = page["site"]
    if not site:
        return "missing", "the manifest does not describe this site"
    code, payload = _get(fetch, page["url"])
    if code != "ok":
        return code, payload
    text, final = payload
    address, lang = _expected_page(page["url"], site)
    facts = page_facts(text)
    if urllib.parse.urlsplit(final).hostname != site["finalHost"]:
        return "other_host", f"ends at {final}"
    if not _same_address(final.split("?")[0], address):
        return "wrong_page", f"ends at {final}"
    if not facts["complete"]:
        return "cut_off", "page without an end"
    if not facts["lang"] or not facts["canonical"] or not facts["title"]:
        return "unknown_layout", f"page without its language, address or title in the known form (title {facts['title']})"
    found = f"{final}, language {facts['lang']}, title {facts['title']}"
    if not _same_address(facts["canonical"], address):
        return "wrong_page", f"{found}, calls itself {facts['canonical']}"
    if site["title"] not in facts["title"]:
        return "wrong_page", found
    return ("ok" if facts["lang"] == lang else "wrong_page"), found


def expected_text(target):
    data = target.data
    if target.kind == "ios":
        return f"{data['name']}, {data['version']}, {_money(data['price'], data['currency'])}, country {data['region']}"
    if target.kind == "android":
        return f"{data['name']}, public (its page states no version)"
    if target.kind == "not_public":
        return "no public page"
    if target.kind == "missing":
        return "the same targets in both files"
    site = data.get("site")
    if not site:
        return "a described site"
    address, lang = _expected_page(data["url"], site)
    return f"{address}, language {lang}" + (f", title with {site['title']}" if site["title"] else "")


def _check_known(entry, fetch, today):
    """An App Store row with a known difference: read as recorded, and once more with the one value that is known. Every
    other field, the other page and every other value of this field are compared as in any row."""
    known, field = entry["known"], entry["known"]["field"]
    code, found = _check_ios(entry, fetch)
    if code == "ok":
        return "known_gone", f"{found}; the wanted {field} is there: take this entry out of knownDifferences"
    if code != f"wrong_{field}":
        return code, found
    code, found = _check_ios({**entry, field: known["standsToday"]}, fetch, exact=True)
    if code != "ok":
        return code, found
    if today > parse_date(known["lastDay"]):
        return "known_late", f"{found}; the last day of this known difference was {known['lastDay']}"
    return "known_difference", f"{found}; known until {known['lastDay']}: {known['reason']}"


def check_target(target, fetch, today):
    """Classify one target. Returns (code, found). `fetch(url) -> (status, bytes, final address)`."""
    data = target.data
    if target.kind == "missing":
        return "missing", data
    if "expiresAt" in data and parse_date(data["expiresAt"]) < today:
        return "stale_record", f"expired {data['expiresAt']}, today {today.isoformat()}"
    if "known" in data:
        return _check_known(data, fetch, today)
    return {"ios": _check_ios, "android": _check_play, "not_public": _check_not_public,
            "web": _check_page, "page": _check_page}[target.kind](data, fetch)


def with_sites(targets, manifest):
    """The web rows of the manifest are read like every other page."""
    sites = manifest["sites"]
    return [t._replace(data={**t.data, "site": sites.get(urllib.parse.urlsplit(t.data["url"]).hostname)}) if t.kind == "web" else t
            for t in targets]


def with_known(targets, manifest):
    """Each known difference goes to its one App Store row; validate_manifest has made sure that there is one."""
    known = {(k["product"], "ios", k["region"]): k for k in manifest.get("knownDifferences", [])}
    return [t._replace(data={**t.data, "known": known[key]}) if t.kind == "ios" and (key := (t.data["product"], "ios", t.data["region"])) in known else t
            for t in targets]


def run(targets, fetch, today, now=lambda: datetime.now(timezone.utc)):
    rows = []
    for target in targets:
        try:
            code, found = check_target(target, fetch, today)
        except Exception as error:  # one odd answer must not hide the other targets
            code, found = "reader_fault", type(error).__name__
        rows.append(Row(target, code, expected_text(target), found, now().astimezone(ISTANBUL).strftime("%Y-%m-%d %H:%M:%S")))
    return rows


def unanswered(targets, rows):
    """Targets that have no result at the end of the run."""
    return sorted({t.key for t in targets} - {r.target.key for r in rows})


# --- renewal -----------------------------------------------------------------------------------------------------------

def dated_records(manifest, registry):
    """(name, last day) of every dated record behind the site's store buttons, addresses and claims."""
    out = [(f"{e['product']} {e['surface']} {e['region'] or '-'} (manifest)", e["expiresAt"]) for e in manifest["entries"]]
    out += [(f"{r['product']} {r['surface']} not public (manifest)", r["expiresAt"]) for r in manifest["notPublic"]]
    out += [(f"{r['product']} {r['store']} addresses (registry)", r["expiresAt"]) for r in registry["storeAddresses"] if r["expiresAt"]]
    for product in registry["products"]:
        slug = product["slug"]
        out += [(f"{slug} {s['kind']} (registry)", s["expiresAt"]) for s in product["surfaces"] if s.get("expiresAt")]
        # A claim that was left to lapse is exported without its statement: nothing left to renew.
        out += [(f"claim {c['id']} (registry)", c["expiresAt"]) for c in product["claims"] if c.get("expiresAt") and c.get("presentation") != "withheld"]
        if product.get("deleteAccountExpiresAt"):
            out.append((f"{slug} deletion address (registry)", product["deleteAccountExpiresAt"]))
    return out


def to_renew(manifest, registry, today):
    """Records that end within the warning days or have ended, the earliest first."""
    last = today + timedelta(days=manifest["renewal"]["warnDays"])
    return sorted(((day, name) for name, day in dated_records(manifest, registry) if parse_date(day) <= last))


# --- telling -----------------------------------------------------------------------------------------------------------

def _cell(text):
    return re.sub(r"\s+", " ", str(text)).replace("|", "/")


def render_renewal(renew, renewal, today):
    """The records to renew, in the words both reports use; empty when there is nothing to do."""
    if not renew:
        return []
    return [f"### To renew ({len(renew)})", "",
            f"Evidence from {renewal['evidenceFrom']}; checked and entered by {renewal['renewedBy']}. A date alone is never moved.", "",
            *(f"- {day}: {name}{' (ended)' if parse_date(day) < today else ''}" for day, name in renew), ""]


def render_summary(rows, today, renew=(), renewal=None, lost=(), public=False):
    """The report. In public everything that is not right is only counted: which target differs or does not answer, and
    how, belongs into no public log. The reasons of the unread ones are totals: they tell a refused reader from the rest."""
    count = {v: sum(VERDICTS[r.code] == v for r in rows) for v in ("right", "known", "wrong", "unread")}
    known = f"{count['known']} known difference{'s' if count['known'] > 1 else ''}, " if count["known"] else ""
    right = f"{count['right']} right, {known}"
    if public and count["right"] + count["known"] != len(rows) and any(r.target.kind == "ios" and "known" in r.target.data for r in rows):
        # The list is public: a known difference missing from the count would say that its row is the faulty one.
        right = f"{count['right'] + count['known']} right or known, "
    lines = ["## Store readback", "", f"Istanbul date {today.isoformat()}. {len(rows)} targets: {right}"
             f"{count['wrong']} wrong, {count['unread']} could not be read.", ""]
    # The list of known differences is in the public repository: that an entry of it is over may be said anywhere.
    lines += [f"{r.target.key}: {'the wanted value is there; take the entry out' if r.code == 'known_gone' else 'the last day is over; repair it, the entry is no longer valid'}"
              " (knownDifferences in scripts/release/store-manifest.json).\n" for r in rows if r.code in ("known_gone", "known_late")]
    if public and count["right"] + count["known"] != len(rows):
        reasons = [r.code for r in rows if VERDICTS[r.code] == "unread"]
        if reasons:
            lines += ["Not read: " + ", ".join(f"{code} {reasons.count(code)}" for code in sorted(set(reasons))), ""]
        lines += ["Not everything is right. Which target it is, is not written here, because this log is public.",
                  "Run it by hand for the full report: docs/operations/store-readback.md, \"When it is red\".", ""]
    else:
        lines += ["| Target | Verdict | Code | Expected | Found | Read at |", "|---|---|---|---|---|---|"]
        for r in sorted(rows, key=lambda r: VERDICTS[r.code] == "right"):
            lines.append(f"| {_cell(r.target.key)} | {VERDICTS[r.code]} | {r.code} | {_cell(r.expected)} | {_cell(r.found)} | {r.at} |")
        lines.append("")
    if lost:
        lines += [f"No result for: {', '.join(lost)}", ""]
    lines += render_renewal(renew, renewal, today)
    return "\n".join(lines)


def main(argv=None, fetch=http_get, now=None, sleep=time.sleep):
    parser = argparse.ArgumentParser(description="Compare public store records with the manifest.")
    parser.add_argument("--dry-run", action="store_true", help="validate the files only; no network")
    parser.add_argument("--dates", action="store_true", help="only say which records end within the warning days; no network")
    parser.add_argument("--manifest", default=DEFAULT_MANIFEST)
    parser.add_argument("--registry", default=DEFAULT_REGISTRY)
    parser.add_argument("--report", help="also write the full report to this file (outside the public repository)")
    parser.add_argument("--public", action="store_true", help="count what is not right instead of naming it")
    args = parser.parse_args(argv)
    today = istanbul_today(now)
    try:
        with open(args.manifest, encoding="utf-8") as handle:
            manifest = json.load(handle)
        validate_manifest(manifest, today)
        with open(args.registry, encoding="utf-8") as handle:
            registry = json.load(handle)
        targets = with_known(with_sites(build_targets(manifest, registry), manifest), manifest)
        renew = to_renew(manifest, registry, today)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"manifest or registry invalid: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    absent = [t for t in targets if t.kind == "missing"]
    if args.dates:
        first = min(day for _, day in dated_records(manifest, registry))
        summary = "\n".join(["## Records that end soon", "", f"Istanbul date {today.isoformat()}. The first last day is {first}. No store was asked.", "",
                             *(render_renewal(renew, manifest["renewal"], today) or ["Nothing to renew.", ""])])
        print(summary)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as handle:
                handle.write(summary)
        return 1 if renew else 0
    if args.dry_run:
        print(f"manifest ok: {len(targets)} targets, Istanbul date {today.isoformat()}, no network")
        for target in targets:
            print(f"  {target.key}: {target.data if target.kind == 'missing' else expected_text(target)}")
        return 1 if absent else 0
    public = args.public or os.environ.get("GITHUB_ACTIONS") == "true"
    if public and args.report:
        print("--report holds the differences and is not written in public", file=sys.stderr)
        return 2
    global _deadline
    _deadline = time.monotonic() + BUDGET_SECONDS
    rows = run(targets, PoliteReader(fetch, sleep=sleep), today)
    lost = unanswered(targets, rows)
    told = (rows, today, renew, manifest["renewal"], lost)
    summary = render_summary(*told, public=public)
    print(summary)
    step_summary = os.environ.get("GITHUB_STEP_SUMMARY")
    for path, mode, text in ((step_summary, "a", summary), (args.report, "w", render_summary(*told))):
        if path:
            with open(path, mode, encoding="utf-8") as handle:
                handle.write(text)
    if lost or renew or any(VERDICTS[r.code] not in ("right", "known") for r in rows):
        print("Not all right: see the report above", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
