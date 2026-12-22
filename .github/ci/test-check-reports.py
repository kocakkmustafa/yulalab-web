"""YL-081a: check-reports.py scenarios, plus one mutation per rule (a broken copy of the script must be caught).

Run: python3 -I -B .github/ci/test-check-reports.py   (standard library only; no live request, no build)
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("check-reports.py")


def pw(tests, file="e2e/a.spec.ts"):
    """A Playwright JSON report; tests = list of statuses."""
    return {"suites": [{"file": file, "specs": [{"file": file, "tests": [{"status": s} for s in tests]}], "suites": []}]}


def vt(files):
    """A vitest JSON report; files = {name: [statuses]}."""
    return {"testResults": [{"name": n, "assertionResults": [{"status": s} for s in st]} for n, st in files.items()]}


def run(script, args, cwd, summary=None):
    env = {"GITHUB_STEP_SUMMARY": str(summary)} if summary else {}
    p = subprocess.run([sys.executable, "-I", "-B", str(script), *args], cwd=cwd, env=env, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr


def scenarios(script):
    """(name, expected exit, observed exit) for every rule; a correct script has expected == observed everywhere."""
    out = []
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        def put(name, body):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(body if isinstance(body, str) else json.dumps(body))

        def check(name, expected, args):
            summary = root / "summary.md"
            summary.unlink(missing_ok=True)
            code, text = run(script, args, root, summary)
            out.append((name, expected, code, text, summary.read_text() if summary.exists() else ""))

        put("rep/r1.json", pw(["expected", "skipped", "skipped"], "e2e/x.spec.ts"))
        put("rep/r2.json", pw(["expected"], "e2e/y.spec.ts"))
        put("empty/r1.json", "")
        put("blank/r1.json", "  \n")
        put("bad/r1.json", "{not json")
        put("zero/r1.json", {"suites": []})
        put("one/r1.json", pw(["expected"]))
        put("vt.json", vt({"tests/a.test.ts": ["passed", "pending"], "tests/b.test.ts": ["passed", "todo", "skipped"]}))
        put("vt-zero.json", {"testResults": []})
        put("vt-empty.json", "")
        put("full.txt", "x")
        put("blank.txt", "")

        check("files present", 0, ["files", "--label", "L", "full.txt"])
        check("files glob present", 0, ["files", "--label", "L", "rep/*.json"])
        check("files missing", 1, ["files", "--label", "L", "nope.txt"])
        check("files empty", 1, ["files", "--label", "L", "blank.txt"])
        check("files one of two missing", 1, ["files", "--label", "L", "full.txt", "nope/*.json"])
        check("playwright two reports", 0, ["playwright", "--label", "L", "--expect", "2", "rep", "r*.json"])
        check("playwright too few", 1, ["playwright", "--label", "L", "--expect", "3", "rep", "r*.json"])
        check("playwright too many", 1, ["playwright", "--label", "L", "--expect", "1", "rep", "r*.json"])
        check("playwright no directory", 1, ["playwright", "--label", "L", "--expect", "1", "gone", "r*.json"])
        check("playwright empty file", 1, ["playwright", "--label", "L", "--expect", "1", "empty", "r*.json"])
        check("playwright blank file", 1, ["playwright", "--label", "L", "--expect", "1", "blank", "r*.json"])
        check("playwright invalid json", 1, ["playwright", "--label", "L", "--expect", "1", "bad", "r*.json"])
        check("playwright zero tests", 1, ["playwright", "--label", "L", "--expect", "1", "zero", "r*.json"])
        check("unit ok", 0, ["unit", "--label", "L", "vt.json"])
        check("unit missing", 1, ["unit", "--label", "L", "gone.json"])
        check("unit empty", 1, ["unit", "--label", "L", "vt-empty.json"])
        check("unit zero tests", 1, ["unit", "--label", "L", "vt-zero.json"])
        check("usage", 2, ["playwright", "--label", "L"])
    return out


# The cause each red scenario must name, so that a different failure cannot stand in for the right one.
CAUSE = {
    "files missing": "no file", "files empty": "only empty files", "files one of two missing": "nope/*.json",
    "playwright too few": "found 2", "playwright too many": "found 2", "playwright no directory": "found 0",
    "playwright empty file": "is empty", "playwright blank file": "is empty", "playwright invalid json": "not valid JSON",
    "playwright zero tests": "no test at all", "unit missing": "is missing", "unit empty": "is empty",
    "unit zero tests": "no test at all",
}


def failures(script):
    return [name for name, expected, code, text, _summary in scenarios(script)
            if code != expected or (expected == 1 and CAUSE[name] not in text)]


class CheckReports(unittest.TestCase):
    def test_every_scenario(self):
        self.assertEqual(failures(SCRIPT), [])

    def test_skips_are_named_with_count_in_the_summary(self):
        by_name = {s[0]: s for s in scenarios(SCRIPT)}
        pw_summary = by_name["playwright two reports"][4]
        self.assertIn("`e2e/x.spec.ts` x 2", pw_summary)
        self.assertIn("4 tests in 2 report(s), 2 skipped in 1 file(s)", pw_summary)
        vt_summary = by_name["unit ok"][4]
        self.assertIn("`tests/a.test.ts` x 1", vt_summary)
        self.assertIn("`tests/b.test.ts` x 2", vt_summary)
        self.assertIn("5 tests, 3 skipped in 2 file(s)", vt_summary)

    def test_a_skip_alone_is_never_red(self):
        by_name = {s[0]: s for s in scenarios(SCRIPT)}
        self.assertEqual(by_name["unit ok"][2], 0)
        self.assertEqual(by_name["playwright two reports"][2], 0)

    def test_every_red_names_its_cause(self):
        for name, expected, code, text, _summary in scenarios(SCRIPT):
            if expected == 1:
                self.assertIn("REPORT_CHECK_RED", text, name)
                self.assertIn(CAUSE[name], text, name)


# One mutation per rule: (what is broken, exact source text, replacement). Each mutant must fail at least one scenario.
MUTATIONS = [
    ("missing report accepted", 'if not path.is_file():\n        raise Red(f"{path}: report is missing")', "if False:\n        raise Red('')"),
    ("empty report accepted", 'if not body.strip():\n        raise Red(f"{path}: report is empty")', 'if False:\n        raise Red("")'),
    ("invalid JSON accepted", "except ValueError as error:\n        raise Red", "except ValueError as error:\n        return {}\n        raise Red"),
    ("playwright zero tests accepted", "if n <= 0:", "if False:"),
    ("unit zero tests accepted", "if tests <= 0:", "if False:"),
    ("playwright report count not enforced", "if len(reports) != expect:", "if False:"),
    ("files: empty file accepted", "if not any(p.stat().st_size > 0 for p in found):", "if not found:"),
    ("files: second path not checked", "for pattern in patterns:", "for pattern in patterns[:1]:"),
    ("playwright skips not listed", 'if test.get("status") == "skipped":', "if False:"),
    ("unit pending not listed", 'in ("skipped", "pending", "todo")', 'in ("skipped",)'),
    ("a skip turns red", "    if count:\n        print(", "    if count:\n        raise Red('skip')\n        print("),
]


class Mutations(unittest.TestCase):
    def test_each_mutant_is_caught(self):
        source = SCRIPT.read_text()
        for label, old, new in MUTATIONS:
            with self.subTest(label):
                self.assertEqual(source.count(old), 1, f"mutation anchor not found exactly once: {label}")
                with tempfile.TemporaryDirectory() as tmp:
                    mutant = Path(tmp) / "check-reports.py"
                    mutant.write_text(source.replace(old, new))
                    caught = failures(mutant)
                    if label in ("playwright skips not listed", "unit pending not listed"):
                        # these two only change the summary text, which the dedicated test reads
                        by_name = {s[0]: s for s in scenarios(mutant)}
                        text = by_name["playwright two reports"][4] + by_name["unit ok"][4]
                        self.assertFalse("`e2e/x.spec.ts` x 2" in text and "`tests/a.test.ts` x 1" in text)
                    else:
                        self.assertTrue(caught, f"mutant survived: {label}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
