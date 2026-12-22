"""YL-081a: a job that should have written a report turns red when the report is missing or empty.

Three checks, standard library only, run as `python3 -I -B .github/ci/check-reports.py <check> ...`:

  files      --label L PATH...          every PATH (a file, or a glob pattern) must match at least one non-empty file
  unit       --label L REPORT           vitest JSON report: present, parses, at least one test ran
  playwright --label L --expect N DIR PATTERN
                                        exactly N Playwright JSON reports under DIR, each present, non-empty, parses and
                                        holds at least one test (expected + unexpected + flaky + skipped > 0)

The unit and playwright checks also list every file that has skipped, pending or todo tests (name and count) and
write it to $GITHUB_STEP_SUMMARY. They never fail on a skip: the existing gates (production-e2e-gate,
w8-regression-gate, the unit counts) own that rule; this script only makes the skip visible. A missing, empty or
unreadable report is the only failure. Exit 0 = fine, 1 = red, 2 = wrong call.
"""
import glob
import json
import os
import sys
from pathlib import Path


class Red(Exception):
    pass


def read_json(path):
    path = Path(path)
    if not path.is_file():
        raise Red(f"{path}: report is missing")
    body = path.read_text(encoding="utf-8", errors="replace")
    if not body.strip():
        raise Red(f"{path}: report is empty")
    try:
        data = json.loads(body)
    except ValueError as error:
        raise Red(f"{path}: report is not valid JSON ({error})")
    if not isinstance(data, dict):
        raise Red(f"{path}: report is not a JSON object")
    return data


def playwright_skips(report):
    """(tests, {file: skipped count}) from a Playwright JSON report (suites > specs > tests)."""
    total = 0
    skipped = {}

    def visit(suites, inherited):
        nonlocal total
        for suite in suites:
            here = suite.get("file") or inherited
            for spec in suite.get("specs", []):
                name = spec.get("file") or here or "(unknown file)"
                for test in spec.get("tests", []):
                    total += 1
                    if test.get("status") == "skipped":
                        skipped[name] = skipped.get(name, 0) + 1
            visit(suite.get("suites", []), here)

    visit(report.get("suites", []), None)
    return total, skipped


def vitest_skips(report):
    """(tests, {file: skipped+pending+todo count}) from a vitest JSON report."""
    total = 0
    skipped = {}
    for result in report.get("testResults", []):
        name = result.get("name", "(unknown file)")
        for case in result.get("assertionResults", []):
            total += 1
            if case.get("status") in ("skipped", "pending", "todo"):
                skipped[name] = skipped.get(name, 0) + 1
    return total, skipped


def summarize(label, tests, skipped, extra=""):
    count = sum(skipped.values())
    lines = [f"### {label}: {tests} tests{extra}, {count} skipped in {len(skipped)} file(s)"]
    for name, n in sorted(skipped.items()):
        lines.append(f"- skipped: `{name}` x {n}")
    text = "\n".join(lines) + "\n"
    print(text)
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if target:
        with open(target, "a", encoding="utf-8") as out:
            out.write(text + "\n")
    if count:
        print(f"::warning title={label}: skipped tests::{count} skipped in {len(skipped)} file(s)")


def check_files(label, patterns):
    missing = []
    for pattern in patterns:
        found = [Path(p) for p in glob.glob(pattern, recursive=True) if Path(p).is_file()]
        if not any(p.stat().st_size > 0 for p in found):
            missing.append(pattern + (" (only empty files)" if found else " (no file)"))
    if missing:
        raise Red(f"{label}: missing or empty report: " + "; ".join(missing))
    print(f"{label}: all {len(patterns)} report path(s) present and non-empty")


def check_vitest(label, path):
    tests, skipped = vitest_skips(read_json(path))
    if tests <= 0:
        raise Red(f"{label}: {path} holds no test at all")
    summarize(label, tests, skipped)


def check_playwright(label, expect, directory, pattern):
    reports = sorted(Path(directory).rglob(pattern)) if Path(directory).is_dir() else []
    if len(reports) != expect:
        raise Red(f"{label}: expected exactly {expect} report(s) named {pattern} under {directory}, found {len(reports)}")
    tests = 0
    skipped = {}
    for report in reports:
        n, s = playwright_skips(read_json(report))
        if n <= 0:
            raise Red(f"{label}: {report} holds no test at all")
        tests += n
        for name, count in s.items():
            skipped[name] = skipped.get(name, 0) + count
    summarize(label, tests, skipped, f" in {len(reports)} report(s)")


def main(argv):
    if len(argv) < 2 or argv[0] not in ("files", "unit", "playwright") or argv[1] != "--label" or len(argv) < 4:
        print(__doc__, file=sys.stderr)
        return 2
    check, label, rest = argv[0], argv[2], argv[3:]
    try:
        if check == "files" and rest:
            check_files(label, rest)
        elif check == "unit" and len(rest) == 1:
            check_vitest(label, rest[0])
        elif check == "playwright" and len(rest) == 4 and rest[0] == "--expect" and rest[1].isdigit():
            check_playwright(label, int(rest[1]), rest[2], rest[3])
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except Red as red:
        print(f"::error title={label}: report check::{red}")
        print(f"REPORT_CHECK_RED: {red}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
