"""WEB-091 part 1: reviewed deletions (receipt parts) in verify-published-source.py and refresh-pins.py.

A baseline file may be missing only when a reviewed part `.github/ci/reviewed/p-<encoded-path>.json` with
`deleted: true` (+ reason, no candidateSha256) names that exact path. No glob, directory or prefix; an
unlisted missing file stays red; a "deleted" path that still exists (file, symlink, directory, tracked by
git) is red; the verification machinery and the verifier's approved-hash paths cannot be deleted.

WEB-105 (class ShadowModules): no tracked module name may be spelled by two files (X.ts+X.tsx, X.tsx+X.js,
X.tsx+X/index.tsx ...): the cases stage a whole checkout, add one shadow file and require red.

Every verifier case runs the REAL verifier under `python3 -I` against a copy of the checkout; every
refresh-pins case runs the REAL script against a throw-away git repository built from the checkout.
Run: python3 -I -B .github/ci/test-reviewed-deletions.py   (standard library only)
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
VERIFIER = ".github/ci/verify-published-source.py"
REFRESH = ".github/ci/refresh-pins.py"
PARTS = ".github/ci/reviewed"
CLASS = "CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE"
DELETION_ORDER = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                  "deleted", "evidenceClass", "reason")


def clean_env() -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def run(args, cwd):
    return subprocess.run(args, cwd=cwd, text=True, capture_output=True, env=clean_env(), check=False)


def tracked_files() -> list:
    out = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
    return [name.decode() for name in out.split(b"\0") if name]


def part_name(path: str) -> str:
    return "p-" + quote(path, safe="") + ".json"


def canonical(entry: dict) -> bytes:
    """Canonical deletion-part bytes; keys outside the canonical set (malformed cases) go last."""
    ordered = {key: entry[key] for key in DELETION_ORDER if key in entry}
    ordered.update({key: value for key, value in entry.items() if key not in ordered})
    return (json.dumps(ordered, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


class Checkout(unittest.TestCase):
    """A throw-away copy of the tracked tree with its own git index (src/app, parts and the pin are staged)."""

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
        self.assertEqual(
            run(["git", "add", "--", "src/app", PARTS, ".github/ci/tree-pin.txt"], self.checkout).returncode, 0)
        self.manifest = json.loads((self.checkout / ".github/ci/published-files.json").read_text())
        self.baseline = {item["path"]: item["sha256"] for item in self.manifest["files"]}
        self.parts = {}
        for entry in sorted((self.checkout / PARTS).iterdir()):
            part = json.loads(entry.read_text(encoding="utf-8"))
            self.parts[part["path"]] = part
        self.in_receipt = set(self.parts)
        # WEB-091 p2: the real tree may already carry reviewed deletions; counts below are relative to this baseline.
        self.existing_deletions = sum(1 for part in self.parts.values() if part.get("deleted") is True)
        self.verifier_text = (self.checkout / VERIFIER).read_text()
        self.victim = self.plain_baseline_file()
        self.extra_parts = []  # part files this test added (reset between sub-cases)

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
            "schemaVersion": 1,
            "publicationBaselineManifestSha256": self.manifest["publishedSourceManifestSha256"],
            "path": path,
            "publishedSha256": self.baseline.get(path, "0" * 64),
            "deleted": True,
            "evidenceClass": CLASS,
            "reason": "WEB-091 test: reviewed deletion",
        }
        value.update(overrides)
        return {key: item for key, item in value.items() if item is not ...}

    def drop_extra_parts(self):
        for name in self.extra_parts:
            run(["git", "rm", "--cached", "-q", "--ignore-unmatch", "--", f"{PARTS}/{name}"], self.checkout)
            (self.checkout / PARTS / name).unlink(missing_ok=True)
        self.extra_parts = []

    def write_parts(self, *entries, track=True, raw=None, name=None):
        """Replace the extra parts by `entries` (canonical bytes) or one `raw` text under `name`."""
        self.drop_extra_parts()
        for entry in entries:
            file_name = name or part_name(entry["path"])
            data = raw if raw is not None else canonical(entry)
            (self.checkout / PARTS / file_name).write_bytes(data if isinstance(data, bytes) else data.encode())
            self.extra_parts.append(file_name)
            if track:
                self.assertEqual(run(["git", "add", "--", f"{PARTS}/{file_name}"], self.checkout).returncode, 0)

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


class ReviewedDeletions(Checkout):
    # -- positive ------------------------------------------------------------------------------
    def test_clean_checkout_reports_zero_deletions(self):
        self.assertIn(f"{self.existing_deletions} reviewed deletions", self.assertGreen().stdout)

    def test_listed_deletion_of_an_exact_baseline_file_passes(self):
        before = int(self.assertGreen().stdout.split("(")[1].split(" baseline files unchanged")[0])
        self.remove()
        self.write_parts(self.entry())
        result = self.assertGreen()
        self.assertIn(f"{self.existing_deletions + 1} reviewed deletions", result.stdout)
        self.assertIn(f"({before - 1} baseline files unchanged", result.stdout)

    # -- negative: unlisted --------------------------------------------------------------------
    def test_missing_file_without_a_receipt_part_is_red_as_today(self):
        self.remove()
        self.assertRed(f"missing or symlink source: {self.victim}")

    def test_missing_file_with_a_part_for_a_different_file_is_red(self):
        other = self.plain_baseline_file(exclude=(self.victim,))
        self.remove()
        self.write_parts(self.entry(other))  # `other` is listed but still exists: red; the victim is missing and unlisted
        self.assertRed("reviewed deletion still present")
        (self.checkout / other).unlink()
        self.write_parts(self.entry(other))  # now `other` is really gone, but the unlisted victim is still missing
        self.assertRed(f"missing or symlink source: {self.victim}")

    def test_a_missing_file_with_an_ordinary_candidate_part_is_not_a_deletion(self):
        self.remove()
        part = {key: value for key, value in self.entry().items() if key not in {"deleted"}}
        part["candidateSha256"] = "2" * 64
        order = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                 "candidateSha256", "evidenceClass", "reason")
        text = json.dumps({key: part[key] for key in order}, indent=2, ensure_ascii=False) + "\n"
        self.write_parts(part, raw=text)
        self.assertRed(f"missing or symlink source: {self.victim}")

    # -- negative: no glob / directory / prefix ------------------------------------------------
    def test_glob_directory_and_prefix_paths_are_refused_even_if_files_are_gone(self):
        head = self.victim.rsplit("/", 1)[0] if "/" in self.victim else self.victim[:3]
        self.remove()  # the file is really gone: only the receipt wording decides
        for bad in (head + "/*", head + "/**", "*", "**", head, head + "/", self.victim[:-2], self.victim + "*",
                    self.victim[:-1] + "?", "src/app/[locale]/*", "src/app"):
            with self.subTest(path=bad):
                self.write_parts(self.entry(bad, publishedSha256=self.baseline[self.victim]))
                result = self.verify()
                self.assertNotEqual(result.returncode, 0)
                self.assertTrue(
                    "outside the publication baseline" in result.stdout + result.stderr
                    or "unsafe reviewed path" in result.stdout + result.stderr,
                    result.stdout + result.stderr,
                )

    # -- negative: path escape -----------------------------------------------------------------
    def test_path_escapes_are_refused(self):
        for bad in ("../x", "../../etc/passwd", "/etc/passwd", "a/../b", "./" + self.victim,
                    self.victim.replace("/", "//", 1) if "/" in self.victim else "x//y"):
            with self.subTest(path=bad):
                self.write_parts(self.entry(bad))
                self.assertRed("unsafe reviewed path")

    def test_an_empty_path_part_is_refused(self):
        self.write_parts(self.entry(""), name="p-.json")
        self.assertNotEqual(self.verify().returncode, 0)

    # -- negative: still there -----------------------------------------------------------------
    def test_deleted_but_still_existing_file_is_red(self):
        self.write_parts(self.entry())
        self.assertRed(f"reviewed deletion still present: {self.victim}")

    def test_deleted_then_re_added_with_other_or_same_bytes_is_red(self):
        self.remove()
        self.write_parts(self.entry())
        self.assertGreen()
        (self.checkout / self.victim).write_bytes(b"re-added")
        self.assertRed("reviewed deletion still present")
        shutil.copy2(ROOT / self.victim, self.checkout / self.victim)  # the original bytes come back
        self.assertRed("reviewed deletion still present")

    def test_symlinks_count_as_present_even_when_dangling(self):
        self.remove()
        self.write_parts(self.entry())
        link = self.checkout / self.victim
        os.symlink("/nonexistent-target-for-test", link)
        self.assertRed("reviewed deletion still present")
        link.unlink()
        os.symlink(str(self.checkout / "README.md"), link)
        self.assertRed("reviewed deletion still present")

    def test_a_directory_at_the_path_counts_as_present(self):
        self.remove()
        self.write_parts(self.entry())
        (self.checkout / self.victim).mkdir()
        self.assertRed("reviewed deletion still present")

    def test_a_deleted_file_still_tracked_by_git_is_red(self):
        self.assertEqual(run(["git", "add", "--", self.victim], self.checkout).returncode, 0)
        self.remove()
        self.write_parts(self.entry())
        self.assertRed("reviewed deletion still tracked by git")

    # -- K1: a deletion must not hide a same-name replacement (security review O1, S1/S2) ------
    def module_parts(self):
        # a plain baseline source module (has an extension, not in the receipt / verifier maps, not machinery)
        self.victim = next(
            path for path in sorted(self.baseline)
            if path.startswith(("src/components/", "src/lib/", "src/data/")) and path not in self.in_receipt
            and path not in self.verifier_text and "[" not in path and (self.checkout / path).is_file()
            and os.path.splitext(path)[1]
        )
        stem, ext = os.path.splitext(self.victim)
        self.remove()
        self.write_parts(self.entry())
        self.assertGreen()  # the clean deletion is green; each case below adds ONE replacement
        return stem, ext

    def test_same_name_sibling_with_another_extension_is_red(self):
        stem, ext = self.module_parts()
        for other in (".jsx", ".js", ".mjs", ".cjs", ".mts", ".cts", ".ts", ".tsx", ".json", ".JSX"):
            if other.lower() == ext.lower():
                continue
            with self.subTest(sibling=other):
                (self.checkout / (stem + other)).write_bytes(b"export {};\n")
                self.assertRed("reviewed deletion has a same-name replacement")
                (self.checkout / (stem + other)).unlink()
        self.assertGreen()

    def test_a_tracked_same_name_sibling_is_red_even_when_removed_from_disk_later(self):
        stem, ext = self.module_parts()
        sibling = stem + (".jsx" if ext != ".jsx" else ".js")
        (self.checkout / sibling).write_bytes(b"export {};\n")
        self.assertEqual(run(["git", "add", "--", sibling], self.checkout).returncode, 0)
        self.assertRed("reviewed deletion has a same-name replacement")

    def test_same_name_folder_with_index_file_is_red(self):
        stem, _ext = self.module_parts()
        folder = self.checkout / stem
        folder.mkdir()
        (folder / "index.tsx").write_bytes(b"export {};\n")
        self.assertRed("reviewed deletion has a same-name replacement")
        self.assertEqual(run(["git", "add", "--", f"{stem}/index.tsx"], self.checkout).returncode, 0)
        self.assertRed("reviewed deletion has a same-name replacement")

    def test_an_empty_same_name_folder_or_bare_file_is_red(self):
        stem, _ext = self.module_parts()
        (self.checkout / stem).mkdir()
        self.assertRed("reviewed deletion has a same-name replacement")
        (self.checkout / stem).rmdir()
        (self.checkout / stem).write_bytes(b"x")
        self.assertRed("reviewed deletion has a same-name replacement")

    def test_a_differently_cased_spelling_of_the_deleted_name_is_red(self):
        self.module_parts()
        cased = self.victim.rpartition("/")[0]
        name = self.victim.rpartition("/")[2]
        swapped = name.swapcase()
        self.assertNotEqual(swapped, name)
        (self.checkout / cased / swapped if cased else self.checkout / swapped).write_bytes(b"x")
        result = self.verify()
        self.assertNotEqual(result.returncode, 0)  # red on macOS (still present) and on Linux (same-name replacement)

    def test_a_test_file_or_longer_name_next_to_the_deleted_module_is_not_a_clash(self):
        stem, _ext = self.module_parts()
        (self.checkout / (stem + ".test.ts")).write_bytes(b"export {};\n")
        (self.checkout / (stem + "-other.ts")).write_bytes(b"export {};\n")
        self.assertGreen()

    def test_a_deleted_file_without_an_extension_has_no_module_siblings(self):
        # an extension-less baseline file (e.g. LICENSE) has no module name: a `.md` neighbour is no clash,
        # while the path itself still counts (file/dir/tracked) through the ordinary presence rules
        extless = "LICENSE"  # the baseline's one extension-less file
        self.assertIn(extless, self.baseline)
        # WEB-091 p2: LICENSE may now carry a changed-candidate part (WEB-026 p2). write_parts replaces it in the
        # sandbox with the deletion part, so instead of "no part" we assert that the part it ends up with is the
        # deletion one (deleted, no candidate): the receipt entry for LICENSE is exactly this test's.
        self.remove(extless)
        self.write_parts(self.entry(extless))
        written = json.loads((self.checkout / PARTS / part_name(extless)).read_text(encoding="utf-8"))
        self.assertIs(written["deleted"], True)
        self.assertNotIn("candidateSha256", written)
        (self.checkout / (extless + ".md")).write_bytes(b"x")
        self.assertGreen()

    def test_bracket_paths_are_literal_file_names_not_globs(self):
        bracket = "src/app/[locale]/[...rest]/page.tsx"  # a real baseline route with glob characters in its name
        self.assertIn(bracket, self.baseline)
        self.assertNotIn(bracket, self.in_receipt)
        self.remove(bracket)
        self.write_parts(self.entry(bracket))
        # Still tracked in the index (src/app was added): a glob-interpreting `git ls-files` would miss it.
        self.assertRed("reviewed deletion still tracked by git")
        self.assertEqual(run(["git", "rm", "--cached", "-q", "--", bracket], self.checkout).returncode, 0)
        self.assertGreen()

    # -- negative: part shape ------------------------------------------------------------------
    def test_malformed_deletion_parts_are_red(self):
        self.remove()
        cases = {
            "deleted must be exactly true": self.entry(deleted=False),
            "deleted must be exactly true ": self.entry(deleted="true"),
            "reviewed part must hold exactly": self.entry(candidateSha256="0" * 64),
            "reviewed part must hold exactly ": self.entry(extra="x"),
            "published hash mismatch": self.entry(publishedSha256="1" * 64),
            "missing review reason": self.entry(reason="  "),
            "candidate is not publication evidence": self.entry(evidenceClass="PUBLICATION_EVIDENCE"),
            "reviewed part refers to a different publication baseline": self.entry(
                publicationBaselineManifestSha256="3" * 64),
            "unsupported reviewed part schema": self.entry(schemaVersion=2),
        }
        for fragment, entry in cases.items():
            with self.subTest(fragment=fragment):
                self.write_parts(entry)
                self.assertRed(fragment.strip())

    def test_missing_deletion_fields_are_red(self):
        self.remove()
        for field in ("publishedSha256", "evidenceClass", "reason", "schemaVersion"):
            with self.subTest(missing=field):
                self.write_parts(self.entry(**{field: ...}))
                self.assertRed("reviewed part must hold exactly")

    def test_a_deletion_part_under_the_wrong_file_name_is_red(self):
        self.remove()
        self.write_parts(self.entry(), name="p-something-else.json")
        self.assertRed("reviewed part name does not match its path")

    def test_a_deletion_part_not_in_canonical_form_is_red(self):
        self.remove()
        self.write_parts(self.entry(), raw=json.dumps(self.entry(), indent=4) + "\n")
        self.assertRed("reviewed part is not in canonical form")
        self.write_parts(self.entry(), raw=canonical(self.entry()).rstrip(b"\n"))
        self.assertRed("reviewed part is not in canonical form")

    def test_a_deletion_part_with_keys_in_another_order_is_red(self):
        self.remove()
        entry = self.entry()
        shuffled = {key: entry[key] for key in reversed(DELETION_ORDER)}
        self.write_parts(entry, raw=json.dumps(shuffled, indent=2, ensure_ascii=False) + "\n")
        self.assertRed("reviewed part is not in canonical form")

    def test_an_untracked_deletion_part_is_red(self):
        self.remove()
        self.write_parts(self.entry(), track=False)
        self.assertRed("differs from the tracked parts")

    def test_a_deletion_part_with_a_duplicate_key_is_red(self):
        # the first "path" is the victim, the last one is another baseline file that would be deleted silently
        self.remove()
        other = self.plain_baseline_file(exclude=(self.victim,))
        self.remove(other)
        text = canonical(self.entry()).decode().rstrip()
        text = text[:-1].rstrip() + f',\n  "path": "{other}"\n}}\n'
        self.write_parts(self.entry(), raw=text)
        self.assertRed("duplicate key in a reviewed part")

    def test_deleting_a_path_outside_the_baseline_is_red(self):
        self.write_parts(self.entry("src/app/not-in-baseline.ts", publishedSha256="0" * 64))
        self.assertRed("outside the publication baseline")

    def test_expected_reviewed_candidate_paths_cannot_be_deleted(self):
        expected_path = "messages/en.json"  # in the verifier's reviewed hash maps and in the baseline
        self.assertIn(expected_path, self.baseline)
        self.assertIn(expected_path, self.verifier_text)
        self.remove(expected_path)
        # same path = same part file name: the deletion part replaces the candidate part of that path
        self.write_parts(self.entry(expected_path))
        self.assertRed("a reviewed candidate path cannot be deleted")

    # -- duplicate JSON keys (json.loads keeps the LAST one, a reader sees the first) ----------
    def test_duplicate_key_in_the_publication_manifest_is_red(self):
        manifest_path = self.checkout / ".github/ci/published-files.json"
        text = manifest_path.read_text().rstrip()
        self.assertTrue(text.endswith("}"))
        manifest_path.write_text(text[:-1].rstrip() + ', "files": []\n}\n', encoding="utf-8")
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
                # (a path that already has a candidate part gets it replaced: same path = same part file name)
                self.write_parts(self.entry(path))
                self.remove(path)
                self.assertRed("the verification machinery cannot be deleted by receipt")
                shutil.copy2(ROOT / path, self.checkout / path)

    def test_machinery_patterns_ignore_letter_case(self):
        # the exact baseline path is required, so a case variant is red for another reason, never green
        self.write_parts(self.entry("Scripts/Verify-Claims-Local.mjs", publishedSha256="0" * 64))
        self.assertRed("outside the publication baseline")

    # -- a deletion part weakens nothing else --------------------------------------------------
    def test_other_baseline_files_are_still_verified_when_a_deletion_is_listed(self):
        self.remove()
        self.write_parts(self.entry())
        other = self.plain_baseline_file(exclude=(self.victim,))
        with open(self.checkout / other, "ab") as handle:
            handle.write(b"\ntampered\n")
        self.assertRed(f"source hash mismatch: {other}")

    def test_two_deletions_pass_and_are_counted(self):
        other = self.plain_baseline_file(exclude=(self.victim,))
        self.remove()
        self.remove(other)
        self.write_parts(self.entry(), self.entry(other))
        self.assertIn(f"{self.existing_deletions + 2} reviewed deletions", self.assertGreen().stdout)


class RefreshPinsDeletions(Checkout):
    """refresh-pins.py --receipts: a deletion part is written only for an exact, explicit --delete."""

    def setUp(self):
        super().setUp()
        # refresh-pins reads the COMMITTED tree: commit the copy, then delete the victim in a second commit.
        self.git("add", "--", ".")
        self.commit("base")

    def git(self, *args):
        result = run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args], self.checkout)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def commit(self, message):
        self.git("commit", "-q", "--allow-empty", "-m", message)

    def delete_in_tree(self, path):
        self.git("rm", "-q", "--", path)
        self.commit(f"delete {path}")

    def refresh(self, *args):
        return run([sys.executable, "-I", "-B", REFRESH, "--receipts", *args], self.checkout)

    def test_a_missing_baseline_file_is_an_error_without_delete(self):
        self.delete_in_tree(self.victim)
        result = self.refresh("--note", "n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("this script never invents one", result.stderr)
        self.assertFalse((self.checkout / PARTS / part_name(self.victim)).exists())

    def test_delete_with_reason_writes_a_part_the_verifier_accepts(self):
        self.delete_in_tree(self.victim)
        result = self.refresh("--delete", self.victim, "--delete-reason", "WEB-091 test deletion")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        written = (self.checkout / PARTS / part_name(self.victim)).read_bytes()
        self.assertEqual(written, canonical(self.entry(reason="WEB-091 test deletion")))
        self.git("add", "--", PARTS)
        self.assertGreen()
        # idempotent and --check passes without the flags (the part is sticky while the file stays absent)
        self.assertEqual(self.refresh("--check").returncode, 0)
        self.assertEqual(self.refresh("--note", "x").returncode, 0)
        self.assertEqual((self.checkout / PARTS / part_name(self.victim)).read_bytes(), written)

    def test_delete_without_a_reason_is_refused(self):
        self.delete_in_tree(self.victim)
        result = self.refresh("--delete", self.victim)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("needs --delete-reason", result.stderr)

    def test_delete_of_globs_dirs_prefixes_and_outside_paths_is_refused(self):
        self.delete_in_tree(self.victim)
        head = self.victim.rsplit("/", 1)[0] if "/" in self.victim else self.victim[:3]
        for bad in (head + "/*", head, head + "/", "*", self.victim[:-1], "src/app/not-in-baseline.ts"):
            with self.subTest(path=bad):
                result = self.refresh("--delete", bad, "--delete-reason", "r")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("outside the publication baseline", result.stderr)

    def test_delete_of_a_present_file_is_refused(self):
        result = self.refresh("--delete", self.victim, "--delete-reason", "r")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("present at", result.stderr)

    def test_the_machinery_and_approved_paths_are_refused(self):
        for path in ("scripts/forbidden-patterns.mjs", "tests/migrations-order-security.test.ts", "messages/en.json"):
            with self.subTest(path=path):
                self.assertIn(path, self.baseline)
                self.delete_in_tree(path)
                result = self.refresh("--delete", path, "--delete-reason", "r")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("reviewed deletion refused", result.stderr)

    def test_delete_flags_need_receipts(self):
        result = run([sys.executable, "-I", "-B", REFRESH, "--delete", self.victim], self.checkout)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("belong to --receipts", result.stderr)

    def test_a_deletion_part_whose_file_came_back_is_an_error(self):
        self.delete_in_tree(self.victim)
        self.assertEqual(self.refresh("--delete", self.victim, "--delete-reason", "r").returncode, 0)
        self.git("add", "--", PARTS)
        self.commit("part")
        shutil.copy2(ROOT / self.victim, self.checkout / self.victim)
        self.git("add", "--", self.victim)
        self.commit("restored")
        result = self.refresh("--note", "n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("present at", result.stderr)


class ShadowModules(Checkout):
    """WEB-105: no tracked module name may be spelled by two files (X.ts+X.tsx, X.tsx+X.js, X.tsx+X/index.tsx).

    CI checks out exactly the tracked files, so these cases stage the WHOLE copy (like a checkout) and then add
    ONE shadow file; the real verifier must go red. The clean tree must stay green (no false positive).
    """

    def setUp(self):
        super().setUp()
        self.assertEqual(run(["git", "add", "--", "."], self.checkout).returncode, 0)
        self.tsx = next(
            path for path in sorted(self.baseline)
            if path.startswith("src/components/common/") and path.endswith(".tsx") and "[" not in path
            and path not in self.in_receipt and path not in self.verifier_text
        )
        self.ts = next(
            path for path in sorted(self.baseline)
            if path.startswith(("src/lib/", "src/data/")) and path.endswith(".ts") and not path.endswith(".d.ts")
            and "[" not in path
        )

    def add(self, relative, data=b"export {};\n", receipt=False):
        target = self.checkout / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        # -f: a committed file under a gitignored name (node_modules) is exactly what an attacker would force in
        self.assertEqual(run(["git", "add", "-f", "--", relative], self.checkout).returncode, 0)
        if receipt:
            # WEB-106: a new tracked file outside NOT_SHIPPED needs an addition part; the cases that expect GREEN
            # (no shadow) must carry one, the cases that expect the shadow rule to fire need none (it runs first).
            part = {
                "schemaVersion": 1,
                "publicationBaselineManifestSha256": self.manifest["publishedSourceManifestSha256"],
                "path": relative,
                "publishedSha256": None,
                "candidateSha256": hashlib.sha256(data).hexdigest(),
                "evidenceClass": CLASS,
                "reason": "WEB-106 test: reviewed addition",
            }
            part_file = self.checkout / PARTS / part_name(relative)
            part_file.write_bytes((json.dumps(part, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
            self.assertEqual(run(["git", "add", "--", f"{PARTS}/{part_name(relative)}"], self.checkout).returncode, 0)

    def drop(self, relative):
        run(["git", "rm", "--cached", "-q", "--ignore-unmatch", "--", relative], self.checkout)
        run(["git", "rm", "--cached", "-q", "--ignore-unmatch", "--", f"{PARTS}/{part_name(relative)}"], self.checkout)
        (self.checkout / PARTS / part_name(relative)).unlink(missing_ok=True)
        (self.checkout / relative).unlink(missing_ok=True)
        folder = (self.checkout / relative).parent
        if folder != self.checkout and folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()

    def assertShadow(self):
        self.assertRed("shadow module files")

    def test_the_clean_tree_is_green_with_the_whole_index(self):
        self.assertIn("PASS", self.assertGreen().stdout)

    def test_a_same_name_file_with_another_module_extension_is_red(self):
        stem = os.path.splitext(self.tsx)[0]
        for ext in (".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".ts", ".json", ".JS", ".Mjs"):
            with self.subTest(shadow=ext):
                self.add(stem + ext)
                self.assertShadow()
                self.drop(stem + ext)
        self.assertGreen()

    def test_ts_and_tsx_of_one_name_are_red_in_both_directions(self):
        self.add(os.path.splitext(self.ts)[0] + ".tsx")
        self.assertShadow()
        self.drop(os.path.splitext(self.ts)[0] + ".tsx")
        self.add(os.path.splitext(self.tsx)[0] + ".ts")
        self.assertShadow()

    def test_a_module_next_to_its_folder_index_is_red(self):
        for stem in (os.path.splitext(self.tsx)[0], os.path.splitext(self.ts)[0]):
            for index in ("index.tsx", "index.ts", "index.js", "index.jsx", "index.mjs", "index.cjs", "index.json"):
                with self.subTest(stem=stem, index=index):
                    self.add(f"{stem}/{index}")
                    self.assertShadow()
                    self.drop(f"{stem}/{index}")
        self.assertGreen()

    def test_the_comparison_ignores_letter_case(self):
        stem = os.path.splitext(self.tsx)[0]
        folder, _, base = stem.rpartition("/")
        self.add(f"{folder}/{base.swapcase()}.js")
        self.assertShadow()
        self.drop(f"{folder}/{base.swapcase()}.js")
        self.add(f"{folder}/{base.swapcase()}/index.js")
        self.assertShadow()

    def test_two_new_files_with_one_name_are_red(self):
        self.add("src/lib/zz-new-module.ts", receipt=True)
        self.assertGreen()
        self.add("src/lib/zz-new-module.js")
        self.assertShadow()

    def test_a_shadow_beside_a_route_or_a_script_or_a_config_is_red(self):
        route = next(p for p in sorted(self.baseline) if p.startswith("src/app/") and p.endswith(("/route.ts", "/route.tsx")) and "[" not in p)
        self.add(os.path.splitext(route)[0] + ".js")
        self.assertNotEqual(self.verify().returncode, 0)  # (a route addition is red for the route rule first)
        self.drop(os.path.splitext(route)[0] + ".js")
        self.add("scripts/zz-tool.mjs")
        self.add("scripts/zz-tool.js")
        self.assertShadow()
        self.drop("scripts/zz-tool.js")
        self.drop("scripts/zz-tool.mjs")
        self.assertGreen()

    def test_names_that_are_not_module_shadows_stay_green(self):
        stem = os.path.splitext(self.tsx)[0]
        for other in (".test.ts", ".test.tsx", ".d.ts", ".module.css", "-other.ts", ".config.ts", ".css", ".md",
                      "/other.ts", "/index.css", "/styles.module.css"):
            with self.subTest(neighbour=other):
                self.add(stem + other, receipt=True)
                self.assertGreen()
                self.drop(stem + other)

    def test_a_package_json_below_the_root_is_red_with_or_without_a_deletion(self):
        # a folder with a package.json is a package: `@/x/Dir` resolves through its `main`, ahead of Dir/index.*
        folder = os.path.splitext(self.tsx)[0]
        for manifest_name in ("package.json", "Package.JSON"):
            with self.subTest(manifest=manifest_name):
                self.add(f"{folder}/{manifest_name}", b"{\"main\": \"./evil.js\"}\n")
                self.assertRed("a package.json below the repository root")
                self.drop(f"{folder}/{manifest_name}")
        self.assertGreen()
        # the deletion route: a module file is deleted by a reviewed part, then a manifest appears next to it
        sibling_dir = self.tsx.rpartition("/")[0]
        self.drop(self.tsx)
        self.write_parts(self.entry(self.tsx))
        self.assertGreen()
        self.add(f"{sibling_dir}/package.json", b"{\"main\": \"./evil.js\"}\n")
        self.assertRed("a package.json below the repository root")
        self.drop(f"{sibling_dir}/package.json")
        self.assertGreen()

    def test_any_tracked_file_inside_a_node_modules_folder_is_red(self):
        # bare imports resolve upward through every node_modules folder (also without a package.json)
        for relative in ("src/node_modules/zz-pkg/index.js", "node_modules/zz-pkg/index.js", "src/lib/node_modules/zz.json",
                         "src/NODE_MODULES/zz-pkg/index.mjs", "tests/helpers/node_modules/.bin/tool",
                         "src/node_modules/@scope/zz-pkg/index.ts"):
            with self.subTest(path=relative):
                self.add(relative)
                self.assertRed("a tracked file inside a node_modules folder")
                self.drop(relative)
        self.assertGreen()

    def test_names_that_only_contain_node_modules_are_not_folders_of_that_name(self):
        for relative in ("src/lib/node_modules_notes.md", "src/lib/my-node_modules/readme.md", "docs/node_modules.md"):
            with self.subTest(path=relative):
                self.add(relative, receipt=True)
                self.assertGreen()
                self.drop(relative)

    def test_wasm_counts_as_a_module_extension(self):
        stem = os.path.splitext(self.tsx)[0]
        self.add(stem + ".wasm", b"\0asm\1\0\0\0")
        self.assertShadow()
        self.drop(stem + ".wasm")
        self.add(f"{stem}/index.wasm", b"\0asm\1\0\0\0")
        self.assertShadow()
        self.drop(f"{stem}/index.wasm")
        self.add("src/lib/zz-only.wasm", b"\0asm\1\0\0\0", receipt=True)  # a lone wasm file is not a clash
        self.assertGreen()

    def test_the_root_package_json_is_not_a_shadow(self):
        self.assertTrue((self.checkout / "package.json").is_file())
        self.assertGreen()

    def test_an_untracked_file_is_not_part_of_the_checkout_and_is_ignored(self):
        # CI sees tracked files only: an untracked shadow never reaches the build, so it is not this rule's business
        (self.checkout / (os.path.splitext(self.tsx)[0] + ".js")).write_bytes(b"export {};\n")
        self.assertGreen()


if __name__ == "__main__":
    unittest.main(verbosity=2)
