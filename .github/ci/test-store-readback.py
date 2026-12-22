"""WEB-084: offline tests for scripts/release/store-readback.py (fake answers, no network).

Run: python3 -I -B .github/ci/test-store-readback.py   (standard library only)
"""
import importlib.util
import json
import pathlib
import threading
import time
import unittest
import urllib.error
from datetime import date, datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("store_readback", ROOT / "scripts/release/store-readback.py")
sr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sr)

TODAY = date(2026, 12, 14)


def ios(region="us", version="1.2.0", expires="2027-01-17"):
    return {"product": "p", "surface": "ios", "region": region, "url": "https://apps.apple.com/us/app/x/id123",
            "version": version, "source": "s", "verifiedAt": "2026-12-02", "expiresAt": expires}


def web(expires="2027-01-17"):
    return {"product": "p", "surface": "web", "region": None, "url": "https://example.com", "version": None,
            "source": "s", "verifiedAt": "2026-12-02", "expiresAt": expires}


def lookup(version, count=1):
    results = [{"trackName": "X", "version": version}] * count
    return 200, json.dumps({"resultCount": count, "results": results}).encode()


def fake(routes):
    """routes: substring -> (status, body) | Exception. First matching substring wins."""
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
        return sr.check_entry(entry, fake(routes), today)[0]

    def test_ok(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": (200, b""), "lookup": lookup("1.2.0")}), "ok")

    def test_not_found_store_page(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": http_error(404)}), "not_found")

    def test_not_found_web(self):
        self.assertEqual(self.check(web(), {"example.com": http_error(404)}), "not_found")

    def test_no_listing(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": (200, b""), "lookup": lookup("1", count=0)}), "no_listing")

    def test_network_error(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": urllib.error.URLError("down")}), "network_error")
        self.assertEqual(self.check(web(), {"example.com": http_error(500)}), "network_error")
        self.assertEqual(self.check(ios(), {"apps.apple.com": (200, b""), "lookup": TimeoutError()}), "network_error")

    def test_wrong_version(self):
        self.assertEqual(self.check(ios(), {"apps.apple.com": (200, b""), "lookup": lookup("1.3.0")}), "wrong_version")

    def test_stale_record_reads_nothing(self):
        fetch = fake({})
        self.assertEqual(sr.check_entry(ios(expires="2026-12-13"), fetch, TODAY)[0], "stale_record")
        self.assertEqual(fetch.seen, [])

    def test_null_version_is_listing_check_only(self):
        self.assertEqual(self.check(ios(version=None), {"apps.apple.com": (200, b""), "lookup": lookup("9.9")}), "ok")
        self.assertEqual(self.check(web(), {"example.com": (200, b"")}), "ok")


class RegionAndDates(unittest.TestCase):
    def test_region_goes_into_both_urls(self):
        fetch = fake({"apps.apple.com": (200, b""), "lookup": lookup("1.2.0")})
        sr.check_entry(ios(region="tr"), fetch, TODAY)
        self.assertEqual(fetch.seen, ["https://apps.apple.com/tr/app/id123",
                                      "https://itunes.apple.com/lookup?id=123&country=tr"])

    def test_expiry_day_itself_is_fresh(self):
        routes = {"apps.apple.com": (200, b""), "lookup": lookup("1.2.0")}
        self.assertEqual(sr.check_entry(ios(expires="2026-12-14"), fake(routes), TODAY)[0], "ok")

    def test_day_rollover_is_istanbul(self):
        # 21:00 UTC on the 13th is already 00:00 on the 14th in Istanbul (UTC+3); 20:59 UTC is still the 13th.
        self.assertEqual(sr.istanbul_today(datetime(2026, 12, 13, 21, 0, tzinfo=timezone.utc)), date(2026, 12, 14))
        self.assertEqual(sr.istanbul_today(datetime(2026, 12, 13, 20, 59, tzinfo=timezone.utc)), date(2026, 12, 13))

    def test_record_goes_stale_exactly_at_istanbul_midnight(self):
        entry = ios(expires="2026-12-13")
        routes = {"apps.apple.com": (200, b""), "lookup": lookup("1.2.0")}
        before = sr.istanbul_today(datetime(2026, 12, 13, 20, 59, tzinfo=timezone.utc))
        after = sr.istanbul_today(datetime(2026, 12, 13, 21, 0, tzinfo=timezone.utc))
        self.assertEqual(sr.check_entry(entry, fake(routes), before)[0], "ok")
        self.assertEqual(sr.check_entry(entry, fake(routes), after)[0], "stale_record")


class ManifestAndRun(unittest.TestCase):
    def test_real_manifest_is_valid_and_has_no_invented_versions(self):
        entries = sr.validate_manifest(json.loads((ROOT / "scripts/release/store-manifest.json").read_text()))
        self.assertTrue(all(e["region"] in ("us", "tr", "de") for e in entries if e["surface"] != "web"))
        self.assertEqual(sr.main(["--dry-run"]), 0)

    def test_invalid_manifest_rejected(self):
        bad = {"schemaVersion": 1, "entries": [dict(ios(region="fr"))]}
        with self.assertRaises(ValueError):
            sr.validate_manifest(bad)
        dup = {"schemaVersion": 1, "entries": [ios(), ios()]}
        with self.assertRaises(ValueError):
            sr.validate_manifest(dup)

    def test_any_non_ok_fails_run_and_summary_names_result(self):
        rows = sr.run([ios(), web()], fake({"apps.apple.com": (200, b""), "lookup": lookup("1.0.0"),
                                              "example.com": (200, b"")}), TODAY)
        self.assertEqual([r for _, r, _ in rows], ["wrong_version", "ok"])
        self.assertIn("| wrong_version |", sr.render_summary(rows, TODAY))

    def test_main_exit_codes(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "m.json"
            path.write_text(json.dumps({"schemaVersion": 1, "entries": [web()]}))
            now = datetime(2026, 12, 14, 9, 0, tzinfo=timezone.utc)
            self.assertEqual(sr.main(["--manifest", str(path)], fetch=fake({"example.com": (200, b"")}), now=now), 0)
            self.assertEqual(sr.main(["--manifest", str(path)], fetch=fake({"example.com": http_error(404)}), now=now), 1)

    def _http_get_with(self, answers):
        """Run the real http_get against a scripted urlopen; returns (result or error, calls, pauses)."""
        calls, pauses = [], []

        class Reply:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return b"x"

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
                out = sr.http_get("https://example.com/", sleep=pauses.append)
            except Exception as error:
                out = error
        finally:
            sr.urllib.request.urlopen = original
        return out, len(calls), pauses

    def test_transient_failures_are_retried_then_succeed(self):
        for first in (http_error(503), http_error(429), TimeoutError()):
            out, calls, pauses = self._http_get_with([first, "ok"])
            self.assertEqual(out, (200, b"x"))
            self.assertEqual((calls, pauses), (2, [2]))

    def test_retries_are_bounded_and_final_errors_are_not_retried(self):
        out, calls, pauses = self._http_get_with([http_error(500)] * 3)
        self.assertIsInstance(out, urllib.error.HTTPError)
        self.assertEqual((calls, pauses), (3, [2, 6]))
        out, calls, pauses = self._http_get_with([http_error(404)])
        self.assertEqual((calls, pauses), (1, []))

    def test_connection_failure_is_retried(self):
        out, calls, pauses = self._http_get_with([urllib.error.URLError("reset"), "ok"])
        self.assertEqual((out, calls, pauses), ((200, b"x"), 2, [2]))
        out, calls, pauses = self._http_get_with([urllib.error.URLError("down")] * 3)
        self.assertIsInstance(out, urllib.error.URLError)
        self.assertEqual((calls, pauses), (3, [2, 6]))

    def test_dead_store_stays_inside_the_time_budget(self):
        """A store that never answers: every attempt burns its full timeout. The whole run must end within
        BUDGET_SECONDS (well under the 180 s job limit), later calls fail at once, and the rows still render."""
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
            entries = sr.validate_manifest(json.loads((ROOT / "scripts/release/store-manifest.json").read_text()))
            rows = sr.run(entries, fetch, date(2026, 12, 14))
        finally:
            sr.urllib.request.urlopen = original
            sr._deadline = None
        self.assertLessEqual(clock[0], sr.BUDGET_SECONDS)
        self.assertLess(sr.BUDGET_SECONDS, 180)
        self.assertTrue(attempts)
        for t, left in attempts:
            if left >= 20:
                self.assertLessEqual(t, 20)  # budget not limiting: the plain 20 s socket timeout
            else:
                self.assertLessEqual(t, left + 1)  # budget limiting: at most 1 s over what is left
        self.assertEqual(len(rows), len(entries))
        results = {r for _, r, _ in rows}
        self.assertLessEqual(results, {"network_error", "budget_exhausted", "stale_record"})
        self.assertIn("budget_exhausted", results)  # later rows hit the spent budget, not a real timeout
        self.assertIn("| budget_exhausted |", sr.render_summary(rows, date(2026, 12, 14)))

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

        self.assertEqual(sr.check_entry(web(), raiser(spent), TODAY)[0], "budget_exhausted")
        self.assertEqual(sr.check_entry(ios(), raiser(spent), TODAY)[0], "budget_exhausted")
        self.assertEqual(sr.check_entry(web(), raiser(TimeoutError("t")), TODAY), ("network_error", "TimeoutError"))
        self.assertIn("budget_exhausted", sr.RESULTS)
        self.assertFalse(issubclass(sr.BudgetExhausted, TimeoutError))
        rows = [(web(), "budget_exhausted", "run time budget used up")]
        self.assertIn("| budget_exhausted |", sr.render_summary(rows, TODAY))

    def test_spent_budget_fails_the_run_with_exit_code_1(self):
        # exit-code contract unchanged: anything but ok is 1
        import tempfile
        manifest = {"schemaVersion": 1, "entries": [web()]}
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "m.json"
            path.write_text(json.dumps(manifest))
            now = datetime(2026, 12, 14, 9, 0, tzinfo=timezone.utc)
            fetch = lambda url: (_ for _ in ()).throw(sr.BudgetExhausted("x"))
            self.assertEqual(sr.main(["--manifest", str(path)], fetch=fetch, now=now), 1)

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

    def test_workflow_is_manual_only_locked_and_least_privilege(self):
        text = (ROOT / ".github/workflows/store-readback.yml").read_text()
        self.assertIn("workflow_dispatch: {}", text)
        code = "".join(line for line in text.splitlines(True) if not line.startswith("#"))
        self.assertNotIn("schedule", code)  # the schedule waits for its prerequisites (WEB-195)
        self.assertIn("concurrency:\n  group: store-readback\n  cancel-in-progress: false", text)
        self.assertIn("permissions:\n  contents: read", text)
        self.assertIn("timeout-minutes: 3", text)
        self.assertNotIn("secrets.", text)
        self.assertNotIn("pull_request", text)


if __name__ == "__main__":
    unittest.main()
