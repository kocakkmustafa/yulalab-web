"""WEB-084, YL-030: offline tests for scripts/release/store-readback.py (made-up answers in the form of recorded ones).
Nothing leaves this machine; one test asks a server of its own on 127.0.0.1.

Run: python3 -I -B .github/ci/test-store-readback.py   (standard library only)
"""
import contextlib
import copy
import html
import http.client
import http.server
import importlib.util
import io
import json
import os
import pathlib
import re
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
from datetime import date, datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("store_readback", ROOT / "scripts/release/store-readback.py")
sr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sr)

TODAY = date(2026, 12, 14)
DAY = datetime(2026, 12, 22, 9, 0, tzinfo=timezone.utc)  # the day the real files were read


os.environ.pop("GITHUB_ACTIONS", None)  # the tests choose the public mode themselves
os.environ.pop("GITHUB_STEP_SUMMARY", None)
REAL_MANIFEST = json.loads((ROOT / "scripts/release/store-manifest.json").read_text(encoding="utf-8"))
REAL_REGISTRY = json.loads((ROOT / "public/portfolio-registry.json").read_text(encoding="utf-8"))
NAMES = {"6771527233": ("LifeOS: Personal Life Tracker", "1.6.1"), "6771440905": ("Braavolabs", "1.2.0"),
         "6794717868": ("Ostinato: Music Practice", "1.0.2")}


def store_name(app, region):
    name, version = NAMES[app]
    return ("Ostinato: Musik \u00fcben" if (app, region) == ("6794717868", "de") else name), version


def frozen():
    """The real files with the days, names, versions and root language of 2026-12-22, so that a renewal or a new version of an app turns
    no test red. Products, countries and addresses stay the real ones: when they change, the counts below are looked at."""
    manifest, registry = copy.deepcopy(REAL_MANIFEST), copy.deepcopy(REAL_REGISTRY)
    manifest["knownDifferences"] = []  # its own tests bring one: class KnownDifference
    manifest["sites"]["yulalab.com"]["rootLang"] = "tr"  # the site of that day, as `World` answers; both values have their own test
    read = {"source": "read 2026-12-22", "verifiedAt": "2026-12-22", "expiresAt": "2027-02-20"}
    for record in manifest["entries"] + manifest["notPublic"] + registry["storeAddresses"]:
        record.update(read)
    for entry in manifest["entries"]:
        if entry["surface"] == "ios":
            entry["name"], entry["version"] = store_name(re.search(r"/id([0-9]+)", entry["url"]).group(1), entry["region"])
            entry["price"] = 0
    for product in registry["products"]:
        for surface in product["surfaces"]:
            surface.update(read)
        for claim in product["claims"]:
            claim.update(verifiedAt="2026-11-14", expiresAt="2027-01-13")
            claim.pop("presentation", None)
        if "deleteAccountExpiresAt" in product:
            product["deleteAccountExpiresAt"] = "2027-02-20"
    return manifest, registry


MANIFEST, REGISTRY = frozen()
CURRENCY = {"us": "USD", "tr": "TRY", "de": "EUR"}
EXAMPLE = {"finalHost": "example.com", "lang": None, "rootLang": "tr", "title": ""}


def ios(region="us", version="1.2.0", expires="2027-01-17"):
    return {"product": "p", "surface": "ios", "region": region, "url": "https://apps.apple.com/us/app/x/id123",
            "name": "X", "version": version, "price": 0, "currency": CURRENCY.get(region, "USD"),
            "source": "read 2026-12-02", "verifiedAt": "2026-12-02", "expiresAt": expires}


def web(expires="2027-01-17"):
    return {"product": "p", "surface": "web", "region": None, "url": "https://example.com", "name": None, "version": None,
            "price": None, "currency": None, "source": "read 2026-12-02", "verifiedAt": "2026-12-02", "expiresAt": expires}


def manifest_of(*entries):
    return {"schemaVersion": 2, "renewal": {"renewedBy": "keeper", "evidenceFrom": "owner", "warnDays": 7},
            "sites": {"example.com": EXAMPLE}, "pageCounts": {}, "entries": list(entries), "notPublic": []}


def registry_of(*surfaces):
    return {"products": [{"slug": "p", "surfaces": [{"kind": k, "status": "live", "expiresAt": "2027-01-17"} for k in surfaces],
                          "claims": []}], "storeAddresses": []}


def target(entry):
    data = {**entry, "site": EXAMPLE} if entry["surface"] == "web" else entry
    return sr.Target(f"{entry['product']} {entry['surface']} {entry['region'] or '-'}", entry["surface"], data)


def check(entry, fetch, today=TODAY):
    return sr.check_target(target(entry), fetch, today)


def html_page(canonical, lang="tr", title="T", og=None):
    og = f'<meta property="og:title" content="{html.escape(og)}">' if og else ""
    return (f'<!DOCTYPE html><html lang="{lang}" dir="ltr"><head><title>{html.escape(title)}</title>'
            f'<link rel="canonical" href="{canonical}"/>{og}</head><body><p>text</p></body></html>\n').encode()


def store_page(region="us", app="123", name="X"):
    address = f"https://apps.apple.com/{region}/app/some-name/id{app}"
    return 200, html_page(address, "en-GB", f"{name} App - App Store", f"{name} App - App Store"), address


def lookup(version, count=1, region="us", app="123", name="X", price=0.0, **more):
    result = {"trackId": int(app), "trackName": name, "version": version, "price": price, "formattedPrice": "Free",
              "currency": CURRENCY.get(region, "GBP"), "trackViewUrl": f"https://apps.apple.com/{region}/app/some-name/id{app}?uo=4", **more}
    return 200, json.dumps({"resultCount": count, "results": [result] * count}).encode(), "https://itunes.apple.com/lookup"


STORE = store_page()
SITE_PAGE = (200, html_page("https://example.com"), "https://example.com/")


def fake(routes):
    """routes: substring -> (status, body, final address) | Exception. First matching substring wins."""
    seen = []

    def fetch(url):
        seen.append(url)
        for part, answer in routes.items():
            if part in url:
                if isinstance(answer, Exception):
                    raise answer
                return answer
        raise AssertionError(f"unexpected url {url}")
    fetch.seen = seen
    return fetch


def http_error(code):
    return urllib.error.HTTPError("u", code, "x", {}, None)


class Results(unittest.TestCase):
    def check(self, entry, routes, today=TODAY):
        return check(entry, fake(routes), today)[0]

    def test_ok(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": STORE, "lookup": lookup("1.2.0")}), "ok")

    def test_not_found_store_page(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": http_error(404), "lookup": lookup("1.2.0")}), "not_found")

    def test_not_found_web(self):
        self.assertEqual(self.check(web(), {"example.com": http_error(404)}), "not_found")

    def test_no_listing(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": STORE, "lookup": lookup("1", count=0)}), "no_listing")

    def test_network_error(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": urllib.error.URLError("down"), "lookup": lookup("1.2.0")}), "network_error")
        self.assertEqual(self.check(web(), {"example.com": http_error(500)}), "network_error")
        self.assertEqual(self.check(ios(), {"apps.apple.com": STORE, "lookup": TimeoutError()}), "network_error")

    def test_wrong_version(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": STORE, "lookup": lookup("1.3.0")}), "wrong_version")

    def test_stale_record_reads_nothing(self):
        fetch = fake({})
        self.assertEqual(check(ios(expires="2026-12-13"), fetch)[0], "stale_record")
        self.assertEqual(fetch.seen, [])

    def test_a_store_row_without_a_version_is_refused_and_a_web_row_has_none(self):
        with self.assertRaisesRegex(ValueError, "ios needs version"):
            sr.validate_manifest(manifest_of(ios(version=None)))
        self.assertEqual(self.check(web(), {"example.com": SITE_PAGE}), "ok")


class RegionAndDates(unittest.TestCase):
    def test_region_goes_into_both_urls(self):
        fetch = fake({"apps.apple.com": store_page("tr"), "lookup": lookup("1.2.0", region="tr")})
        self.assertEqual(check(ios(region="tr"), fetch)[0], "ok")
        self.assertEqual(fetch.seen, ["https://itunes.apple.com/lookup?id=123&country=tr",
                                      "https://apps.apple.com/tr/app/id123"])

    def test_expiry_day_itself_is_fresh(self):
        routes = {"apps.apple.com": STORE, "lookup": lookup("1.2.0")}
        self.assertEqual(check(ios(expires="2026-12-14"), fake(routes))[0], "ok")

    def test_day_rollover_is_istanbul(self):
        # 21:00 UTC on the 13th is already 00:00 on the 14th in Istanbul (UTC+3); 20:59 UTC is still the 13th.
        self.assertEqual(sr.istanbul_today(datetime(2026, 12, 13, 21, 0, tzinfo=timezone.utc)), date(2026, 12, 14))
        self.assertEqual(sr.istanbul_today(datetime(2026, 12, 13, 20, 59, tzinfo=timezone.utc)), date(2026, 12, 13))

    def test_record_goes_stale_exactly_at_istanbul_midnight(self):
        entry = ios(expires="2026-12-13")
        routes = {"apps.apple.com": STORE, "lookup": lookup("1.2.0")}
        before = sr.istanbul_today(datetime(2026, 12, 13, 20, 59, tzinfo=timezone.utc))
        after = sr.istanbul_today(datetime(2026, 12, 13, 21, 0, tzinfo=timezone.utc))
        self.assertEqual(check(entry, fake(routes), before)[0], "ok")
        self.assertEqual(check(entry, fake(routes), after)[0], "stale_record")


class ManifestAndRun(unittest.TestCase):
    def test_real_manifest_is_valid_and_has_no_invented_versions(self):
        entries = sr.validate_manifest(REAL_MANIFEST)
        last_read = max([r["verifiedAt"] for r in REAL_MANIFEST["entries"] + REAL_MANIFEST["notPublic"]]
                        + [k["addedAt"] for k in REAL_MANIFEST["knownDifferences"]])
        read_day = datetime.fromisoformat(f"{last_read}T09:00:00+00:00")
        self.assertTrue(all(e["region"] in ("us", "tr", "de") for e in entries if e["surface"] != "web"))
        self.assertTrue(all(e["version"] is None for e in entries if e["surface"] == "web"))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sr.main(["--dry-run"], now=read_day), 0)

    def test_invalid_manifest_rejected(self):
        bad = manifest_of(ios(region="fr"))
        with self.assertRaisesRegex(ValueError, "region must be"):
            sr.validate_manifest(bad)
        dup = manifest_of(ios(), ios())
        with self.assertRaisesRegex(ValueError, "duplicate row"):
            sr.validate_manifest(dup)

    def test_any_non_ok_fails_run_and_summary_names_result(self):
        rows = sr.run([target(ios()), target(web())], fake({"apps.apple.com": STORE, "lookup": lookup("1.0.0"),
                                              "example.com": SITE_PAGE}), TODAY)
        self.assertEqual([r.code for r in rows], ["wrong_version", "ok"])
        self.assertIn("| wrong_version |", sr.render_summary(rows, TODAY))

    def _main(self, fetch, now=datetime(2026, 12, 14, 9, 0, tzinfo=timezone.utc)):
        with tempfile.TemporaryDirectory() as tmp:
            argv = []
            for flag, content in {"--manifest": manifest_of(web()), "--registry": registry_of("web")}.items():
                path = pathlib.Path(tmp) / f"{flag[2:]}.json"
                path.write_text(json.dumps(content))
                argv += [flag, str(path)]
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return sr.main(argv, fetch=fetch, now=now, sleep=lambda s: None)

    def test_main_exit_codes(self):
        self.assertEqual(self._main(fake({"example.com": SITE_PAGE})), 0)
        self.assertEqual(self._main(fake({"example.com": http_error(404)})), 1)

    def _http_get_with(self, answers, url="https://example.com/"):
        """Run the real http_get against a scripted urlopen; returns (result or error, calls, pauses)."""
        calls, pauses = [], []

        class Reply:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return b"x"
            def geturl(self): return "https://example.com/"

        def fake_urlopen(request, timeout=0):
            calls.append(1)
            answer = answers[len(calls) - 1]
            if not isinstance(answer, str):
                raise answer
            return Reply()

        original = sr.urllib.request.urlopen
        sr.urllib.request.urlopen = fake_urlopen
        try:
            try:
                out = sr.http_get(url, sleep=pauses.append)
            except Exception as error:
                out = error
        finally:
            sr.urllib.request.urlopen = original
        return out, len(calls), pauses

    def test_transient_failures_are_retried_then_succeed(self):
        for first in (http_error(503), http_error(429), TimeoutError()):
            out, calls, pauses = self._http_get_with([first, "ok"])
            self.assertEqual(out, (200, b"x", "https://example.com/"))
            self.assertEqual((calls, pauses), (2, [2]))

    def test_retries_are_bounded_and_final_errors_are_not_retried(self):
        out, calls, pauses = self._http_get_with([http_error(500)] * 3)
        self.assertIsInstance(out, urllib.error.HTTPError)
        self.assertEqual((calls, pauses), (3, [2, 6]))
        out, calls, pauses = self._http_get_with([http_error(404)])
        self.assertEqual((calls, pauses), (1, []))

    def test_connection_failure_is_retried(self):
        out, calls, pauses = self._http_get_with([urllib.error.URLError("reset"), "ok"])
        self.assertEqual((out, calls, pauses), ((200, b"x", "https://example.com/"), 2, [2]))
        out, calls, pauses = self._http_get_with([urllib.error.URLError("down")] * 3)
        self.assertIsInstance(out, urllib.error.URLError)
        self.assertEqual((calls, pauses), (3, [2, 6]))

    def test_dead_store_stays_inside_the_time_budget(self):
        """A store that never answers: every attempt burns its full timeout. The whole run must end within
        BUDGET_SECONDS (well under the job limit), later calls fail at once, and the rows still render."""
        clock = [0.0]
        attempts = []  # (socket timeout handed to urlopen, budget left when the call started)

        def fake_urlopen(request, timeout=0):
            attempts.append((timeout, sr._deadline - clock[0]))
            # the wall-clock limit (join) ends the wait at the budget; the socket gets 1 s more than that
            clock[0] += min(timeout, sr._deadline - clock[0])
            raise TimeoutError("timed out")

        def fetch(url):
            return sr.http_get(url, sleep=lambda seconds: clock.__setitem__(0, clock[0] + seconds),
                               clock=lambda: clock[0])

        original = sr.urllib.request.urlopen
        sr.urllib.request.urlopen = fake_urlopen
        sr._deadline = clock[0] + sr.BUDGET_SECONDS
        try:
            entries = sr.with_sites(sr.build_targets(MANIFEST, REGISTRY), MANIFEST)
            rows = sr.run(entries, fetch, DAY.date())
        finally:
            sr.urllib.request.urlopen = original
            sr._deadline = None
        self.assertLessEqual(clock[0], sr.BUDGET_SECONDS)
        limit = re.search(r"timeout-minutes: (\d+)", (ROOT / ".github/workflows/store-readback.yml").read_text())
        self.assertLessEqual(sr.BUDGET_SECONDS, int(limit.group(1)) * 60 - 60)  # a minute is left to write the report
        self.assertTrue(attempts)
        for t, left in attempts:
            if left >= 20:
                self.assertLessEqual(t, 20)  # budget not limiting: the plain 20 s socket timeout
            else:
                self.assertLessEqual(t, left + 1)  # budget limiting: at most 1 s over what is left
        self.assertEqual(len(rows), len(entries))
        results = {r.code for r in rows}
        self.assertLessEqual(results, {"network_error", "budget_exhausted", "stale_record"})
        self.assertIn("budget_exhausted", results)  # later rows hit the spent budget, not a real timeout
        self.assertIn("| budget_exhausted |", sr.render_summary(rows, DAY.date()))

    def _timeout_inside_budget(self, advance_to_deadline):
        """http_get under a 10 s budget (so the budget limits the request) against a urlopen that raises
        TimeoutError at once; the fake clock either stays put (a real timeout, budget left) or jumps to
        the deadline (the budget really ran out). Returns (outcome, calls)."""
        clock = [0.0]
        calls = []

        def fake_urlopen(request, timeout=0):
            calls.append(timeout)
            if advance_to_deadline:
                clock[0] = sr._deadline
            raise TimeoutError("timed out")

        original = sr.urllib.request.urlopen
        sr.urllib.request.urlopen = fake_urlopen
        sr._deadline = 10.0
        try:
            try:
                out = sr.http_get("https://example.com/", clock=lambda: clock[0],
                                  sleep=lambda seconds: clock.__setitem__(0, clock[0] + seconds))
            except Exception as error:
                out = error
        finally:
            sr.urllib.request.urlopen = original
            sr._deadline = None
        return out, len(calls)

    def test_timeout_is_budget_exhausted_only_when_the_clock_ran_out(self):
        out, calls = self._timeout_inside_budget(advance_to_deadline=True)
        self.assertIsInstance(out, sr.BudgetExhausted)
        self.assertEqual(calls, 1)
        # a real timeout with budget left is retried as before; the last one is the plain TimeoutError
        out, calls = self._timeout_inside_budget(advance_to_deadline=False)
        self.assertIsInstance(out, TimeoutError)
        self.assertNotIsInstance(out, sr.BudgetExhausted)
        self.assertEqual(calls, 3)

    def test_budget_exhaustion_is_labelled_apart_from_a_real_timeout(self):
        spent = sr.BudgetExhausted("run time budget used up")

        def raiser(error):
            def fetch(url):
                raise error
            return fetch

        self.assertEqual(check(web(), raiser(spent))[0], "budget_exhausted")
        self.assertEqual(check(ios(), raiser(spent))[0], "budget_exhausted")
        self.assertEqual(check(web(), raiser(TimeoutError("t"))), ("network_error", "TimeoutError"))
        self.assertIn("budget_exhausted", sr.RESULTS)
        self.assertFalse(issubclass(sr.BudgetExhausted, TimeoutError))
        rows = sr.run([target(web())], raiser(spent), TODAY)
        self.assertIn("| budget_exhausted |", sr.render_summary(rows, TODAY))

    def test_spent_budget_fails_the_run_with_exit_code_1(self):
        # exit-code contract unchanged: anything but ok is 1
        def fetch(url):
            raise sr.BudgetExhausted("x")
        self.assertEqual(self._main(fetch), 1)

    def _blocking_urlopen(self, block_in):
        """urlopen stand-in that blocks (DNS / connect stand-in or slow body) until released."""
        release = threading.Event()

        class Reply:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self):
                if block_in == "read":
                    release.wait(5)
                return b"x"
            def geturl(self): return "https://example.com/"

        def fake_urlopen(request, timeout=0):
            if block_in == "open":
                release.wait(5)
            return Reply()

        return fake_urlopen, release

    def _timed_get(self, block_in, timeout, budget):
        fake_urlopen, release = self._blocking_urlopen(block_in)
        original = sr.urllib.request.urlopen
        sr.urllib.request.urlopen = fake_urlopen
        sr._deadline = time.monotonic() + budget
        started = time.monotonic()
        try:
            try:
                sr.http_get("https://example.com/", timeout=timeout, sleep=lambda s: None)
                out = None
            except Exception as error:
                out = error
        finally:
            release.set()
            sr.urllib.request.urlopen = original
            sr._deadline = None
        return out, time.monotonic() - started

    def test_budget_covers_total_wall_time_including_connect_and_slow_body(self):
        # the stand-in ignores its socket timeout: only a wall-clock limit can end the wait
        for block_in in ("open", "read"):
            out, took = self._timed_get(block_in, timeout=3, budget=0.2)
            self.assertIsInstance(out, sr.BudgetExhausted, block_in)
            self.assertLess(took, 3, block_in)

    def test_timeout_error_at_the_budget_limit_is_budget_not_network_error(self):
        # urlopen's own timeout fires at exactly the budget-shortened limit and raises before join returns
        for error in (TimeoutError("t"), urllib.error.URLError(TimeoutError("t"))):
            clock = [0.0]

            def fake_urlopen(request, timeout=0, error=error, clock=clock):
                clock[0] = sr._deadline  # the budget really runs out while the request is in flight (WEB-228)
                raise error
            original = sr.urllib.request.urlopen
            sr.urllib.request.urlopen = fake_urlopen
            sr._deadline = 5.0  # left < timeout=20: the budget limits this request
            try:
                with self.assertRaises(sr.BudgetExhausted):
                    sr.http_get("https://example.com/", timeout=20, sleep=lambda s: None, clock=lambda: clock[0])
            finally:
                sr.urllib.request.urlopen = original
                sr._deadline = None
        # without a budget limit the same error stays a plain timeout (network_error)
        sr.urllib.request.urlopen, original = fake_urlopen, sr.urllib.request.urlopen
        try:
            with self.assertRaises(urllib.error.URLError):
                sr.http_get("https://example.com/", timeout=20, sleep=lambda s: None)
        finally:
            sr.urllib.request.urlopen = original

    def test_request_slower_than_its_own_timeout_is_a_real_timeout_not_budget(self):
        for block_in in ("open", "read"):
            out, took = self._timed_get(block_in, timeout=0.1, budget=60)
            self.assertIsInstance(out, TimeoutError, block_in)
            self.assertNotIsInstance(out, sr.BudgetExhausted, block_in)

    def test_workflow_runs_daily_and_by_hand_locked_and_least_privilege(self):
        text = (ROOT / ".github/workflows/store-readback.yml").read_text()
        self.assertIn("workflow_dispatch: {}", text)
        code = "".join(line for line in text.splitlines(True) if not line.lstrip().startswith("#"))
        # Two triggers and no third: once a day (YL-030), and by hand.
        self.assertIn("'on':\n  schedule:\n  - cron: '17 4 * * *'\n  workflow_dispatch: {}\nconcurrency:\n", code)
        self.assertEqual(code.count("cron:"), 1)
        self.assertIn("concurrency:\n  group: store-readback\n  cancel-in-progress: false", text)
        self.assertIn("permissions:\n  contents: read", text)
        self.assertIn("timeout-minutes: 10", text)
        self.assertNotIn("secrets.", text)
        self.assertNotIn("pull_request", text)
        self.assertIn("store-readback.py --public\n", text)  # the log of a public repository names no difference


class World:
    """Every answer of one run as the real servers give them, all right. `change` maps a full address to another answer."""

    def __init__(self, **change):
        self.change, self.seen, self.root = change.get("change", {}), [], change.get("root", "tr")

    def __call__(self, url):
        self.seen.append(url)
        answer = self.change[url] if url in self.change else self.right(url, self.root)
        if isinstance(answer, Exception):
            raise answer
        return answer

    @classmethod
    def right(cls, url, root="tr"):
        parts = urllib.parse.urlsplit(url)
        if parts.hostname == "itunes.apple.com":
            query = dict(urllib.parse.parse_qsl(parts.query))
            name, version = store_name(query["id"], query["country"])
            return lookup(version, region=query["country"], app=query["id"], name=name)
        if parts.hostname == "apps.apple.com":
            region, app = re.fullmatch(r"/([a-z]{2})/app/id([0-9]+)", parts.path).groups()
            return store_page(region, app, store_name(app, region)[0])
        if parts.hostname == "play.google.com":
            raise http_error(404)
        if parts.hostname == "braavolabs.com":
            final = f"https://www.braavolabs.com{parts.path}"
            return 200, html_page(final, "en", "Some page | Braavolabs"), final
        if parts.hostname == "yulalab.com":
            path = "/" + "/".join(p for p in parts.path.split("/") if p and p != root)
            first = path.split("/")[1]
            lang = first if first in ("tr", "en", "ar", "de", "es-419", "fr", "hi", "id", "it", "ja", "ko", "pl", "pt-BR", "zh-Hans") else root
            return 200, html_page(f"https://yulalab.com{path}".rstrip("/"), lang), f"https://yulalab.com{path}"
        raise AssertionError(f"unexpected address {url}")


LOOKUP = "https://itunes.apple.com/lookup?id=6771527233&country=tr"
LIFEOS = {"region": "tr", "app": "6771527233", "name": "LifeOS: Personal Life Tracker"}
PAGE = "https://apps.apple.com/tr/app/id6771527233"
PLAY_ROW = "https://play.google.com/store/apps/details?id=com.mustafakaankocak.lifeos"
PLAY, PLAY_TR = f"{PLAY_ROW}&hl=en&gl=US", f"{PLAY_ROW}&hl=en&gl=TR"
OWN = "https://yulalab.com/en/privacy/lifeos"
OUTSIDE, OUTSIDE_END = "https://braavolabs.com/support", "https://www.braavolabs.com/support"
WHOLE_LOOKUP = lookup("1.6.1", **LIFEOS)[1]

# (what goes wrong, address, answer, target that must say so, code, verdict)
FAULTS = [
    ("another version is live", LOOKUP, lookup("1.6.2", **LIFEOS), "lifeos ios tr", "wrong_version", "wrong"),
    ("the app is gone: empty lookup", LOOKUP, lookup("1.6.1", count=0, **LIFEOS), "lifeos ios tr", "no_listing", "wrong"),
    ("the app is gone: no store page", PAGE, http_error(404), "lifeos ios tr", "not_found", "wrong"),
    ("it costs something now", LOOKUP, lookup("1.6.1", price=49.99, **LIFEOS), "lifeos ios tr", "wrong_price", "wrong"),
    ("it has another name", LOOKUP, lookup("1.6.1", **{**LIFEOS, "name": "LifeOS"}), "lifeos ios tr", "wrong_name", "wrong"),
    ("the page has another name", PAGE, store_page("tr", "6771527233", "Other"), "lifeos ios tr", "wrong_name", "wrong"),
    ("the lookup answers for another country", LOOKUP, lookup("1.6.1", **{**LIFEOS, "region": "us"}), "lifeos ios tr", "wrong_country", "wrong"),
    ("only the address is of another country", LOOKUP, lookup("1.6.1", **LIFEOS, trackViewUrl="https://apps.apple.com/us/app/x/id6771527233"), "lifeos ios tr", "wrong_country", "wrong"),
    ("only the currency is of another country", LOOKUP, lookup("1.6.1", **LIFEOS, currency="USD"), "lifeos ios tr", "wrong_country", "wrong"),
    ("the page is of another country", PAGE, store_page("us", "6771527233", LIFEOS["name"]), "lifeos ios tr", "wrong_country", "wrong"),
    ("the page is of another app", PAGE, store_page("tr", "999", LIFEOS["name"]), "lifeos ios tr", "wrong_page", "wrong"),
    ("the lookup is cut off", LOOKUP, (200, WHOLE_LOOKUP[:80], LOOKUP), "lifeos ios tr", "cut_off", "unread"),
    ("the connection ends in the middle", LOOKUP, http.client.IncompleteRead(b"{", 900), "lifeos ios tr", "cut_off", "unread"),
    ("the store page is cut off", PAGE, (200, store_page("tr", "6771527233", LIFEOS["name"])[1][:-20], PAGE), "lifeos ios tr", "cut_off", "unread"),
    ("the store page is redesigned", PAGE, (200, b"<html lang='tr'><body><div id=app></div></body></html>", PAGE), "lifeos ios tr", "unknown_layout", "unread"),
    ("the lookup has another form", LOOKUP, (200, b'{"apps": [{"title": "LifeOS"}]}', LOOKUP), "lifeos ios tr", "unknown_layout", "unread"),
    ("the lookup names no price", LOOKUP, lookup("1.6.1", **{**LIFEOS, "price": None}), "lifeos ios tr", "unknown_layout", "unread"),
    ("no answer in time", LOOKUP, TimeoutError("t"), "lifeos ios tr", "network_error", "unread"),
    ("the time of the run is over", LOOKUP, sr.BudgetExhausted("over"), "lifeos ios tr", "budget_exhausted", "unread"),
    ("too many requests", PAGE, http_error(429), "lifeos ios tr", "too_many_requests", "unread"),
    ("the store refuses us", PAGE, http_error(403), "lifeos ios tr", "network_error", "unread"),
    ("a public Google Play page in one country only", PLAY_TR, (200, html_page("x", "en", og="LifeOS - Apps on Google Play"), PLAY_TR), "lifeos android -", "now_public", "wrong"),
    ("Google asks for consent first", PLAY, (200, html_page("x", "en", og="Before you continue"), "https://consent.google.com/m?continue=x"), "lifeos android -", "other_host", "unread"),
    ("Google shows a waiting page", PLAY, (200, b"<html><title>Sorry</title></html>", PLAY), "lifeos android -", "unknown_layout", "unread"),
    ("Google Play sends an empty page", PLAY, (200, b"", PLAY), "lifeos android -", "cut_off", "unread"),
    ("Google Play does not answer", PLAY, http_error(503), "lifeos android -", "network_error", "unread"),
    ("Google Play has had enough", PLAY, http_error(429), "lifeos android -", "too_many_requests", "unread"),
    ("a page we gave the store is gone", OWN, http_error(404), f"page {OWN}", "not_found", "wrong"),
    ("it ends at another page", OWN, (200, html_page("https://yulalab.com/en", "en"), "https://yulalab.com/en"), f"page {OWN}", "wrong_page", "wrong"),
    ("only the final address is another one", OWN, (200, html_page(OWN, "en"), "https://yulalab.com/privacy/lifeos"), f"page {OWN}", "wrong_page", "wrong"),
    ("it has another language", OWN, (200, html_page(OWN, "tr"), OWN), f"page {OWN}", "wrong_page", "wrong"),
    ("another page under its address", OWN, (200, html_page("https://yulalab.com/en", "en"), OWN), f"page {OWN}", "wrong_page", "wrong"),
    ("the page is cut off", OWN, (200, html_page(OWN, "en")[:-10], OWN), f"page {OWN}", "cut_off", "unread"),
    ("the page does not say which one it is", OWN, (200, b'<html lang="en"></html>', OWN), f"page {OWN}", "unknown_layout", "unread"),
    ("our server is down", OWN, http_error(500), f"page {OWN}", "network_error", "unread"),
    ("an outside page became somebody else's", OUTSIDE, (200, html_page(OUTSIDE_END, "en", "For sale"), OUTSIDE_END), f"page {OUTSIDE}", "wrong_page", "wrong"),
    ("an outside page shows another page of that site", OUTSIDE, (200, html_page("https://www.braavolabs.com", "en", "Home | Braavolabs"), OUTSIDE_END), f"page {OUTSIDE}", "wrong_page", "wrong"),
    ("a check for robots stands before it", OUTSIDE, (200, b'<html lang="en"><title>Just a moment...</title></html>', OUTSIDE_END), f"page {OUTSIDE}", "unknown_layout", "unread"),
    ("our page ends at a sign-in elsewhere", OWN, (200, html_page("x", "en"), "https://app.example.com/authorize"), f"page {OWN}", "other_host", "unread"),
]


def whole_run(world, now=DAY, manifest=MANIFEST, registry=REGISTRY, argv=()):
    """main() over the real files with made-up answers. Returns (exit code, output, full report or None)."""
    out = io.StringIO()
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for flag, content in (("--manifest", manifest), ("--registry", registry)):
            path = pathlib.Path(tmp) / f"{flag[2:]}.json"
            path.write_text(json.dumps(content), encoding="utf-8")
            files += [flag, str(path)]
        report = pathlib.Path(tmp) / "report.md"
        extra = list(argv) or ["--report", str(report)]
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                code = sr.main(files + extra, fetch=world, now=now, sleep=lambda seconds: None)
        finally:
            sr._deadline = None
        return code, out.getvalue(), report.read_text(encoding="utf-8") if report.exists() else None


def line_of(report, key):
    lines = [line for line in report.splitlines() if line.startswith(f"| {key} |")]
    assert len(lines) == 1, (key, lines)
    return [cell.strip() for cell in lines[0].strip("|").split("|")]


class WholeRun(unittest.TestCase):
    def test_one_run_reads_every_target_of_the_records(self):
        world = World()
        code, _, report = whole_run(world)
        self.assertEqual(code, 0, report)
        self.assertIn("43 targets: 43 right, 0 wrong, 0 could not be read.", report)
        # Counted here by hand from the record, not from the script: 3 products x 3 countries, twice (lookup and page);
        # 3 Google Play addresses in 3 countries; 26 pages of ours and 4 of Braavolabs. The web row is one of the 4 and is not asked twice.
        hosts = [urllib.parse.urlsplit(u).hostname for u in world.seen]
        self.assertEqual({h: hosts.count(h) for h in set(hosts)}, {"itunes.apple.com": 9, "apps.apple.com": 9, "play.google.com": 9,
                                                                    "yulalab.com": 26, "braavolabs.com": 4})
        held = {v["url"] for r in REGISTRY["storeAddresses"] for f in r["languages"].values() for v in f.values() if v["state"] == "set"}
        for address in held:
            self.assertIn(urllib.parse.urljoin("https://yulalab.com", address), world.seen)

    def test_the_record_says_which_language_has_no_prefix_and_the_other_one_is_red(self):
        # The site before YL-LANG has Turkish at the root, the one after it English. One value of the record says which one is live.
        for root, other in (("tr", "en"), ("en", "tr")):
            with self.subTest(root):
                manifest = copy.deepcopy(MANIFEST)
                manifest["sites"]["yulalab.com"]["rootLang"] = root
                self.assertEqual(whole_run(World(root=root), manifest=manifest)[0], 0)
                code, _, report = whole_run(World(root=other), manifest=manifest)
                self.assertNotEqual(code, 0)
                self.assertIn("wrong_page", report)
        for wrong in (None, "de", ""):
            manifest = copy.deepcopy(MANIFEST)
            manifest["sites"]["yulalab.com"]["rootLang"] = wrong
            self.assertEqual(whole_run(World(), manifest=manifest)[0], 2, wrong)

    def test_the_report_says_what_was_expected_what_was_found_and_when(self):
        _, _, report = whole_run(World(change={LOOKUP: lookup("1.6.2", **LIFEOS)}))
        _, verdict, code, expected, found, at = line_of(report, "lifeos ios tr")
        self.assertEqual((verdict, code), ("wrong", "wrong_version"))
        self.assertEqual(expected, "LifeOS: Personal Life Tracker, 1.6.1, 0 TRY, country tr")
        self.assertEqual(found, "LifeOS: Personal Life Tracker, 1.6.2, 0 TRY, country tr")
        self.assertRegex(at, r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")

    def test_every_fault_is_red_once_with_its_own_name_and_only_there(self):
        for what, address, answer, key, code, verdict in FAULTS:
            with self.subTest(what):
                self.assertIsNotNone(World.right(address) if "play" not in address else 404)  # a real address of the run
                exit_code, _, report = whole_run(World(change={address: answer}))
                self.assertEqual(exit_code, 1)
                self.assertEqual(line_of(report, key)[1:3], [verdict, code], report)
                closed = code == "too_many_requests"  # that host is not asked again, so its other targets are unread too
                others = [l for l in report.splitlines() if re.match(r"\| .* \| (wrong|unread) \|", l) and not l.startswith(f"| {key} |")]
                self.assertTrue(all("| too_many_requests |" in l for l in others) if closed else not others, others)

    def test_every_code_of_the_four_verdicts_is_rehearsed(self):
        elsewhere = {"ok", "stale_record", "missing", "reader_fault", "known_difference", "known_gone", "known_late"}  # each has a test of its own
        self.assertEqual({f[4] for f in FAULTS} | elsewhere, set(sr.RESULTS))
        self.assertEqual(set(sr.VERDICTS.values()), {"right", "known", "wrong", "unread"})
        self.assertEqual([c for c, v in sr.VERDICTS.items() if v == "right"], ["ok"])

    def test_nothing_readable_is_never_right(self):
        def dead(url):
            raise urllib.error.URLError("down")
        code, _, report = whole_run(dead)
        self.assertEqual(code, 1)
        self.assertIn("43 targets: 0 right, 0 wrong, 43 could not be read.", report)

    def test_an_empty_200_is_never_right_and_never_wrong_where_it_belongs(self):
        report = whole_run(lambda url: (200, b"", url.replace("//braavolabs", "//www.braavolabs").replace("/tr/", "/")))[2]
        self.assertIn("43 targets: 0 right, 0 wrong, 43 could not be read.", report)

    def test_a_fault_of_the_reader_itself_stops_no_other_target(self):
        code, _, report = whole_run(World(change={OWN: (200, None, OWN)}))
        self.assertEqual(code, 1)
        self.assertEqual(line_of(report, f"page {OWN}")[1:3], ["unread", "reader_fault"])
        self.assertIn("42 right", report)


class MissingTargets(unittest.TestCase):
    def assert_missing(self, manifest, registry, key):
        code, _, report = whole_run(World(), manifest=manifest, registry=registry)
        self.assertEqual(code, 1)
        self.assertEqual(line_of(report, key)[1:3], ["unread", "missing"])

    def test_a_row_taken_out_of_the_manifest_is_red(self):
        for index, entry in enumerate(MANIFEST["entries"]):
            manifest = copy.deepcopy(MANIFEST)
            del manifest["entries"][index]
            self.assert_missing(manifest, REGISTRY, f"{entry['product']} {entry['surface']} {entry['region'] or '-'}")
        for index, record in enumerate(MANIFEST["notPublic"]):
            manifest = copy.deepcopy(MANIFEST)
            del manifest["notPublic"][index]
            self.assert_missing(manifest, REGISTRY, f"{record['product']} android -")

    def test_a_store_read_a_country_or_a_page_taken_out_of_the_registry_is_red(self):
        registry = copy.deepcopy(REGISTRY)
        registry["storeAddresses"] = [r for r in registry["storeAddresses"] if (r["product"], r["store"]) != ("ostinato", "google-play")]
        self.assert_missing(MANIFEST, registry, "ostinato/google-play pages")
        self.assert_missing(MANIFEST, registry, "ostinato android -")
        registry = copy.deepcopy(REGISTRY)
        registry["storeAddresses"][0]["countriesRead"].remove("de")
        self.assert_missing(MANIFEST, registry, "lifeos ios de")
        registry = copy.deepcopy(REGISTRY)
        registry["storeAddresses"][0]["languages"]["en-US"]["privacyPolicy"] = {"state": "empty"}
        self.assert_missing(MANIFEST, registry, "lifeos apple pages")

    def test_a_product_that_goes_live_without_records_is_red(self):
        registry = copy.deepcopy(REGISTRY)
        next(p for p in registry["products"] if p["slug"] == "gravita")["surfaces"] = [{"kind": "ios", "status": "live", "expiresAt": "2027-02-20"}]
        self.assert_missing(MANIFEST, registry, "gravita apple")

    def test_a_half_described_site_is_refused(self):
        manifest = copy.deepcopy(MANIFEST)
        del manifest["sites"]["braavolabs.com"]["lang"]
        code, out, _ = whole_run(World(), manifest=manifest)
        self.assertEqual(code, 2)
        self.assertIn("sites braavolabs.com", out)

    def test_an_anchor_or_a_query_in_a_stored_address_is_no_difference(self):
        page = {"site": MANIFEST["sites"]["yulalab.com"]}
        for tail, final in (("#data", ""), ("#data", "#data"), ("?from=store", "?from=store")):
            answer = (200, html_page(OWN, "en"), OWN + final)
            self.assertEqual(sr._check_page({**page, "url": OWN + tail}, lambda url: answer)[0], "ok")

    def test_a_page_on_a_site_nobody_described_is_red(self):
        manifest = copy.deepcopy(MANIFEST)
        del manifest["sites"]["braavolabs.com"]
        self.assert_missing(manifest, REGISTRY, f"page {OUTSIDE}")

    def test_the_google_play_ids_are_the_ones_of_our_apps(self):
        # A mistyped id would answer 404 for ever and look right.
        self.assertEqual({r["product"]: r["url"].split("id=")[1] for r in REAL_MANIFEST["notPublic"]},
                         {"lifeos": "com.mustafakaankocak.lifeos", "braavolabs": "com.braavolabs.mobile", "ostinato": "com.yulalab.ostinato"})

    def test_a_target_without_a_result_is_named(self):
        targets = sr.build_targets(MANIFEST, REGISTRY)
        rows = sr.run(sr.with_sites(targets, MANIFEST)[:-1], World(), DAY.date())
        self.assertEqual(sr.unanswered(targets, rows), [targets[-1].key])

    def test_a_later_public_play_listing_is_read_as_one(self):
        manifest, registry = copy.deepcopy(MANIFEST), copy.deepcopy(REGISTRY)
        manifest["notPublic"] = [r for r in manifest["notPublic"] if r["product"] != "lifeos"]
        row = next(e for e in manifest["entries"] if e["product"] == "lifeos" and e["region"] == "tr")
        manifest["entries"].append({**row, "surface": "android", "url": PLAY_ROW, "version": None, "price": None, "currency": None})
        next(s for p in registry["products"] if p["slug"] == "lifeos" for s in p["surfaces"] if s["kind"] == "android")["status"] = "live"
        address = PLAY_TR
        for name, body, expected in (("right", html_page("x", "en", og=f"{row['name']} - Apps on Google Play"), "ok"),
                                     ("wrong", html_page("x", "en", og="Other - Apps on Google Play"), "wrong_name"),
                                     ("unread", b"<html></html>", "unknown_layout")):
            _, _, report = whole_run(World(change={address: (200, body, address)}), manifest=manifest, registry=registry)
            self.assertEqual(line_of(report, "lifeos android tr")[1:3], [name, expected])


class Renewal(unittest.TestCase):
    def run_on(self, day, **more):
        return whole_run(World(), now=datetime(*day, 9, 0, tzinfo=timezone.utc), **more)

    def test_red_seven_days_before_the_first_record_ends_with_the_role_that_renews(self):
        self.assertEqual(self.run_on((2027, 1, 5))[0], 0)
        code, _, report = self.run_on((2027, 1, 6))  # the first claims end on 13 January
        self.assertEqual(code, 1)
        self.assertIn("43 right, 0 wrong, 0 could not be read", report)  # the reading itself is right
        claims = sum(len(p["claims"]) for p in REGISTRY["products"])
        self.assertGreater(claims, 0)
        self.assertIn(f"### To renew ({claims})", report)
        self.assertIn("- 2027-01-13: claim lifeos-on-device-encryption (registry)", report)
        self.assertIn("checked and entered by Yulalab Orchestration", report)

    def test_the_look_at_the_dates_alone_is_red_from_the_same_day_and_asks_nobody(self):
        def dates(*day, **files):
            def nobody(url, *_):
                raise AssertionError(f"asked {url}")
            with tempfile.TemporaryDirectory() as folder:
                args = ["--dates"]
                for name, content in {"manifest": MANIFEST, "registry": REGISTRY, **files}.items():
                    path = pathlib.Path(folder) / f"{name}.json"
                    path.write_text(json.dumps(content), encoding="utf-8")
                    args += [f"--{name}", str(path)]
                out = io.StringIO()
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                    code = sr.main(args, fetch=nobody, now=datetime(*day, 9, 0, tzinfo=timezone.utc))
                return code, out.getvalue()
        code, out = dates(2027, 1, 5)
        self.assertEqual((code, "The first last day is 2027-01-13." in out, "Nothing to renew." in out), (0, True, True))
        for day in ((2027, 1, 6), (2027, 1, 13), (2027, 1, 14), (2027, 2, 13)):
            code, out = dates(*day)
            self.assertEqual(code, 1, day)
            full = self.run_on(day)[2]
            self.assertEqual(out[out.index("### To renew"):].strip(), full[full.index("### To renew"):].strip())  # the same list
        renewed = copy.deepcopy(REGISTRY)
        for product in renewed["products"]:
            for claim in product["claims"]:
                claim["expiresAt"] = "2027-03-01"
        self.assertEqual(dates(2027, 1, 6, registry=renewed)[0], 0)
        broken = copy.deepcopy(REGISTRY)
        broken["products"][0]["claims"][0]["expiresAt"] = "soon"
        self.assertEqual(dates(2027, 1, 5, registry=broken)[0], 2)  # a day that cannot be read is no green

    def test_a_store_record_is_named_before_it_ends_and_not_read_after(self):
        self.assertIn("- 2027-02-20: lifeos ios tr (manifest)\n", self.run_on((2027, 2, 13))[2])
        code, _, report = self.run_on((2027, 2, 21))
        self.assertEqual(code, 1)
        self.assertIn("(ended)", report)
        self.assertEqual(line_of(report, "lifeos ios tr")[1:3], ["unread", "stale_record"])
        self.assertEqual(line_of(report, "lifeos android -")[1:3], ["unread", "stale_record"])

    def test_a_claim_left_to_lapse_and_withheld_asks_for_nothing(self):
        registry = copy.deepcopy(REGISTRY)
        for product in registry["products"]:
            for claim in product["claims"]:
                claim["presentation"] = "withheld"
        self.assertEqual(self.run_on((2027, 1, 9), registry=registry)[0], 0)

    def refused(self, reason, **change):
        for part in ("entries", "notPublic"):
            manifest = copy.deepcopy(MANIFEST)
            manifest[part][1].update(change)
            code, out, report = whole_run(World(), now=datetime(2027, 2, 1, 9, 0, tzinfo=timezone.utc), manifest=manifest)
            self.assertEqual((code, report), (2, None))
            self.assertIn(reason, out)

    def test_a_date_alone_is_refused(self):
        self.refused("expiresAt was moved without a new read", expiresAt="2027-04-20")
        self.refused("a date alone is no evidence", verifiedAt="2027-01-20", expiresAt="2027-03-20")
        self.refused("in the future", verifiedAt="2027-02-10", expiresAt="2027-03-20", source="read 2027-02-10")

    def test_the_files_name_a_role_and_no_address(self):
        self.assertNotIn("@", json.dumps(REAL_MANIFEST))
        manifest = manifest_of(web())
        manifest["renewal"]["renewedBy"] = "someone@example.com"
        with self.assertRaisesRegex(ValueError, "a role, never an address"):
            sr.validate_manifest(manifest)


class KnownDifference(unittest.TestCase):
    """One value of one field of one App Store row, until a last day. Everything else stays as strict as without it."""

    LOOKUP = "https://itunes.apple.com/lookup?id=6771527233&country=de"
    PAGE = "https://apps.apple.com/de/app/id6771527233"
    TODAY = "LifeOS: Another Language"
    ENTRY = {"store": "apple", "product": "lifeos", "region": "de", "language": "de", "field": "name", "standsToday": TODAY,
             "wanted": "LifeOS: Personal Life Tracker", "reason": "The page shows another language.", "addedAt": "2026-12-22", "lastDay": "2027-01-04"}

    def world(self, name=TODAY, page=None, version="1.6.1"):
        return World(change={self.LOOKUP: lookup(version, region="de", app="6771527233", name=name),
                             self.PAGE: store_page("de", "6771527233", page or name)})

    def read(self, world, entry=None, day=DAY, public=False, **change):
        manifest = copy.deepcopy(MANIFEST)
        manifest["knownDifferences"] = [{**(entry or self.ENTRY), **change}]
        return whole_run(world, argv=["--public"] if public else [], manifest=manifest, now=day)

    def code_of(self, out):
        return line_of(out, "lifeos ios de")[1:3]

    def test_the_known_value_is_green_and_counted_apart_never_as_right(self):
        for public in (False, True):
            code, out, _ = self.read(self.world(), public=public)
            self.assertEqual(code, 0)
            self.assertIn("43 targets: 42 right, 1 known difference, 0 wrong, 0 could not be read.", out)
            self.assertNotIn("43 right", out)
            self.assertEqual(self.code_of(out), ["known", "known_difference"])
            self.assertIn("known until 2027-01-04: The page shows another language.", out)

    def test_without_the_entry_the_same_answer_is_red(self):
        code, out, _ = whole_run(self.world())
        self.assertEqual((code, self.code_of(out)), (1, ["wrong", "wrong_name"]))

    def test_any_other_value_in_the_same_field_is_red(self):
        for world in (self.world("LifeOS: A Third Name"), self.world(self.TODAY + " Plus"), self.world(self.TODAY, page=self.TODAY + " Plus"),
                      self.world(self.TODAY, page="LifeOS: A Third Name"),
                      self.world(self.TODAY, page="LifeOS: Personal Life Tracker"), self.world("LifeOS: Personal Life Tracker", page=self.TODAY)):
            code, out, _ = self.read(world)
            self.assertEqual((code, self.code_of(out)), (1, ["wrong", "wrong_name"]))

    def test_a_known_value_that_begins_the_wanted_one_does_not_hide_it_on_the_page(self):
        code, out, _ = self.read(self.world("LifeOS", page="LifeOS: Personal Life Tracker"), standsToday="LifeOS")
        self.assertEqual((code, self.code_of(out)), (1, ["wrong", "wrong_name"]))
        self.assertEqual(self.read(self.world("LifeOS"), standsToday="LifeOS")[0], 0)

    def test_the_endings_of_the_store_behind_the_known_name(self):
        for title, code in ((self.TODAY, 0), (self.TODAY + " App – App Store", 0), (self.TODAY + " on the App Store", 0), (self.TODAY + " im App Store", 0),
                            (self.TODAY + "\u2011App\u00a0– App\u00a0Store", 0), (self.TODAY + "\u2011Apps – App Store", 1), (self.TODAY + "\u2011Pro\u2011App – App Store", 1),
                            (self.TODAY + " Pro on the App Store", 1), (self.TODAY + "s App - App Store", 1), (self.TODAY + " App - App Store Pro", 1)):
            world = self.world()
            world.change[self.PAGE] = (200, html_page("https://apps.apple.com/de/app/some-name/id6771527233", "en-GB", title, title), self.PAGE)
            with self.subTest(title):
                self.assertEqual(self.read(world)[0], code)

    def test_a_version_and_a_price_can_be_known_too(self):
        right = "LifeOS: Personal Life Tracker"
        version = {"field": "version", "standsToday": "1.6.0", "wanted": "1.6.1"}
        self.assertEqual(self.read(self.world(right, version="1.6.0"), **version)[0], 0)
        self.assertEqual(self.read(self.world(right, version="1.5.9"), **version)[0], 1)
        price = {"field": "price", "standsToday": 4.99, "wanted": 0}
        for asked, code in ((4.99, 0), (5.99, 1)):
            world = self.world(right)
            world.change[self.LOOKUP] = lookup("1.6.1", region="de", app="6771527233", name=right, price=asked)
            self.assertEqual(self.read(world, **price)[0], code)
        self.assertEqual(self.read(self.world(right), **{**price, "standsToday": True})[0], 2)

    def test_a_red_public_run_does_not_say_whether_the_known_row_is_the_faulty_one(self):
        other = self.world()
        other.change[LOOKUP] = lookup("1.6.2", **LIFEOS)
        told = [self.read(world, public=True)[1] for world in (self.world(version="1.6.2"), other)]
        for out in told:
            self.assertIn("43 targets: 42 right or known, 1 wrong, 0 could not be read.", out)
        self.assertEqual(*(out[out.index("## Store readback"):] for out in told))

    def test_every_other_field_and_every_other_row_is_compared_as_before(self):
        code, out, _ = self.read(self.world(version="1.6.2"))
        self.assertEqual((code, self.code_of(out)), (1, ["wrong", "wrong_version"]))
        self.assertEqual(self.code_of(self.read(self.world("LifeOS: Personal Life Tracker", version="1.6.2"))[1]), ["wrong", "wrong_version"])
        world = self.world()
        world.change[self.PAGE] = http_error(503)
        self.assertEqual(self.code_of(self.read(world)[1]), ["unread", "network_error"])
        world = self.world()
        world.change[LOOKUP] = lookup("1.6.1", region="tr", app="6771527233", name=self.TODAY)
        code, out, _ = self.read(world)
        self.assertEqual((code, line_of(out, "lifeos ios tr")[1:3]), (1, ["wrong", "wrong_name"]))
        self.assertIn("41 right, 1 known difference, 1 wrong", out)

    def test_the_wanted_value_is_red_until_the_entry_is_taken_out(self):
        for public in (False, True):
            code, out, _ = self.read(World(), public=public)
            self.assertEqual(code, 1)
            self.assertIn("lifeos ios de: the wanted value is there; take the entry out", out)
            self.assertNotIn("43 right", out)
        self.assertEqual(self.code_of(self.read(World())[1]), ["wrong", "known_gone"])

    def test_the_last_day_still_counts_and_the_day_after_is_red(self):
        self.assertEqual(self.read(self.world(), day=datetime(2027, 1, 4, 9, 0, tzinfo=timezone.utc))[0], 0)
        code, out, _ = self.read(self.world(), day=datetime(2027, 1, 5, 9, 0, tzinfo=timezone.utc))
        self.assertEqual((code, self.code_of(out)), (1, ["wrong", "known_late"]))
        self.assertIn("lifeos ios de: the last day is over", out)

    def test_a_faulty_entry_stops_the_run_before_anything_is_read(self):
        faults = {
            "names no field": [{"product": "nobody"}, {"region": "fr"}, {"store": "google-play"}, {"language": "tr"}, {"field": "currency"}],
            "not a YYYY-MM-DD date": [{"lastDay": None}, {"lastDay": ""}, {"addedAt": None}],
            "lastDay must be 1 to 60 days": [{"lastDay": "2027-02-21"}, {"lastDay": "2026-12-22"}],
            "in the future": [{"addedAt": "2026-12-23"}],
            "wanted is not what the row expects": [{"wanted": "LifeOS"}],
            "another value of the same kind": [{"standsToday": ""}, {"standsToday": "LifeOS: Personal Life Tracker"}, {"standsToday": None}],
            "a reason in words": [{"reason": " "}, {"reason": "ask a@example.com"}],
        }
        for text, changes in faults.items():
            for change in changes:
                with self.subTest(text, change=change):
                    world = self.world()
                    code, err, _ = self.read(world, **change)
                    self.assertEqual((code, world.seen), (2, []))
                    self.assertIn(text, err)
        for entry in ({k: v for k, v in self.ENTRY.items() if k != "lastDay"}, {**self.ENTRY, "more": 1}):
            self.assertIn("keys must be exactly", self.read(self.world(), entry=entry)[1])
        twice = {**MANIFEST, "knownDifferences": [self.ENTRY, self.ENTRY]}
        self.assertIn("one known difference per row", whole_run(self.world(), manifest=twice)[1])
        self.assertIn("must be a list", whole_run(self.world(), manifest={**MANIFEST, "knownDifferences": {}})[1])


class PublicLog(unittest.TestCase):
    def test_no_fault_of_the_rehearsal_is_named(self):
        for what, address, answer, key, code, verdict in FAULTS:
            with self.subTest(what):
                exit_code, out, _ = whole_run(World(change={address: answer}), argv=["--public"])
                self.assertEqual(exit_code, 1)
                self.assertRegex(out, r"43 targets: [0-9]+ right, " + ("1 wrong, 0" if verdict == "wrong" else "0 wrong, [1-9]"))
                for private in ("lifeos", "LifeOS", "braavolabs", "yulalab.com", "example.com", "| "):
                    self.assertNotIn(private, out)
                self.assertEqual(f"Not read: {code} " in out, verdict == "unread")  # a total, no target
                if verdict == "wrong":
                    self.assertNotIn(code, out)

    def test_github_is_always_public_and_never_writes_the_full_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            summary = pathlib.Path(tmp) / "summary.md"
            os.environ.update(GITHUB_ACTIONS="true", GITHUB_STEP_SUMMARY=str(summary))
            try:
                code, out, _ = whole_run(World(change={LOOKUP: lookup("1.6.2", **LIFEOS)}), argv=["--dry-run"])
                self.assertEqual(code, 0)
                world = World(change={LOOKUP: lookup("1.6.2", **LIFEOS)})
                self.assertEqual(whole_run(world)[0], 2)  # with --report
                self.assertEqual(world.seen, [])
                self.assertEqual(whole_run(world, argv=["--public"])[0], 1)
                self.assertIn("1 wrong", summary.read_text())
                self.assertNotIn("1.6.2", summary.read_text())
            finally:
                del os.environ["GITHUB_ACTIONS"], os.environ["GITHUB_STEP_SUMMARY"]

    def test_only_a_run_with_everything_right_is_told_in_full(self):
        self.assertEqual(line_of(whole_run(World(), argv=["--public"])[1], "lifeos ios tr")[1], "right")


class PoliteReading(unittest.TestCase):
    def reader(self, world):
        clock, asked = [0.0], []

        def fetch(url):
            asked.append((urllib.parse.urlsplit(url).hostname, clock[0]))
            clock[0] += 0.1
            return world(url)
        return sr.PoliteReader(fetch, sleep=lambda s: clock.__setitem__(0, clock[0] + s), clock=lambda: clock[0]), asked, clock

    def test_pauses_between_two_requests_to_one_host_and_the_whole_run_fits_its_time(self):
        reader, asked, clock = self.reader(World())
        rows = sr.run(sr.with_sites(sr.build_targets(MANIFEST, REGISTRY), MANIFEST), reader, DAY.date())
        self.assertEqual({r.code for r in rows}, {"ok"})
        for host in {h for h, _ in asked}:
            times = [t for h, t in asked if h == host]
            least = 4 if host == "itunes.apple.com" else 2
            self.assertTrue(all(b - a >= least for a, b in zip(times, times[1:])), host)
        self.assertLess(clock[0], sr.BUDGET_SECONDS / 2)

    def test_a_dead_network_ends_the_run_at_its_time_limit_pauses_included(self):
        clock = [0.0]

        def wait(seconds):
            clock[0] += seconds

        def fake_urlopen(request, timeout=0):
            clock[0] += min(timeout, sr._deadline - clock[0])
            raise TimeoutError("timed out")
        original = sr.urllib.request.urlopen
        sr.urllib.request.urlopen, sr._deadline = fake_urlopen, float(sr.BUDGET_SECONDS)
        try:
            reader = sr.PoliteReader(lambda url: sr.http_get(url, sleep=wait, clock=lambda: clock[0]), sleep=wait, clock=lambda: clock[0])
            rows = sr.run(sr.with_sites(sr.build_targets(MANIFEST, REGISTRY), MANIFEST), reader, DAY.date())
        finally:
            sr.urllib.request.urlopen, sr._deadline = original, None
        self.assertLessEqual(clock[0], sr.BUDGET_SECONDS)
        self.assertEqual({sr.VERDICTS[r.code] for r in rows}, {"unread"})

    def test_a_server_error_with_a_long_wait_closes_the_host_too(self):
        refusal = urllib.error.HTTPError("u", 503, "x", {"Retry-After": "3600"}, None)
        reader, asked, _ = self.reader(World(change={LOOKUP: refusal}))
        with self.assertRaises(urllib.error.HTTPError):
            reader(LOOKUP)
        with self.assertRaises(sr.TooManyRequests):
            reader(LOOKUP.replace("=tr", "=us"))
        self.assertEqual(len(asked), 1)

    def test_a_host_that_says_stop_is_not_asked_again(self):
        reader, asked, _ = self.reader(World(change={LOOKUP: http_error(429)}))
        with self.assertRaises(urllib.error.HTTPError):
            reader(LOOKUP)
        with self.assertRaises(sr.TooManyRequests):
            reader(LOOKUP.replace("=tr", "=us"))
        self.assertEqual(len(asked), 1)
        self.assertEqual(reader(PAGE)[0], 200)  # another host is still asked

    def test_retry_after_is_kept_and_a_long_one_ends_the_attempts(self):
        def refusal(seconds):
            return urllib.error.HTTPError("u", 429, "x", {"Retry-After": seconds}, None)
        out, calls, pauses = ManifestAndRun()._http_get_with([refusal("20"), "ok"])
        self.assertEqual((out[0], calls, pauses), (200, 2, [20]))
        for long in ("3600", "Wed, 23 Dec 2026 07:28:00 GMT"):
            out, calls, pauses = ManifestAndRun()._http_get_with([refusal(long)])
            self.assertIsInstance(out, urllib.error.HTTPError)
            self.assertEqual((calls, pauses), (1, []))

    def test_a_retry_keeps_the_gap_of_its_host(self):
        _, calls, pauses = ManifestAndRun()._http_get_with([http_error(503), "ok"], LOOKUP)
        self.assertEqual((calls, pauses), (2, [sr.HOST_GAPS["itunes.apple.com"]]))

    def test_no_pause_that_is_longer_than_the_time_left(self):
        refusal = urllib.error.HTTPError("u", 429, "x", {"Retry-After": "20"}, None)
        sr._deadline = time.monotonic() + 10
        try:
            out, calls, pauses = ManifestAndRun()._http_get_with([refusal, "ok"])
        finally:
            sr._deadline = None
        self.assertIs(out, refusal)
        self.assertEqual((calls, pauses), (1, []))

    def test_over_a_real_connection_generic_name_no_contact_and_a_cut_answer_is_no_answer(self):
        seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append(dict(self.headers))
                if self.path == "/old":
                    self.send_response(307)
                    self.send_header("Location", "/new")
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", "5" if self.path == "/new" else "500")
                self.end_headers()
                self.wfile.write(b"whole")

            def log_message(self, *args):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            self.assertEqual(sr.http_get(f"{base}/old"), (200, b"whole", f"{base}/new"))
            code, _ = sr._get(lambda url: sr.http_get(url, sleep=lambda s: None), f"{base}/cut")
            self.assertEqual(code, "cut_off")
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual({h["User-Agent"] for h in seen}, {"store-readback/2.0"})
        self.assertFalse({"From", "Cookie", "Authorization", "Referer"} & {k for h in seen for k in h})


if __name__ == "__main__":
    unittest.main()
