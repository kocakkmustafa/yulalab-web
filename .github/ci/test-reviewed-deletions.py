"""WEB-091 part 1: reviewed deletions in verify-published-source.py.

A baseline file may be missing only when reviewed-source-changes.json names that exact path with
`deleted: true` (+ reason). No glob, directory or prefix; an unlisted missing file stays red; a
"deleted" path that still exists (file, symlink, directory, tracked by git) is red.

Every case runs the REAL verifier under `python3 -I` against a copy of the checkout.
Run: python3 -I -B .github/ci/test-reviewed-deletions.py   (standard library only)
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VERIFIER = ".github/ci/verify-published-source.py"
RECEIPT = ".github/ci/reviewed-source-changes.json"
CLASS = "CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE"


def clean_env() -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def run(args, cwd):
    return subprocess.run(args, cwd=cwd, text=True, capture_output=True, env=clean_env(), check=False)


def tracked_files() -> list:
    out = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
    return [name.decode() for name in out.split(b"\0") if name]


class ReviewedDeletions(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="reviewed-deletions-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.checkout = self.tmp / "checkout"
        for name in tracked_files():
            target = self.checkout / name
            target.parent.mkdir(parents=True, exist_ok=True)
            if (ROOT / name).is_file():
                shutil.copy2(ROOT / name, target, follow_symlinks=False)
        self.assertEqual(run(["git", "init", "-q"], self.checkout).returncode, 0)
        self.assertEqual(run(["git", "add", "--", "src/app"], self.checkout).returncode, 0)
        self.manifest = json.loads((self.checkout / ".github/ci/published-files.json").read_text())
        self.baseline = {item["path"]: item["sha256"] for item in self.manifest["files"]}
        self.receipt = json.loads((self.checkout / RECEIPT).read_text())
        verifier_text = (self.checkout / VERIFIER).read_text()
        self.in_receipt = {change["path"] for change in self.receipt["changes"]}
        self.verifier_text = verifier_text
        self.victim = self.plain_baseline_file()
        self.unchanged_before = None

    def plain_baseline_file(self, exclude=()) -> str:
        """A plain baseline file the receipt and the verifier's hash maps do not mention."""
        return next(
            path for path in sorted(self.baseline)
            if path not in self.in_receipt and path not in self.verifier_text and "[" not in path
            and path not in exclude and (self.checkout / path).is_file() and not path.startswith(".")
        )

    # -- helpers -------------------------------------------------------------------------------
    def entry(self, path=None, **overrides) -> dict:
        path = self.victim if path is None else path
        value = {
            "path": path,
            "publishedSha256": self.baseline.get(path, "0" * 64),
            "deleted": True,
            "evidenceClass": CLASS,
            "reason": "WEB-091 test: reviewed deletion",
        }
        value.update(overrides)
        return {key: item for key, item in value.items() if item is not ...}

    def write_receipt(self, *extra):
        data = json.loads(json.dumps(self.receipt))
        data["changes"].extend(extra)
        (self.checkout / RECEIPT).write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    def remove(self, path=None):
        (self.checkout / (path or self.victim)).unlink()

    def verify(self):
        return run([sys.executable, "-I", "-B", VERIFIER], self.checkout)

    def assertGreen(self, result=None):
        result = result or self.verify()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def assertRed(self, fragment, result=None):
        result = result or self.verify()
        self.assertNotEqual(result.returncode, 0, "verifier unexpectedly passed")
        self.assertIn(fragment, result.stdout + result.stderr)

    # -- positive ------------------------------------------------------------------------------
    def test_clean_checkout_reports_zero_deletions(self):
        self.assertIn("0 reviewed deletions", self.assertGreen().stdout)

    def test_listed_deletion_of_an_exact_baseline_file_passes(self):
        before = int(self.assertGreen().stdout.split("(")[1].split(" baseline files unchanged")[0])
        self.remove()
        self.write_receipt(self.entry())
        result = self.assertGreen()
        self.assertIn("1 reviewed deletions", result.stdout)
        self.assertIn(f"({before - 1} baseline files unchanged", result.stdout)

    # -- negative: unlisted --------------------------------------------------------------------
    def test_missing_file_without_a_receipt_entry_is_red_as_today(self):
        self.remove()
        self.assertRed(f"missing or symlink source: {self.victim}")

    def test_missing_file_with_an_entry_for_a_different_file_is_red(self):
        other = self.plain_baseline_file(exclude=(self.victim,))
        self.remove()
        self.write_receipt(self.entry(other))  # `other` is listed but still exists: red; the victim is missing and unlisted: red
        self.assertRed("reviewed deletion still present")
        (self.checkout / other).unlink()
        self.write_receipt(self.entry(other))  # now `other` is really gone, but the unlisted victim is still missing
        self.assertRed(f"missing or symlink source: {self.victim}")

    # -- negative: no glob / directory / prefix ------------------------------------------------
    def test_glob_directory_and_prefix_paths_are_refused_even_if_files_are_gone(self):
        head = self.victim.rsplit("/", 1)[0] if "/" in self.victim else self.victim[:3]
        self.remove()  # the file is really gone: only the receipt wording decides
        for bad in (head + "/*", head + "/**", "*", "**", head, head + "/", self.victim[:-2], self.victim + "*",
                    self.victim[:-1] + "?", "src/app/[locale]/*", "src/app"):
            with self.subTest(path=bad):
                self.write_receipt(self.entry(bad, publishedSha256=self.baseline[self.victim]))
                result = self.verify()
                self.assertNotEqual(result.returncode, 0)
                self.assertTrue(
                    "outside the publication baseline" in result.stdout + result.stderr
                    or "unsafe reviewed path" in result.stdout + result.stderr,
                    result.stdout + result.stderr,
                )

    # -- negative: path escape -----------------------------------------------------------------
    def test_path_escapes_are_refused(self):
        for bad in ("../x", "../../etc/passwd", "/etc/passwd", "a/../b", "./" + self.victim, self.victim.replace("/", "//", 1) if "/" in self.victim else "x//y", ""):
            with self.subTest(path=bad):
                self.write_receipt(self.entry(bad))
                self.assertRed("unsafe reviewed path")

    # -- negative: still there -----------------------------------------------------------------
    def test_deleted_but_still_existing_file_is_red(self):
        self.write_receipt(self.entry())
        self.assertRed(f"reviewed deletion still present: {self.victim}")

    def test_deleted_then_re_added_with_other_or_same_bytes_is_red(self):
        self.remove()
        self.write_receipt(self.entry())
        self.assertGreen()
        (self.checkout / self.victim).write_bytes(b"re-added")
        self.assertRed("reviewed deletion still present")
        shutil.copy2(ROOT / self.victim, self.checkout / self.victim)  # the original bytes come back
        self.assertRed("reviewed deletion still present")

    def test_symlinks_count_as_present_even_when_dangling(self):
        self.remove()
        self.write_receipt(self.entry())
        link = self.checkout / self.victim
        os.symlink("/nonexistent-target-for-test", link)
        self.assertRed("reviewed deletion still present")
        link.unlink()
        os.symlink(str(self.checkout / "README.md"), link)
        self.assertRed("reviewed deletion still present")

    def test_a_directory_at_the_path_counts_as_present(self):
        self.remove()
        self.write_receipt(self.entry())
        (self.checkout / self.victim).mkdir()
        self.assertRed("reviewed deletion still present")

    def test_a_deleted_file_still_tracked_by_git_is_red(self):
        self.assertEqual(run(["git", "add", "--", self.victim], self.checkout).returncode, 0)
        self.remove()
        self.write_receipt(self.entry())
        self.assertRed("reviewed deletion still tracked by git")

    def test_bracket_paths_are_literal_file_names_not_globs(self):
        bracket = "src/app/[locale]/[...rest]/page.tsx"  # a real baseline route with glob characters in its name
        self.assertIn(bracket, self.baseline)
        self.assertNotIn(bracket, self.in_receipt)
        self.remove(bracket)
        self.write_receipt(self.entry(bracket))
        # Still tracked in the index (src/app was added): a glob-interpreting `git ls-files` would miss it.
        self.assertRed("reviewed deletion still tracked by git")
        self.assertEqual(run(["git", "rm", "--cached", "-q", "--", bracket], self.checkout).returncode, 0)
        self.assertGreen()

    # -- negative: entry shape -----------------------------------------------------------------
    def test_malformed_deletion_entries_are_red(self):
        self.remove()
        cases = {
            "deleted must be exactly true": self.entry(deleted=False),
            "deleted must be exactly true ": self.entry(deleted="true"),
            "unexpected or missing fields": self.entry(candidateSha256="0" * 64),
            "unexpected or missing fields ": self.entry(extra="x"),
            "published hash mismatch": self.entry(publishedSha256="1" * 64),
            "missing review reason": self.entry(reason="  "),
            "candidate is not publication evidence": self.entry(evidenceClass="PUBLICATION_EVIDENCE"),
        }
        for fragment, entry in cases.items():
            with self.subTest(fragment=fragment):
                self.write_receipt(entry)
                self.assertRed(fragment.strip())

    def test_missing_deletion_fields_are_red(self):
        self.remove()
        for field in ("publishedSha256", "evidenceClass", "reason"):
            with self.subTest(missing=field):
                self.write_receipt(self.entry(**{field: ...}))
                self.assertNotEqual(self.verify().returncode, 0)

    def test_duplicate_entries_for_one_path_are_red(self):
        self.remove()
        self.write_receipt(self.entry(), self.entry())
        self.assertRed("duplicate reviewed path")

    def test_deleting_a_path_outside_the_baseline_is_red(self):
        self.write_receipt(self.entry("src/app/not-in-baseline.ts", publishedSha256="0" * 64))
        self.assertRed("outside the publication baseline")

    def test_expected_reviewed_candidate_paths_cannot_be_deleted(self):
        expected_path = "messages/en.json"  # in the verifier's reviewed hash maps and in the baseline
        self.assertIn(expected_path, self.baseline)
        self.assertIn(expected_path, (self.checkout / VERIFIER).read_text())
        self.remove(expected_path)
        # the existing receipt entry for it must go, else it is a duplicate; either way: red
        data = json.loads(json.dumps(self.receipt))
        data["changes"] = [c for c in data["changes"] if c["path"] != expected_path]
        data["changes"].append(self.entry(expected_path))
        (self.checkout / RECEIPT).write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        self.assertRed("a reviewed candidate path cannot be deleted")

    # -- duplicate JSON keys (json.loads keeps the LAST one, a reader sees the first) ----------
    def write_raw(self, relative, text):
        (self.checkout / relative).write_text(text, encoding="utf-8")

    def test_duplicate_key_inside_a_receipt_entry_is_red(self):
        # B1: the first "path" is the victim, the last one is another baseline file that would be deleted silently
        self.remove()
        other = self.plain_baseline_file(exclude=(self.victim,))
        self.remove(other)
        data = json.loads(json.dumps(self.receipt))
        text = json.dumps(data, indent=2)
        entry_text = json.dumps(self.entry())[:-1] + f', "path": "{other}"}}'
        text = text.rstrip()[:-1].rstrip()
        self.assertTrue(text.endswith("]"))
        text = text[:-1].rstrip() + ", " + entry_text + "]\n}\n"
        self.write_raw(RECEIPT, text)
        self.assertRed("duplicate JSON key: path")

    def test_duplicate_top_level_key_in_the_receipt_is_red(self):
        # B2: a second "changes" list replaces the reviewed one without the first being read
        text = json.dumps(self.receipt, indent=2).rstrip()
        self.assertTrue(text.endswith("}"))
        self.write_raw(RECEIPT, text[:-1].rstrip() + ', "changes": []\n}\n')
        self.assertRed("duplicate JSON key: changes")

    def test_duplicate_key_in_the_publication_manifest_is_red(self):
        manifest_path = ".github/ci/published-files.json"
        text = (self.checkout / manifest_path).read_text().rstrip()
        self.assertTrue(text.endswith("}"))
        self.write_raw(manifest_path, text[:-1].rstrip() + ', "files": []\n}\n')
        self.assertRed("duplicate JSON key: files")

    # -- the verification machinery cannot be deleted by receipt -------------------------------
    def test_verification_machinery_cannot_be_deleted_by_receipt(self):
        # B4 (security tests) and B5 (verify-* scripts, forbidden-patterns): the paths exist in the baseline
        machinery = [
            "scripts/forbidden-patterns.mjs",
            "scripts/verify-claims-local.mjs",
            "scripts/verify-render-mode.mjs",
            "tests/migrations-order-security.test.ts",
        ]
        for path in machinery:
            with self.subTest(path=path):
                self.assertIn(path, self.baseline)
                data = json.loads(json.dumps(self.receipt))
                data["changes"] = [c for c in data["changes"] if c["path"] != path]
                data["changes"].append(self.entry(path))
                (self.checkout / RECEIPT).write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
                self.remove(path)
                self.assertRed("the verification machinery cannot be deleted by receipt")
                shutil.copy2(ROOT / path, self.checkout / path)

    def test_machinery_patterns_ignore_letter_case(self):
        # the exact baseline path is required, so a case variant is red for another reason, never green
        self.write_receipt(self.entry("Scripts/Verify-Claims-Local.mjs", publishedSha256="0" * 64))
        self.assertRed("outside the publication baseline")

    # -- a deletion entry weakens nothing else -------------------------------------------------
    def test_other_baseline_files_are_still_verified_when_a_deletion_is_listed(self):
        self.remove()
        self.write_receipt(self.entry())
        other = self.plain_baseline_file(exclude=(self.victim,))
        with open(self.checkout / other, "ab") as handle:
            handle.write(b"\ntampered\n")
        self.assertRed(f"source hash mismatch: {other}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
