"""WEB-067 (option B) tests: the tree pin lives in `.github/ci/tree-pin.txt`.

Everything runs in a throw-away git repository that is a copy of this checkout's tracked files, so
the real repository is never modified. The code under test is the REAL CI code: the
"Verify exact candidate tree" heredoc (PY_TREE) is extracted from `.github/workflows/ci.yml` and run
with `python3 -I -`, and `verify-published-source.py` / `refresh-pins.py` run as scripts.

What is proven (security review conditions, `tasarim.md` v2 section 5, B-applicable cases):
  * N1-N5, N7-style, N11-N13, N23, N29, N33-N35, N37: every change to the tracked tree (bytes, new
    file, delete, mode, symlink, gitlink, shadow stdlib module, harness/verifier/helper file) is RED
    while the pin is stale; ci.yml edits stay GREEN (today's exemption, documented here).
  * N31/N32: `tree-pin.txt` is exempt only as a regular 100644 file holding exactly 40 lowercase
    hex + LF; every other shape is RED in the tree step AND in verify-published-source.py.
  * N14-N22, N24, N25, N27: receipt rules (D3-D8) still hold in verify-published-source.py.
  * N30 (D9): the post-build `git diff --exit-code` step is still in ci.yml.
  * Differential test: >= 40 seeded mutations; the OLD design (a literal pin in ci.yml, reference
    implementation below) and the NEW design give the SAME red/green decision on every one; the new
    refresh script (`refresh-pins.py --check`) agrees with the CI step on every one too.
  * P3 idempotent refresh, P4 revert restores the baseline pin, D10 two independent branches still
    conflict only on tree-pin.txt (serial merges are preserved).
  * Step 1b (receipt parts): N25 (second file for one path), N26 (name <-> path), N28 (non-.json, hidden,
    subdirectory, symlink, untracked, mode), canonical bytes, duplicate/extra keys, legacy file; the
    refresh tests (`--receipts`: a new part AND a changed candidate need a note, P3 idempotent, P4 revert
    removes the part, the verifier's approved EXPECTED hashes are NEVER rewritten: a changed pinned file is
    an error until a human edits the verifier) and P1: two PRs on different files conflict ONLY on
    tree-pin.txt, two PRs on the same file still conflict. Negative tests pin the error MESSAGE too, so the
    protection that fires is the intended one; path-spelling attacks (lower-case %2f, double encoding, NFC/NFD,
    ./ // .. segments, empty path, BOM) are covered.
Not applicable to option B (option A only): N8-N10, N36.

Run: python3 -I -B -O .github/ci/test-pins.py   (standard library only; no asserts, -O safe)
"""
import hashlib
import importlib.util
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
CI_YML = ".github/workflows/ci.yml"
PIN_FILE = ".github/ci/tree-pin.txt"
VERIFIER = ".github/ci/verify-published-source.py"
REFRESH = ".github/ci/refresh-pins.py"
LEGACY_RECEIPT = ".github/ci/reviewed-source-changes.json"
PARTS_DIR = ".github/ci/reviewed"
PART_KEY_ORDER = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                  "candidateSha256", "evidenceClass", "reason")


def part_file_name(relative):
    return "p-" + quote(relative, safe="") + ".json"


# WEB-091 p2: a reviewed-deletion part carries `deleted: true` instead of `candidateSha256` (same canonical order).
DELETION_PART_KEY_ORDER = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                           "deleted", "evidenceClass", "reason")


def canonical_part_bytes(part):
    order = DELETION_PART_KEY_ORDER if part.get("deleted") is True else PART_KEY_ORDER
    return (json.dumps({key: part[key] for key in order}, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def make_part(path, published, candidate, sandbox, reason="test"):
    manifest = json.loads(sandbox.path(".github/ci/published-files.json").read_text())
    return {"schemaVersion": 1, "publicationBaselineManifestSha256": manifest["publishedSourceManifestSha256"],
            "path": path, "publishedSha256": published, "candidateSha256": candidate,
            "evidenceClass": "CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE", "reason": reason}
OLD_CI_PLACEHOLDER = "7eb8852fcbd50b94c4bdd60b6f5ae04691ecb368"
SEED = 20261201
MISMATCH = "Candidate tree mismatch"


def run(args, cwd, env=None, input=None):
    return subprocess.run(args, cwd=cwd, env=env, input=input, capture_output=True)


def load_refresh_module():
    spec = importlib.util.spec_from_file_location("refresh_pins_under_test", ROOT / REFRESH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def extract_tree_step(workflow_text):
    """The PY_TREE heredoc body of the 'Verify exact candidate tree' step, de-indented."""
    blocks = re.findall(r"python3 -I - <<'PY_TREE'\n(.*?)\n[ \t]*PY_TREE\n", workflow_text, re.S)
    if len(blocks) != 1:
        raise AssertionError(f"expected exactly one PY_TREE block, found {len(blocks)}")
    return textwrap.dedent(blocks[0]) + "\n"


def d9_step_ok(workflow_text):
    """D9: the post-build source verification step still re-verifies and diffs the tree."""
    match = re.search(r"- name: Verify candidate source bytes after build and tests\n(.*?)\n    - name:", workflow_text, re.S)
    if not match:
        return False
    step = match.group(1)
    return all(needle in step for needle in (
        "python3 -I .github/ci/verify-published-source.py",
        "git diff --exit-code",
        "git diff --cached --exit-code",
    ))


def old_design_hash(sandbox):
    """Reference implementation of the OLD design: ci.yml replaced by its placeholder, no tree-pin.txt."""
    tree = {}
    rows = sandbox.git("ls-tree", "-r", "-z", "HEAD").split(b"\0")
    for row in rows:
        if not row:
            continue
        meta, name = row.split(b"\t")
        mode, _kind, digest = meta.decode().split()
        name = name.decode()
        if name == PIN_FILE:
            continue  # does not exist in the old world
        if name == CI_YML:
            digest = OLD_CI_PLACEHOLDER
        node = tree
        for part in name.split("/")[:-1]:
            node = node.setdefault(part, {})
        node[name.split("/")[-1]] = (mode, digest)

    def tree_hash(node):
        data = b""
        for name, value in sorted(node.items(), key=lambda p: p[0] + ("/" if isinstance(p[1], dict) else "")):
            mode, digest = ("40000", tree_hash(value)) if isinstance(value, dict) else value
            data += mode.encode() + b" " + name.encode() + b"\0" + bytes.fromhex(digest)
        return hashlib.sha1(b"tree " + str(len(data)).encode() + b"\0" + data).hexdigest()

    return tree_hash(tree)


class Sandbox:
    """A scratch git repository holding a copy of the tracked files of this checkout."""

    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="test-pins-"))
        self.repo = self.dir / "repo"
        self.runner = self.dir / "runner"
        self.runner.mkdir()
        self.repo.mkdir()
        self.env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull,
                        GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
                        GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
        for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
            self.env.pop(key, None)
        self.git_checked("init", "-q")
        for key, value in (("core.autocrlf", "false"), ("core.filemode", "true"), ("core.symlinks", "true"),
                           ("commit.gpgsign", "false"), ("user.name", "t"), ("user.email", "t@example.invalid")):
            self.git_checked("config", key, value)
        tracked = run(["git", "ls-files", "-z"], ROOT).stdout.split(b"\0")
        for raw in tracked:
            if not raw:
                continue
            rel = raw.decode()
            source = ROOT / rel
            target = self.repo / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.is_symlink():
                os.symlink(os.readlink(source), target)
            elif source.exists():
                shutil.copy2(source, target)
        self.git_checked("add", "-A")
        self.git_checked("commit", "-q", "-m", "base copy")
        # The copy may carry a stale pin (e.g. uncommitted work): pin the copy itself.
        self.refresh_and_commit()
        self.base = self.head()

    def close(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    # --- git helpers -------------------------------------------------------------------------
    def git(self, *args):
        result = run(["git", *args], self.repo, self.env)
        if result.returncode != 0:
            raise AssertionError(f"git {' '.join(args)} failed: {result.stderr.decode()}")
        return result.stdout

    def git_checked(self, *args):
        return self.git(*args)

    def head(self):
        return self.git("rev-parse", "HEAD").decode().strip()

    def commit(self, message="mutation", add=True):
        if add:
            self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)

    def reset(self):
        run(["git", "merge", "--abort"], self.repo, self.env)  # a failed test may leave a merge open
        self.git("reset", "-q", "--hard")
        self.git("checkout", "-q", "--detach", self.base)
        for branch in self.git("for-each-ref", "--format=%(refname:short)", "refs/heads").decode().split():
            self.git("branch", "-q", "-D", branch)
        self.git("reset", "-q", "--hard", self.base)
        self.git("clean", "-fdxq")

    # --- the real code under test --------------------------------------------------------------
    def refresh(self, *extra):
        # The pristine script of this checkout runs against the sandbox (a mutated copy cannot fake it).
        return run([sys.executable, "-I", "-B", str(ROOT / REFRESH), "--repo", str(self.repo), *extra], self.repo, self.env)

    def refresh_and_commit(self):
        result = self.refresh()
        if result.returncode != 0:
            raise AssertionError(result.stderr.decode())
        self.commit("refresh pin")

    def tree_step(self):
        # The pristine ci.yml of this checkout is the code under test, whatever the sandbox mutated.
        script = extract_tree_step((ROOT / CI_YML).read_text())
        head = self.head()
        env = dict(self.env, RUNNER_TEMP=str(self.runner), EXPECTED_COMMIT=head, GITHUB_EVENT_NAME="pull_request",
                   GITHUB_SHA=head, GITHUB_RUN_ID="1", GITHUB_RUN_ATTEMPT="1")
        return run([sys.executable, "-I", "-"], self.repo, env, input=script.encode())

    def verifier(self):
        return run([sys.executable, "-I", "-B", VERIFIER], self.repo, self.env)

    def check_pin(self):
        return self.refresh("--check")

    # --- mutations -----------------------------------------------------------------------------
    def path(self, rel):
        return self.repo / rel

    def tracked(self):
        return [p for p in self.git("ls-files", "-z").decode().split("\0") if p]


_SANDBOX = None


def sandbox():
    global _SANDBOX
    if _SANDBOX is None:
        _SANDBOX = Sandbox()
    return _SANDBOX


def tearDownModule():
    if _SANDBOX is not None:
        _SANDBOX.close()


class SandboxCase(unittest.TestCase):
    def setUp(self):
        self.sb = sandbox()
        self.sb.reset()

    def assertGreen(self, result, label=""):
        self.assertEqual(result.returncode, 0, f"{label} expected GREEN: {result.stderr.decode()[-400:]}{result.stdout.decode()[-200:]}")

    def assertRed(self, result, label="", message=None):
        """RED, and (when `message` is given) red for THAT reason: the protection that must fire is pinned."""
        self.assertNotEqual(result.returncode, 0, f"{label} expected RED but passed: {result.stdout.decode()[-300:]}")
        if message is not None:
            output = (result.stderr + result.stdout).decode(errors="replace")
            self.assertIn(message, output, f"{label} went red for another reason: {output[-400:]}")

    def pin(self):
        return (self.sb.path(PIN_FILE)).read_bytes().decode().strip()

    def mutate_commit(self, fn):
        fn()
        self.sb.commit()


class StaticCiYml(unittest.TestCase):
    """N30 (D9) and structural guards on ci.yml itself."""

    def setUp(self):
        self.text = (ROOT / CI_YML).read_text()

    def test_single_tree_step_and_no_inline_pin_literal(self):
        extract_tree_step(self.text)  # exactly one block
        self.assertIsNone(re.search(r"actual != '[0-9a-f]{40}'", self.text), "the pin must not live in ci.yml any more")
        self.assertIn(".github/ci/tree-pin.txt", self.text)

    def test_placeholders_match_refresh_script(self):
        module = load_refresh_module()
        self.assertIn(f"digest = '{module.CI_WORKFLOW_PLACEHOLDER}'", self.text)
        self.assertIn(f"digest = '{module.PIN_PLACEHOLDER}'", self.text)

    def test_n30_post_build_diff_step_is_present(self):
        self.assertTrue(d9_step_ok(self.text))

    def test_n30_check_goes_red_when_diff_lines_are_removed(self):
        for needle in ("          git diff --exit-code\n", "          git diff --cached --exit-code\n",
                       "          python3 -I .github/ci/verify-published-source.py\n"):
            # remove the occurrence inside the post-build step only (the last one for the verifier line)
            index = self.text.rindex(needle)
            broken = self.text[:index] + self.text[index + len(needle):]
            self.assertFalse(d9_step_ok(broken), f"D9 check missed removal of {needle.strip()}")

    def test_tests_are_wired_into_ci(self):
        self.assertIn("python3 -I -B -O .github/ci/test-pins.py", self.text)

    def test_placeholder_blob_is_the_documented_bytes(self):
        digest = run(["git", "hash-object", "--stdin"], ROOT, input=b"tree-pin placeholder\n").stdout.decode().strip()
        self.assertEqual(digest, load_refresh_module().PIN_PLACEHOLDER)


class RealRepo(unittest.TestCase):
    def test_committed_pin_matches_this_checkout(self):
        result = run([sys.executable, "-I", "-B", REFRESH, "--check", "--repo", str(ROOT)], ROOT)
        self.assertEqual(result.returncode, 0, result.stderr.decode())

    def test_committed_receipt_parts_match_the_tree(self):
        result = run([sys.executable, "-I", "-B", REFRESH, "--receipts", "--check", "--repo", str(ROOT)], ROOT)
        self.assertEqual(result.returncode, 0, result.stderr.decode())


class TreeScope(SandboxCase):
    """D2: any change to the tracked tree is RED while tree-pin.txt is stale."""

    def test_baseline_is_green(self):
        self.assertGreen(self.sb.tree_step(), "tree step")
        self.assertGreen(self.sb.verifier(), "verifier")
        self.assertGreen(self.sb.check_pin(), "--check")

    def test_n1_bytes_change(self):
        self.mutate_commit(lambda: self.sb.path("README.md").write_bytes(self.sb.path("README.md").read_bytes() + b"x"))
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n2_new_tracked_file(self):
        self.mutate_commit(lambda: self.sb.path("src/new-unreviewed.ts").write_text("export {}\n"))
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n3_deleted_file(self):
        self.mutate_commit(lambda: self.sb.path("README.md").unlink())
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n4_mode_change(self):
        def mutate():
            os.chmod(self.sb.path("README.md"), 0o755)
        self.mutate_commit(mutate)
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n5_file_becomes_symlink(self):
        def mutate():
            target = self.sb.path("README.md")
            target.unlink()
            os.symlink("package.json", target)
        self.mutate_commit(mutate)
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n11_extra_workflow_file(self):
        self.mutate_commit(lambda: self.sb.path(".github/workflows/x.yml").write_text("name: x\n"))
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n12_ci_yml_change_stays_green(self):
        self.mutate_commit(lambda: self.sb.path(CI_YML).write_text(self.sb.path(CI_YML).read_text() + "# comment\n"))
        self.assertGreen(self.sb.tree_step(), "ci.yml is exempt (documented, same as before)")

    def test_n13_verifier_change_pin_unchanged(self):
        self.mutate_commit(lambda: self.sb.path(VERIFIER).write_text(self.sb.path(VERIFIER).read_text() + "\n# x\n"))
        self.assertRed(self.sb.tree_step(), message=MISMATCH)

    def test_n23_harness_files_are_bound_by_the_pin(self):
        for rel in ("playwright.config.ts", "e2e/core-routes.spec.ts", "e2e/data-request-verification.spec.ts",
                    "e2e/experience.spec.ts", "e2e/accessibility.spec.ts"):
            self.sb.reset()
            self.mutate_commit(lambda rel=rel: self.sb.path(rel).write_bytes(self.sb.path(rel).read_bytes() + b"\n// x\n"))
            self.assertRed(self.sb.tree_step(), rel, MISMATCH)

    def test_n29_gitlink_and_symlink_entries(self):
        self.sb.git("update-index", "--add", "--cacheinfo", f"160000,{'a' * 40},vendor/sub")
        self.sb.git("commit", "-q", "-m", "gitlink")
        self.assertRed(self.sb.tree_step(), "gitlink 160000", MISMATCH)
        self.sb.reset()
        os.symlink("README.md", self.sb.path("alias.md"))
        self.sb.commit()
        self.assertRed(self.sb.tree_step(), "symlink 120000", MISMATCH)

    def test_n33_second_exempt_looking_file(self):
        for rel in (".github/ci/tree-pin2.txt", ".github/ci/tree-pin.txt.bak", "tree-pin.txt"):
            self.sb.reset()
            self.mutate_commit(lambda rel=rel: self.sb.path(rel).write_bytes(self.sb.path(PIN_FILE).read_bytes()))
            self.assertRed(self.sb.tree_step(), rel, MISMATCH)

    def test_n34_helper_and_test_files_are_bound(self):
        for rel in (".github/ci/audit_gate.py", REFRESH, ".github/ci/test-pins.py", ".github/ci/test-audit-gate.py"):
            self.sb.reset()
            self.mutate_commit(lambda rel=rel: self.sb.path(rel).write_text(self.sb.path(rel).read_text() + "\n# x\n"))
            self.assertRed(self.sb.tree_step(), rel, MISMATCH)

    def test_n35_shadow_modules_are_caught_and_never_imported(self):
        shadows = ("hashlib.py", "json.py", "subprocess.py", "re.py", "os.py", "pathlib.py")
        for directory in ("", ".github/ci/"):
            self.sb.reset()
            for name in shadows:
                self.sb.path(directory + name).write_text("raise SystemExit('SHADOWED-IMPORT')\n")
            self.sb.commit()
            stale = self.sb.tree_step()
            self.assertRed(stale, f"shadow in {directory or 'root'} with stale pin", MISMATCH)
            self.assertNotIn(b"SHADOWED-IMPORT", stale.stderr + stale.stdout)
            # Refresh the pin so the tree is "accepted": the shadow files must still not be imported.
            self.sb.refresh_and_commit()
            fresh = self.sb.tree_step()
            self.assertGreen(fresh, f"refreshed pin with shadow in {directory or 'root'}")
            self.assertNotIn(b"SHADOWED-IMPORT", fresh.stderr + fresh.stdout)
            self.assertGreen(self.sb.check_pin(), "--check isolated")

    def test_n37_any_change_requires_a_pin_update(self):
        self.mutate_commit(lambda: self.sb.path("package.json").write_text(self.sb.path("package.json").read_text() + "\n"))
        self.assertRed(self.sb.tree_step(), "tree-pin.txt unchanged", MISMATCH)
        self.assertRed(self.sb.check_pin(), "--check agrees", "tree pin mismatch")
        self.sb.refresh_and_commit()
        self.assertGreen(self.sb.tree_step(), "after refresh")
        self.assertGreen(self.sb.check_pin())


class PinFileShape(SandboxCase):
    """N31/N32: tree-pin.txt is exempt only as a regular 100644 file holding exactly 40 lowercase hex + LF."""

    SHAPE = "exactly 40 lowercase hex characters and one LF"
    REGULAR = "must be a regular 100644 file"

    def _expect_red_everywhere(self, label, tree_message, verifier_message):
        """Red in the CI tree step AND in the verifier, each for the pin-file rule (not a generic failure)."""
        self.assertRed(self.sb.tree_step(), f"{label} (tree step)", tree_message)
        self.assertRed(self.sb.verifier(), f"{label} (verifier)", verifier_message)

    def test_n31_bad_content_shapes(self):
        good = self.pin()
        upper = good.upper()
        self.assertNotEqual(upper, good, "test needs a pin with a-f characters")
        shapes = {
            "empty": b"",
            "no LF": good.encode(),
            "double LF": good.encode() + b"\n\n",
            "CRLF": good.encode() + b"\r\n",
            "uppercase": upper.encode() + b"\n",
            "39 hex": good[:39].encode() + b"\n",
            "41 hex": good.encode() + b"0\n",
            "leading space": b" " + good.encode() + b"\n",
            "trailing space": good.encode() + b" \n",
            "second line": good.encode() + b"\nextra\n",
            "BOM": b"\xef\xbb\xbf" + good.encode() + b"\n",
            "NUL": good.encode() + b"\n\0",
            "non-hex": b"g" * 40 + b"\n",
        }
        for label, content in shapes.items():
            self.sb.reset()
            self.mutate_commit(lambda content=content: self.sb.path(PIN_FILE).write_bytes(content))
            self._expect_red_everywhere(label, self.SHAPE, self.SHAPE)

    def test_n32_mode_and_symlink(self):
        self.mutate_commit(lambda: os.chmod(self.sb.path(PIN_FILE), 0o755))
        self._expect_red_everywhere("100755", self.REGULAR, self.REGULAR)
        self.sb.reset()

        def make_symlink():
            real = self.sb.path(".github/ci/pin-target.txt")
            real.write_bytes(self.sb.path(PIN_FILE).read_bytes())
            self.sb.path(PIN_FILE).unlink()
            os.symlink("pin-target.txt", self.sb.path(PIN_FILE))
        self.mutate_commit(make_symlink)
        self._expect_red_everywhere("symlink", self.REGULAR, self.REGULAR)

    def test_missing_pin_file_is_red(self):
        self.mutate_commit(lambda: self.sb.path(PIN_FILE).unlink())
        self._expect_red_everywhere("missing", "tree-pin.txt is missing", "must be tracked exactly once")

    def test_valid_but_wrong_pin_is_red_in_tree_step_only(self):
        self.mutate_commit(lambda: self.sb.path(PIN_FILE).write_bytes(b"0" * 40 + b"\n"))
        self.assertRed(self.sb.tree_step(), message=MISMATCH)
        self.assertGreen(self.sb.verifier(), "format is fine; the tree step is the value check")
        self.assertRed(self.sb.check_pin(), message="tree pin mismatch")

    def test_working_copy_must_equal_committed_blob(self):
        self.sb.path(PIN_FILE).write_bytes(b"1" * 40 + b"\n")  # uncommitted edit
        self.assertRed(self.sb.verifier(), message="working copy differs from the committed blob")


class Refresh(SandboxCase):
    def test_p3_idempotent(self):
        first = self.sb.refresh()
        second = self.sb.refresh()
        self.assertEqual(first.returncode, 0)
        self.assertEqual(second.returncode, 0)
        self.assertIn(b"unchanged", second.stdout)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_p4_revert_restores_baseline_pin(self):
        baseline = self.pin()
        original = self.sb.path("README.md").read_bytes()
        self.sb.path("README.md").write_bytes(original + b"x")
        self.sb.commit()
        self.sb.refresh_and_commit()
        self.assertNotEqual(self.pin(), baseline)
        self.assertGreen(self.sb.tree_step(), "mutated + refreshed")
        self.sb.path("README.md").write_bytes(original)
        self.sb.commit()
        self.sb.refresh_and_commit()
        self.assertEqual(self.pin(), baseline)
        self.assertGreen(self.sb.tree_step(), "reverted + refreshed")

    def test_refresh_changes_only_the_pin_file(self):
        self.sb.path("README.md").write_bytes(self.sb.path("README.md").read_bytes() + b"x")
        self.sb.commit()
        self.sb.refresh()
        self.assertEqual(self.sb.git("status", "--porcelain").decode().strip(), f"M {PIN_FILE}")

    def test_refresh_refuses_to_write_through_a_symlink(self):
        def make_symlink():
            self.sb.path(".github/ci/pin-target.txt").write_bytes(b"1" * 40 + b"\n")
            self.sb.path(PIN_FILE).unlink()
            os.symlink("pin-target.txt", self.sb.path(PIN_FILE))
        self.mutate_commit(make_symlink)
        result = self.sb.refresh()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(self.sb.path(".github/ci/pin-target.txt").read_bytes(), b"1" * 40 + b"\n")

    def test_rev_argument_pins_another_ref(self):
        before = self.sb.head()
        self.sb.path("README.md").write_bytes(self.sb.path("README.md").read_bytes() + b"x")
        self.sb.commit()
        module = load_refresh_module()
        self.assertNotEqual(module.compute_pin("HEAD", self.sb.repo), module.compute_pin(before, self.sb.repo))
        self.assertEqual(module.compute_pin(before, self.sb.repo), self.pin())

    def test_d10_independent_branches_still_conflict_only_on_the_pin_file(self):
        """Serial merge is preserved: two PRs on different files collide on tree-pin.txt only."""
        self.sb.git("checkout", "-q", "-b", "branch-a", self.sb.base)
        self.sb.path("README.md").write_bytes(self.sb.path("README.md").read_bytes() + b"a")
        self.sb.commit("a")
        self.sb.refresh_and_commit()
        self.sb.git("checkout", "-q", "-b", "branch-b", self.sb.base)
        self.sb.path("package.json").write_bytes(self.sb.path("package.json").read_bytes() + b"\n")
        self.sb.commit("b")
        self.sb.refresh_and_commit()
        merge = run(["git", "merge", "--no-edit", "branch-a"], self.sb.repo, self.sb.env)
        self.assertNotEqual(merge.returncode, 0, "expected a conflict on the pin file")
        conflicted = self.sb.git("diff", "--name-only", "--diff-filter=U").decode().split()
        self.assertEqual(conflicted, [PIN_FILE])
        unresolved = self.sb.refresh("--staged")
        self.assertEqual(unresolved.returncode, 1, "an unresolved index must be refused with a clear message")
        self.assertIn(b"fully resolved index", unresolved.stderr)
        # Resolve with --staged (pins the index before the merge commit exists): one commit, GREEN.
        self.sb.path(PIN_FILE).write_bytes(b"0" * 40 + b"\n")  # any valid value; it is rewritten
        self.sb.git("add", "--", PIN_FILE)
        staged = self.sb.refresh("--staged")
        self.assertEqual(staged.returncode, 0, staged.stderr.decode())
        self.sb.git("add", "--", PIN_FILE)
        self.sb.git("commit", "-q", "--no-edit")
        self.assertGreen(self.sb.tree_step(), "merged + refreshed with --staged")
        self.assertGreen(self.sb.check_pin())
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_merge_commit_with_a_stale_pin_is_red_until_refreshed(self):
        self.sb.git("checkout", "-q", "-b", "branch-a", self.sb.base)
        self.sb.path("README.md").write_bytes(self.sb.path("README.md").read_bytes() + b"a")
        self.sb.commit("a")
        self.sb.refresh_and_commit()
        self.sb.git("checkout", "-q", "-b", "branch-b", self.sb.base)
        self.sb.path("package.json").write_bytes(self.sb.path("package.json").read_bytes() + b"\n")
        self.sb.commit("b")
        self.sb.refresh_and_commit()
        run(["git", "merge", "--no-edit", "branch-a"], self.sb.repo, self.sb.env)
        self.sb.git("checkout", "--ours", "--", PIN_FILE)
        self.sb.git("add", "--", PIN_FILE)
        self.sb.git("commit", "-q", "--no-edit")
        self.assertRed(self.sb.tree_step(), "merge commit carries a stale pin")
        self.sb.refresh_and_commit()
        self.assertGreen(self.sb.tree_step(), "after the follow-up refresh")

    def test_staged_check_reads_the_index(self):
        self.sb.path("README.md").write_bytes(self.sb.path("README.md").read_bytes() + b"x")
        self.sb.git("add", "--", "README.md")
        self.assertRed(self.sb.refresh("--staged", "--check"), "pin is stale for the index")
        self.assertEqual(self.sb.refresh("--staged").returncode, 0)
        self.sb.git("add", "--", PIN_FILE)
        self.assertGreen(self.sb.refresh("--staged", "--check"))


class ReceiptRules(SandboxCase):
    """N14-N22, N24, N25, N27: D3-D8 of verify-published-source.py still hold (regression guard)."""

    def edit_receipt(self, fn):
        """Load every part as {"changes": [...]}, let `fn` mutate it, rewrite canonical parts, commit."""
        parts_dir = self.sb.path(PARTS_DIR)
        files = sorted(parts_dir.iterdir())
        receipt = {"changes": [json.loads(f.read_text()) for f in files]}
        fn(receipt)
        for f in files:
            f.unlink()
        for part in receipt["changes"]:
            (parts_dir / part_file_name(part["path"])).write_bytes(canonical_part_bytes(part))
        self.sb.commit()

    def entry(self, receipt, *, baseline):
        manifest = json.loads(self.sb.path(".github/ci/published-files.json").read_text())
        in_baseline = {item["path"] for item in manifest["files"]}
        for change in receipt["changes"]:
            # WEB-091 p2: these rules mutate changed-candidate / addition parts; reviewed-deletion parts are covered
            # by test-reviewed-deletions.py, so they are skipped here (they have no candidateSha256 to mutate).
            if change.get("deleted") is True:
                continue
            if (change["path"] in in_baseline) == baseline:
                return change
        raise AssertionError("no matching receipt entry")

    def test_receipt_baseline_green(self):
        self.assertGreen(self.sb.verifier())

    def test_n14_wrong_published_hash(self):
        self.edit_receipt(lambda r: self.entry(r, baseline=True).__setitem__("publishedSha256", "f" * 64))
        self.assertRed(self.sb.verifier(), message="published hash mismatch")

    def test_n15_no_candidate_delta(self):
        def mutate(r):
            entry = self.entry(r, baseline=True)
            entry["candidateSha256"] = entry["publishedSha256"]
        self.edit_receipt(mutate)
        self.assertRed(self.sb.verifier(), message="reviewed path has no candidate delta")

    def test_n16_empty_reason(self):
        self.edit_receipt(lambda r: self.entry(r, baseline=True).__setitem__("reason", " "))
        self.assertRed(self.sb.verifier(), message="missing review reason")

    def test_n17_wrong_evidence_class(self):
        self.edit_receipt(lambda r: self.entry(r, baseline=True).__setitem__("evidenceClass", "PUBLICATION_EVIDENCE"))
        self.assertRed(self.sb.verifier(), message="candidate is not publication evidence")

    def test_n18_addition_part_is_valid_for_any_path_but_never_with_a_published_hash(self):
        """WEB-106: an addition part is the review for ANY path (it used to be src/app and the EXPECTED maps only)."""
        def mutate(r):
            self.sb.path("src/zz-added.ts").write_text("export {}\n")
            r["changes"].append(make_part("src/zz-added.ts", None, hashlib.sha256(b"export {}\n").hexdigest(), self.sb))
        self.edit_receipt(mutate)
        self.assertGreen(self.sb.verifier(), "a reviewed addition outside src/app")
        self.sb.reset()

        def mutate_with_published(r):
            self.sb.path("src/zz-added.ts").write_text("export {}\n")
            r["changes"].append(make_part("src/zz-added.ts", "a" * 64, hashlib.sha256(b"export {}\n").hexdigest(), self.sb))
        self.edit_receipt(mutate_with_published)
        self.assertRed(self.sb.verifier(), message="unreviewed source addition")

    def test_n19_expected_hash_mismatch(self):
        def mutate(r):
            for change in r["changes"]:
                if change["path"] == "tests/status-pill.test.tsx":
                    change["candidateSha256"] = "0" * 64
        self.edit_receipt(mutate)
        self.assertRed(self.sb.verifier(), message="reviewed candidate addition hash mismatch")

    def test_n20_orphan_route(self):
        self.mutate_commit(lambda: (self.sb.path("src/app/zz-orphan").mkdir(),
                                    self.sb.path("src/app/zz-orphan/page.tsx").write_text("export default null\n")))
        self.assertRed(self.sb.verifier(), message="unreviewed tracked app routes")

    def test_n21_a_part_is_a_symlink(self):
        def mutate():
            target = self.sb.path(PARTS_DIR + "/" + part_file_name("README.md"))
            real = self.sb.path("part-real.json")
            real.write_bytes(target.read_bytes())
            target.unlink()
            os.symlink("../../../part-real.json", target)
        self.mutate_commit(mutate)
        self.assertRed(self.sb.verifier(), message="reviewed part must be a regular 100644 file")

    def test_n22_wrong_baseline_manifest_hash(self):
        self.edit_receipt(lambda r: r["changes"][0].__setitem__("publicationBaselineManifestSha256", "0" * 64))
        self.assertRed(self.sb.verifier(), message="refers to a different publication baseline")

    def test_n24_dropping_an_expected_entry(self):
        self.edit_receipt(lambda r: r.__setitem__("changes", [c for c in r["changes"] if c["path"] != "tests/status-pill.test.tsx"]))
        self.assertRed(self.sb.verifier(), message="missing reviewed test additions")

    def test_n25_second_part_for_the_same_path(self):
        """Two files describing one path: the second cannot carry the name derived from the path."""
        source = self.sb.path(PARTS_DIR + "/" + part_file_name("README.md"))
        self.mutate_commit(lambda: self.sb.path(PARTS_DIR + "/p-README-copy.json").write_bytes(source.read_bytes()))
        self.assertRed(self.sb.verifier(), message="does not match its path")

    def test_n27_published_hash_on_an_addition(self):
        def mutate(r):
            for change in r["changes"]:
                if change["path"] == "tests/status-pill.test.tsx":
                    change["publishedSha256"] = "a" * 64
        self.edit_receipt(mutate)
        self.assertRed(self.sb.verifier(), message="unreviewed source addition")


# The whole NOT_SHIPPED list as the reviewers approved it: pattern AND reason, line by line. Any change in the
# verifier (a new line, a removed line, a widened pattern, a reworded reason) breaks
# test_not_shipped_is_a_pinned_snapshot_without_globs until this snapshot is edited in the SAME PR, where it shows
# in the diff. Every PR that touches the verifier or this list needs its own security review (README).
EXPECTED_NOT_SHIPPED = (
    (r"tests/[A-Za-z0-9][A-Za-z0-9._-]*\.test\.tsx?", "vitest test file; Next never loads tests/"),
    (r"tests/(fixtures|helpers)/[A-Za-z0-9][A-Za-z0-9._-]*\.ts", "vitest helper, one level; only tests import it"),
    (r"e2e/[A-Za-z0-9][A-Za-z0-9._-]*\.spec\.ts", "Playwright spec; not part of the app"),
    (r"e2e/motion-consent-endpoint\.ts", "Playwright helper for motion-consent.spec.ts"),
    (r"playwright\.config\.ts", "Playwright configuration; Next does not read it"),
    (r"docs/([A-Za-z0-9][A-Za-z0-9._-]*/){0,2}[A-Za-z0-9][A-Za-z0-9._-]*\.md", "documentation, markdown only, at most two folders deep"),
    (r"drafts/README\.md", "documentation"),
    (r"drafts/release-notes/\.gitkeep", "empty-folder keeper"),
    (r"AGENTS\.md", "agent instructions (documentation)"),
    (r"\.gitattributes", "git attributes; not a build input"),
    (r"\.github/workflows/[A-Za-z0-9][A-Za-z0-9._-]*\.yml", "CI workflow; gate file, separate reviewer"),
    (r"\.github/ci/[A-Za-z0-9][A-Za-z0-9._-]*\.(py|json|txt|md|ts|mjs|cjs)", "CI gate file; separate reviewer"),
)


class ClosedByDefault(SandboxCase):
    """WEB-106: every tracked file is a baseline file, a receipt part or NOT_SHIPPED; everything else is RED.

    The first group is the real exploit (Next loads these paths by convention, the old verifier asked for a receipt
    only under src/app); the second group are names that LOOK like a NOT_SHIPPED line but are not one.
    """
    UNRECEIPTED = "unreceipted tracked files"

    def add_file(self, rel, data="export {}\n"):
        target = self.sb.path(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(data)
        # -f: `.npmrc`, `.env.local` are git-ignored; a force-added one is still a tracked file in CI.
        self.sb.git("add", "-f", "--", rel)
        self.sb.commit()

    def test_baseline_is_green_and_counts_not_shipped(self):
        result = self.sb.verifier()
        self.assertGreen(result)
        self.assertIn(b"NOT_SHIPPED", result.stdout)

    def test_next_convention_paths_are_red(self):
        for rel in ("app/page.tsx", "app/layout.tsx", "pages/index.tsx", "src/pages/x.tsx", "src/pages/api/x.ts",
                    "src/mdx-components.tsx", "instrumentation.ts",
                    "instrumentation-client.ts", "middleware.ts", "src/proxy.ts", "src/foo.js", "src/zz-new/x.tsx"):
            self.sb.reset()
            self.add_file(rel)
            self.assertRed(self.sb.verifier(), rel, self.UNRECEIPTED)

    def test_changing_the_receipted_instrumentation_file_is_red(self):
        """YL-078a: `src/instrumentation.ts` runs at server start by convention, and YL-085: `src/instrumentation-client.ts` before
        React in the browser; both are tracked with a receipt part."""
        for rel in ("src/instrumentation.ts", "src/instrumentation-client.ts"):
            self.sb.reset()
            self.assertTrue(self.sb.path(PARTS_DIR + "/" + part_file_name(rel)).exists(), rel)
            target = self.sb.path(rel)
            target.write_text(target.read_text() + "\n// changed after review\n")
            self.sb.commit()
            self.assertRed(self.sb.verifier(), rel, "added source hash mismatch")

    def test_build_input_and_dotfiles_are_red(self):
        for rel in (".npmrc", ".nvmrc", ".babelrc", ".swcrc", "tsconfig.app.json", "tsconfig.build.json",
                    "jsconfig.json", ".env.local", "package-lock.json",
                    "pnpm-workspace.yaml", ".vercelignore", "netlify/functions/zz.ts", "patches/zz.patch",
                    "public/zz.html", "db/migrations/9999_zz.sql", "styles/zz.css", "messages/zz.json"):
            self.sb.reset()
            self.add_file(rel)
            self.assertRed(self.sb.verifier(), rel, self.UNRECEIPTED)

    def test_config_twins_are_red_through_the_shadow_rule(self):
        """A second spelling of a tracked config (`next.config.js` next to `.mjs`) is refused by WEB-105 first."""
        for rel in ("next.config.js", "next.config.ts", "tailwind.config.js", "postcss.config.js", "playwright.config.js"):
            self.sb.reset()
            self.add_file(rel)
            self.assertRed(self.sb.verifier(), rel, "shadow module files")

    def test_new_file_in_scripts_is_red(self):
        for rel in ("scripts/zz.ts", "scripts/lib/zz.ts", "scripts/quality/zz.mjs", "scripts/verify-zz.mjs"):
            self.sb.reset()
            self.add_file(rel)
            self.assertRed(self.sb.verifier(), rel, self.UNRECEIPTED)

    def test_names_that_look_like_not_shipped_are_red(self):
        for rel in ("tests/zz.ts", "tests/zz.test.js", "tests/zz.test.ts.js", "tests/deep/zz.test.ts", "tests/fixtures/deep/zz.ts",
                    "tests/helpers/zz.tsx", "test/zz.test.ts", "docs/zz.md.ts", "docs/a/b/c/zz.md", "docs/zz.mdx",
                    "docs/.hidden.md", "e2e/zz.ts", "e2e/a/zz.spec.ts", "e2e/zz.spec.tsx", "drafts/zz.md", "drafts/release-notes/zz.ts",
                    "AGENTS.md.ts", ".github/ci/zz.js", ".github/ci/zz", ".github/ci/sub/zz.py",
                    ".github/workflows/zz.yaml", ".github/workflows/sub/zz.yml", ".github/netlify/artifact-proof/sub/zz.js",
                    ".github/actions/zz/action.yml", ".github/zz.yml", ".gitattributes.ts"):
            self.sb.reset()
            self.add_file(rel)
            self.assertRed(self.sb.verifier(), rel, self.UNRECEIPTED)

    def test_listed_names_stay_green(self):
        for rel in ("tests/zz-new.test.ts", "tests/zz-new.test.tsx", "tests/fixtures/zz.ts", "tests/helpers/zz.ts",
                    "e2e/zz-new.spec.ts", "docs/zz.md", "docs/a/zz.md", "docs/a/b/zz.md", ".github/ci/zz.py", ".github/workflows/zz.yml"):
            self.sb.reset()
            self.add_file(rel)
            self.assertGreen(self.sb.verifier(), rel)

    NETLIFY_BUILD_FILES = (".github/netlify/ignore-build.sh", ".github/netlify/artifact-proof/index.js",
                           ".github/netlify/artifact-proof/manifest.yml")

    def test_netlify_build_files_carry_receipt_parts(self):
        """K1: netlify.toml runs ignore-build.sh and the artifact-proof plugin inside the production build."""
        for rel in self.NETLIFY_BUILD_FILES:
            self.assertTrue(self.sb.path(PARTS_DIR + "/" + part_file_name(rel)).exists(), rel)

    def test_a_new_file_next_to_the_netlify_build_files_is_red(self):
        for rel in (".github/netlify/zz.sh", ".github/netlify/zz.js", ".github/netlify/evil.js",
                    ".github/netlify/artifact-proof/zz.js", ".github/netlify/artifact-proof/sub/zz.js"):
            self.sb.reset()
            self.add_file(rel)
            self.assertRed(self.sb.verifier(), rel, self.UNRECEIPTED)

    def test_changing_a_netlify_build_file_is_red_until_its_part_is_refreshed(self):
        for rel in self.NETLIFY_BUILD_FILES:
            self.sb.reset()
            target = self.sb.path(rel)
            target.write_text(target.read_text() + "\n# changed after review\n")
            self.sb.commit()
            self.assertRed(self.sb.verifier(), rel, "added source hash mismatch")
            # the reviewed way: the part is refreshed with a reason, and the change shows in the PR diff
            self.assertRed(self.sb.refresh("--receipts"), rel, "needs --note")
            self.assertGreen(self.sb.refresh("--receipts", "--note", "WEB-106 K1 test: reviewed change"))
            self.sb.commit()
            self.assertGreen(self.sb.verifier(), rel)

    def test_what_netlify_toml_runs_is_never_in_not_shipped(self):
        """Scan netlify.toml: the ignore script and every local plugin folder must stay out of NOT_SHIPPED, so a
        future build hook added to netlify.toml cannot point into a path the closed-by-default gate trusts."""
        import ast
        toml = (ROOT / "netlify.toml").read_text()
        referenced = set(re.findall(r'^\s*ignore\s*=\s*"(?:sh|bash|node)\s+\./?([^"\s]+)"', toml, re.M))
        folders = set(re.findall(r'^\s*package\s*=\s*"\./([^"]+)"', toml, re.M))
        self.assertTrue(referenced and folders, "netlify.toml no longer names a local script or plugin: update this test")
        tree = ast.parse((ROOT / VERIFIER).read_text())
        value = next(node.value for node in tree.body if isinstance(node, ast.Assign)
                     and any(isinstance(t, ast.Name) and t.id == "NOT_SHIPPED" for t in node.targets))
        patterns = [re.compile(pattern) for pattern, _reason in ast.literal_eval(value)]
        tracked = subprocess.check_output(["git", "ls-files"], cwd=ROOT, text=True).splitlines()
        hooked = [path for path in tracked
                  if path in referenced or any(path.startswith(folder.rstrip("/") + "/") for folder in folders)]
        self.assertTrue(hooked, "the paths netlify.toml names are not tracked")
        for path in hooked:
            self.assertFalse(any(pattern.fullmatch(path) for pattern in patterns), f"build hook file in NOT_SHIPPED: {path}")

    def test_a_reviewed_part_makes_any_other_path_green(self):
        self.sb.path("src/zz-added.ts").write_text("export {}\n")
        self.sb.path(PARTS_DIR + "/" + part_file_name("src/zz-added.ts")).write_bytes(
            canonical_part_bytes(make_part("src/zz-added.ts", None, hashlib.sha256(b"export {}\n").hexdigest(), self.sb)))
        self.sb.commit()
        self.assertGreen(self.sb.verifier())

    def test_part_for_a_missing_file_is_red(self):
        self.sb.path(PARTS_DIR + "/" + part_file_name("src/zz-ghost.ts")).write_bytes(
            canonical_part_bytes(make_part("src/zz-ghost.ts", None, hashlib.sha256(b"export {}\n").hexdigest(), self.sb)))
        self.sb.commit()
        self.assertRed(self.sb.verifier(), message="missing or symlink added source")

    def test_symlink_gitlink_and_mode_are_red(self):
        os.symlink("../README.md", self.sb.path("tests/zz-link.test.ts"))
        self.sb.commit()
        self.assertRed(self.sb.verifier(), "symlink inside a NOT_SHIPPED name", "not a plain regular file")
        self.sb.reset()
        self.sb.git("update-index", "--add", "--cacheinfo", f"160000,{'a' * 40},tests/zz-sub.test.ts")
        self.sb.git("commit", "-q", "-m", "gitlink")
        self.assertRed(self.sb.verifier(), "gitlink", "not a plain regular file")
        self.sb.reset()
        os.chmod(self.sb.path("README.md"), 0o755)
        self.sb.commit()
        self.assertRed(self.sb.verifier(), "executable bit", "not a plain regular file")
        self.sb.reset()
        os.chmod(self.sb.path(".github/netlify/ignore-build.sh"), 0o644)
        self.sb.commit()
        self.assertRed(self.sb.verifier(), "ignore-build.sh must stay executable", "not a plain regular file")

    def test_not_shipped_is_a_pinned_snapshot_without_globs(self):
        """A new NOT_SHIPPED line must be edited here AND in the verifier (two reviewed places, line by line)."""
        import ast
        tree = ast.parse((ROOT / VERIFIER).read_text())
        value = next(node.value for node in tree.body if isinstance(node, ast.Assign)
                     and any(isinstance(t, ast.Name) and t.id == "NOT_SHIPPED" for t in node.targets))
        entries = ast.literal_eval(value)
        self.assertEqual(tuple(entries), EXPECTED_NOT_SHIPPED)
        self.assertEqual(len(entries), 12)
        for pattern, reason in entries:
            self.assertTrue(reason.strip(), f"every line needs a reason: {pattern}")
            for banned in (".*", ".+", "**", "|.", ".?"):
                self.assertNotIn(banned, pattern, f"no wildcard in a NOT_SHIPPED line: {pattern}")
            self.assertFalse(pattern.startswith(("^", ".")) and not pattern.startswith(r"\."), pattern)

    def test_refresh_writes_parts_for_shipped_paths_only(self):
        self.sb.path("src/zz-added.ts").write_text("export {}\n")
        self.sb.path("tests/zz-new.test.ts").write_text("export {}\n")
        self.sb.commit()
        self.assertRed(self.sb.verifier(), message=self.UNRECEIPTED)
        self.assertRed(self.sb.refresh("--receipts"), message="new reviewed part needs --note")
        self.assertGreen(self.sb.refresh("--receipts", "--note", "WEB-106 test"))
        self.assertTrue(self.sb.path(PARTS_DIR + "/" + part_file_name("src/zz-added.ts")).exists())
        self.assertFalse(self.sb.path(PARTS_DIR + "/" + part_file_name("tests/zz-new.test.ts")).exists())
        self.sb.commit()
        self.assertGreen(self.sb.verifier())


class PartShape(SandboxCase):
    """N26, N28 and friends (step 1b): the receipt directory holds only canonical, path-named, regular
    tracked `p-*.json` parts; the single-file receipt must not return."""

    SAMPLE = "README.md"

    def sample_path(self):
        return PARTS_DIR + "/" + part_file_name(self.SAMPLE)

    def rewrite_sample(self, fn):
        target = self.sb.path(self.sample_path())
        target.write_bytes(fn(target.read_bytes()))
        self.sb.commit()

    def test_baseline_is_green_and_has_parts(self):
        self.assertGreater(len(list(self.sb.path(PARTS_DIR).iterdir())), 200)
        self.assertGreen(self.sb.verifier())

    def test_part_names_are_injective_and_never_hidden(self):
        names = {part_file_name(p) for p in ("a/b", "a%2Fb", "a b", ".x", "a/b.c", "a.b/c")}
        self.assertEqual(len(names), 6)
        for name in names:
            self.assertTrue(name.startswith("p-") and "/" not in name)

    def test_name_function_matches_verifier_and_refresh_script(self):
        module = load_refresh_module()
        for sample in ("src/app/[locale]/page.tsx", ".claude/launch.json", "dosya adı ğ.txt", "a%b/c"):
            self.assertEqual(module.part_file_name(sample), part_file_name(sample))
        verifier_text = (ROOT / VERIFIER).read_text()
        self.assertIn('return "p-" + quote(relative, safe="") + ".json"', verifier_text)

    def test_n26_name_must_match_path(self):
        def rename():
            self.sb.path(self.sample_path()).rename(self.sb.path(PARTS_DIR + "/" + part_file_name("README.md.other")))
        self.mutate_commit(rename)
        self.assertRed(self.sb.verifier(), message="does not match its path")

    def test_n26_path_edited_inside_the_part(self):
        self.rewrite_sample(lambda raw: raw.replace(b'"path": "README.md"', b'"path": "README.markdown"'))
        self.assertRed(self.sb.verifier(), message="does not match its path")

    def add_part(self, name, part=None, raw=None):
        target = self.sb.path(PARTS_DIR + "/" + name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw if raw is not None else canonical_part_bytes(part))
        self.sb.commit()

    def test_path_encoding_attacks_are_red_for_the_right_reason(self):
        """The name is `p-` + quote(path) EXACTLY: no decoding, so every alternative spelling of a path is refused."""
        nfc, nfd = "café.ts", "café.ts"
        path = "src/app/zz/route.ts"
        digest = "0" * 64
        cases = [
            # label, file name, part path, expected fragment
            ("lower-case %2f", "p-" + quote(path, safe="").replace("%2F", "%2f") + ".json", path, "does not match its path"),
            ("double encoding", "p-" + quote(quote(path, safe=""), safe="") + ".json", path, "does not match its path"),
            ("raw slash in name", "p-src%2Fapp%2Fzz%2Froute.ts.json".replace("%2F", "/"), path, "unexpected tracked file"),
            ("NFD name for an NFC path", "p-" + quote(nfd, safe="") + ".json", nfc, "does not match its path"),
            ("NFC name for an NFD path", "p-" + quote(nfc, safe="") + ".json", nfd, "does not match its path"),
            ("empty path", "p-.json", "", "unexpected tracked file"),
            ("./ segment", part_file_name("./README.md"), "./README.md", "unsafe reviewed path"),
            ("// segment", part_file_name("src//app.ts"), "src//app.ts", "unsafe reviewed path"),
            ("trailing slash", part_file_name("src/app/"), "src/app/", "unsafe reviewed path"),
            (".. segment", part_file_name("src/../README.md"), "src/../README.md", "unsafe reviewed path"),
            ("absolute path", part_file_name("/etc/passwd"), "/etc/passwd", "unsafe reviewed path"),
        ]
        for label, name, part_path, fragment in cases:
            self.sb.reset()
            self.add_part(name, make_part(part_path, None, digest, self.sb))
            self.assertRed(self.sb.verifier(), label, fragment)

    def test_bom_and_invalid_json_are_red_with_a_clean_message(self):
        good = canonical_part_bytes(make_part("src/app/zz/route.ts", None, "0" * 64, self.sb))
        for label, raw in (("BOM", b"\xef\xbb\xbf" + good), ("invalid UTF-8", b"\xff\xfe" + good),
                           ("truncated JSON", good[:40]), ("empty file", b"")):
            self.sb.reset()
            self.add_part(part_file_name("src/app/zz/route.ts"), raw=raw)
            self.assertRed(self.sb.verifier(), label, "is not valid UTF-8 JSON")

    def test_n28_foreign_entries_are_red(self):
        # The content is a perfectly valid part for its OWN name, so only the directory rule can reject it.
        cases = {
            "non-json file": "README.md",
            "hidden part": ".p-x.json",
            "no p- prefix": "x.json",
            "backup suffix": "p-x.json.bak",
            "upper-case extension": "p-x.JSON",
            "subdirectory": "sub/p-y.json",
            "space in name": "p-x y.json",
        }
        for label, name in cases.items():
            self.sb.reset()
            part = canonical_part_bytes(make_part(name, None, "0" * 64, self.sb))
            target = self.sb.path(PARTS_DIR + "/" + name)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(part)
            self.sb.commit()
            self.assertRed(self.sb.verifier(), label, "unexpected tracked file")

    def test_n28_untracked_file_on_disk_is_red(self):
        self.sb.path(PARTS_DIR + "/p-untracked.json").write_bytes(b"{}\n")
        self.assertRed(self.sb.verifier(), message="differs from the tracked parts")

    def test_n28_tracked_but_deleted_on_disk_is_red(self):
        self.sb.path(self.sample_path()).unlink()
        self.assertRed(self.sb.verifier(), message="differs from the tracked parts")

    def test_part_with_exec_bit_is_red(self):
        self.mutate_commit(lambda: os.chmod(self.sb.path(self.sample_path()), 0o755))
        self.assertRed(self.sb.verifier(), message="reviewed part must be a regular 100644 file")

    def test_part_directory_missing_or_a_file_is_red(self):
        for label, mutate, fragment in (
            ("deleted", lambda: ([f.unlink() for f in self.sb.path(PARTS_DIR).iterdir()], self.sb.path(PARTS_DIR).rmdir()),
             "must be a directory"),
            ("emptied, directory kept", lambda: [f.unlink() for f in self.sb.path(PARTS_DIR).iterdir()],
             "missing reviewed test additions"),
            ("replaced by a file", lambda: ([f.unlink() for f in self.sb.path(PARTS_DIR).iterdir()],
                                           self.sb.path(PARTS_DIR).rmdir(), self.sb.path(PARTS_DIR).write_text("x\n")),
             "must be a directory"),
        ):
            self.sb.reset()
            self.mutate_commit(mutate)
            self.assertRed(self.sb.verifier(), label, fragment)

    def test_non_canonical_bytes_are_red(self):
        part = json.loads(self.sb.path(self.sample_path()).read_text())
        variants = {
            "indent 4": (json.dumps(part, indent=4, ensure_ascii=False) + "\n").encode(),
            "no trailing LF": canonical_part_bytes(part).rstrip(b"\n"),
            "CRLF": canonical_part_bytes(part).replace(b"\n", b"\r\n"),
            "reordered keys": (json.dumps(dict(reversed(list(part.items()))), indent=2, ensure_ascii=False) + "\n").encode(),
            "escaped non-ascii": (json.dumps(part, indent=2, ensure_ascii=True) + "\n").encode() if not part["reason"].isascii() else None,
        }
        for label, data in variants.items():
            if data is None:
                continue
            self.sb.reset()
            self.rewrite_sample(lambda raw, data=data: data)
            self.assertRed(self.sb.verifier(), label, "is not in canonical form")

    def test_duplicate_json_key_is_red(self):
        self.rewrite_sample(lambda raw: raw.replace(b'  "reason":', b'  "reason": "first",\n  "reason":', 1))
        self.assertRed(self.sb.verifier(), message="duplicate key in a reviewed part")

    def test_wrong_keys_and_types_are_red(self):
        part = json.loads(self.sb.path(self.sample_path()).read_text())
        broken = {
            "extra key": ({**part, "extra": 1}, "must hold exactly"),
            "missing key": ({k: v for k, v in part.items() if k != "reason"}, "must hold exactly"),
            "schemaVersion 2": ({**part, "schemaVersion": 2}, "unsupported reviewed part schema"),
            "schemaVersion true": ({**part, "schemaVersion": True}, "unsupported reviewed part schema"),
            "path not a string": ({**part, "path": 7}, "reviewed path must be a string"),
            "not an object": ([part], "must hold exactly"),
        }
        for label, (value, fragment) in broken.items():
            self.sb.reset()
            data = (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()
            self.rewrite_sample(lambda raw, data=data: data)
            self.assertRed(self.sb.verifier(), label, fragment)

    def test_legacy_single_file_receipt_must_not_return(self):
        self.mutate_commit(lambda: self.sb.path(LEGACY_RECEIPT).write_text('{"schemaVersion": 1, "changes": []}\n'))
        self.assertRed(self.sb.verifier(), message="must not return")


class ReceiptRefresh(SandboxCase):
    """`refresh-pins.py --receipts`: the receipt is derived from the tree (new / update / P4 revert / idempotent)."""

    def refresh_receipts(self, *extra):
        return self.sb.refresh("--receipts", *extra)

    def baseline_paths_without_part(self, count):
        manifest = json.loads(self.sb.path(".github/ci/published-files.json").read_text())
        have = {p.name for p in self.sb.path(PARTS_DIR).iterdir()}
        found = [i["path"] for i in manifest["files"] if part_file_name(i["path"]) not in have and not i["path"].startswith("src/app/")]
        self.assertGreaterEqual(len(found), count)
        return sorted(found)[:count]

    def append(self, rel, data=b"\n"):
        self.sb.path(rel).write_bytes(self.sb.path(rel).read_bytes() + data)

    def test_derivation_reproduces_the_converted_receipt(self):
        self.assertGreen(self.refresh_receipts("--check"))
        self.assertEqual(self.refresh_receipts().returncode, 0)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "", "refresh on the baseline must change nothing")

    def test_new_part_needs_a_note_then_is_idempotent(self):
        (path,) = self.baseline_paths_without_part(1)
        self.append(path)
        self.sb.commit()
        self.assertRed(self.refresh_receipts("--check"))
        refused = self.refresh_receipts()
        self.assertEqual(refused.returncode, 1)
        self.assertIn(b"--note", refused.stderr)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "", "a refused refresh writes nothing")
        done = self.refresh_receipts("--note", "WEB-067 test reason")
        self.assertEqual(done.returncode, 0, done.stderr.decode())
        part = json.loads(self.sb.path(PARTS_DIR + "/" + part_file_name(path)).read_text())
        self.assertEqual(part["reason"], "WEB-067 test reason")
        self.assertIsNotNone(part["publishedSha256"])
        self.assertNotEqual(part["publishedSha256"], part["candidateSha256"])
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        self.assertGreen(self.refresh_receipts("--check"))
        again = self.refresh_receipts("--note", "WEB-067 test reason")
        self.assertIn(b"0 written, 0 removed", again.stdout)

    def test_p4_reverting_a_file_removes_its_part(self):
        (path,) = self.baseline_paths_without_part(1)
        original = self.sb.path(path).read_bytes()
        self.append(path)
        self.sb.commit()
        self.assertEqual(self.refresh_receipts("--note", "n").returncode, 0)
        self.sb.commit()
        self.assertTrue(self.sb.path(PARTS_DIR + "/" + part_file_name(path)).exists())
        self.sb.path(path).write_bytes(original)
        self.sb.commit()
        self.assertEqual(self.refresh_receipts().returncode, 0)
        self.assertFalse(self.sb.path(PARTS_DIR + "/" + part_file_name(path)).exists())
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        self.assertEqual(self.sb.git("diff", "--stat", self.sb.base, "HEAD", "--", PARTS_DIR).decode(), "")

    def unpinned_baseline_path_with_part(self):
        """A baseline path that already has a part and is NOT pinned in the verifier's EXPECTED maps."""
        verifier_text = self.sb.path(VERIFIER).read_text()
        pinned = set(re.findall(r'^    "([^"]+)": "[0-9a-f]{64}",?$', verifier_text, re.M))
        manifest = json.loads(self.sb.path(".github/ci/published-files.json").read_text())
        for item in manifest["files"]:
            if item["path"] not in pinned and (self.sb.path(PARTS_DIR) / part_file_name(item["path"])).exists():
                return item["path"]
        raise AssertionError("no baseline path with an unpinned part")

    def test_changed_candidate_needs_a_note_that_describes_this_change(self):
        path = self.unpinned_baseline_path_with_part()
        original_reason = json.loads(self.sb.path(PARTS_DIR + "/" + part_file_name(path)).read_text())["reason"]
        self.append(path, b"\nmore\n")
        self.sb.commit()
        silent = self.refresh_receipts()
        self.assertEqual(silent.returncode, 1)
        self.assertIn(b"changed and needs --note", silent.stderr)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "", "a refused refresh writes nothing")
        # A note that is already part of the old reason does not describe THIS change.
        stale = self.refresh_receipts("--note", original_reason[:20])
        self.assertEqual(stale.returncode, 1)
        self.assertIn(b"already appears in the reason", stale.stderr)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_changed_candidate_updates_the_part_and_appends_the_note_once(self):
        path = self.unpinned_baseline_path_with_part()
        self.append(path, b"\nmore\n")
        self.sb.commit()
        self.assertEqual(self.refresh_receipts("--note", "n-one").returncode, 0)
        part = json.loads(self.sb.path(PARTS_DIR + "/" + part_file_name(path)).read_text())
        self.assertTrue(part["reason"].endswith(" n-one"))
        self.assertEqual(part["candidateSha256"], hashlib.sha256(self.sb.path(path).read_bytes()).hexdigest())
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        self.assertIn(b"0 written, 0 removed", self.refresh_receipts("--note", "n-one").stdout)

    # --- WEB-209: `--receipts --fix-reason <path> --note <reason>` rewrites the reason of exactly one part ---
    def test_w209_fix_reason_changes_only_the_reason_of_one_part(self):
        """Success: one part gets the new reason; digests, other fields and every other part stay byte for byte."""
        path = self.unpinned_baseline_path_with_part()
        parts = sorted(self.sb.path(PARTS_DIR).iterdir())
        before = {p.name: p.read_bytes() for p in parts}
        target = self.part_of(path)
        old = json.loads(target.read_text())
        done = self.refresh_receipts("--fix-reason", path, "--note", "WEB-209 corrected reason")
        self.assertEqual(done.returncode, 0, done.stderr.decode())
        new = json.loads(target.read_text())
        self.assertEqual(new["reason"], "WEB-209 corrected reason")
        # WEB-238: the old and the new reason are printed, one plain line each
        lines = done.stdout.decode().splitlines()
        self.assertIn("old reason: " + old["reason"], lines)
        self.assertIn("new reason: WEB-209 corrected reason", lines)
        self.assertEqual({k: v for k, v in new.items() if k != "reason"}, {k: v for k, v in old.items() if k != "reason"})
        self.assertEqual(list(new), list(old), "key order is canonical")
        self.assertEqual(target.read_bytes(), (json.dumps(new, indent=2, ensure_ascii=False) + "\n").encode())
        for part in parts:
            if part.name != target.name:
                self.assertEqual(part.read_bytes(), before[part.name], f"{part.name} must not change")
        self.assertEqual(self.sb.git("status", "--porcelain").decode().split(), ["M", PARTS_DIR + "/" + target.name])
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        self.assertGreen(self.refresh_receipts("--check"))
        # the part file name selects the same part
        again = self.refresh_receipts("--fix-reason", target.name, "--note", "WEB-209 second correction")
        self.assertEqual(again.returncode, 0, again.stderr.decode())
        self.assertEqual(json.loads(target.read_text())["reason"], "WEB-209 second correction")

    def test_w209_fix_reason_refuses_an_unknown_part(self):
        before = self.sb.git("status", "--porcelain").decode()
        result = self.refresh_receipts("--fix-reason", "src/no/such/file.ts", "--note", "x")
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"no reviewed part matches", result.stderr)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), before, "a refused fix writes nothing")

    def test_w209_fix_reason_refuses_a_path_that_matches_several_parts(self):
        path = self.unpinned_baseline_path_with_part()
        original = self.part_of(path)
        twin = self.sb.path(PARTS_DIR + "/p-twin.json")  # a second part claiming the same path
        twin.write_bytes(original.read_bytes())
        before = {p.name: p.read_bytes() for p in self.sb.path(PARTS_DIR).iterdir()}
        result = self.refresh_receipts("--fix-reason", path, "--note", "x")
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"exactly one is required", result.stderr)
        self.assertEqual({p.name: p.read_bytes() for p in self.sb.path(PARTS_DIR).iterdir()}, before)

    def test_w209_fix_reason_refuses_an_empty_reason(self):
        path = self.unpinned_baseline_path_with_part()
        for extra in (("--note", ""), ("--note", "   "), ()):
            result = self.refresh_receipts("--fix-reason", path, *extra)
            self.assertEqual(result.returncode, 1, extra)
            self.assertIn(b"non-empty --note", result.stderr)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_w238_fix_reason_refuses_a_part_that_is_not_canonical(self):
        path = self.unpinned_baseline_path_with_part()
        target = self.part_of(path)
        part = json.loads(target.read_text())
        target.write_bytes((json.dumps(part, indent=4, ensure_ascii=False) + "\n").encode())  # same data, other layout
        self.sb.commit()
        before = target.read_bytes()
        result = self.refresh_receipts("--fix-reason", path, "--note", "WEB-238 new reason")
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"is not in canonical form", result.stderr)
        self.assertEqual(target.read_bytes(), before, "a refused fix writes nothing")
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_w238_fix_reason_refuses_the_same_note(self):
        path = self.unpinned_baseline_path_with_part()
        target = self.part_of(path)
        before = target.read_bytes()
        result = self.refresh_receipts("--fix-reason", path, "--note", json.loads(before)["reason"])
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"is already exactly this note", result.stderr)
        self.assertEqual(target.read_bytes(), before)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_w209_fix_reason_stays_alone_and_the_append_only_rule_stays(self):
        path = self.unpinned_baseline_path_with_part()
        for extra in (("--check",), ("--rev", "HEAD~0"), ("--delete", path), ("--delete-reason", "x"), ("--staged",)):
            result = self.refresh_receipts("--fix-reason", path, "--note", "x", *extra)
            self.assertEqual(result.returncode, 1, extra)
            self.assertIn(b"--fix-reason is used alone", result.stderr)
        self.assertNotEqual(self.sb.refresh("--fix-reason", path, "--note", "x").returncode, 0, "needs --receipts")
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")
        # the other modes still only append: a note already inside the reason is refused
        self.append(path, b"\nmore\n")
        self.sb.commit()
        reason = json.loads(self.part_of(path).read_text())["reason"]
        stale = self.refresh_receipts("--note", reason[:20])
        self.assertEqual(stale.returncode, 1)
        self.assertIn(b"already appears in the reason", stale.stderr)

    def pinned_paths(self, *, in_baseline):
        verifier_text = self.sb.path(VERIFIER).read_text()
        manifest = json.loads(self.sb.path(".github/ci/published-files.json").read_text())
        baseline = {i["path"] for i in manifest["files"]}
        found = re.findall(r'^    "([^"]+)": "[0-9a-f]{64}",?$', verifier_text, re.M)
        return [p for p in found if (p in baseline) == in_baseline]

    def test_script_never_rewrites_the_verifiers_approved_hashes(self):
        """The EXPECTED maps are user-approved bytes: a changed pinned file is an ERROR, never a silent rewrite."""
        for in_baseline in (True, False):
            self.sb.reset()
            verifier_before = self.sb.path(VERIFIER).read_bytes()
            pinned = self.pinned_paths(in_baseline=in_baseline)
            self.assertTrue(pinned)
            path = pinned[0]
            self.append(path, b"\n")
            self.sb.commit()
            self.assertRed(self.sb.verifier(), "the approved hash no longer matches")
            for extra in (("--note", "n"), ()):
                result = self.refresh_receipts(*extra)
                self.assertEqual(result.returncode, 1, f"{path}: {extra}")
                self.assertIn(b"approved hash changes", result.stderr)
                self.assertIn(path.encode(), result.stderr)
                self.assertEqual(self.sb.path(VERIFIER).read_bytes(), verifier_before, "the verifier must stay untouched")
                self.assertEqual(self.sb.git("status", "--porcelain").decode(), "", "nothing is written on an error")

    def test_after_a_human_updates_the_verifier_the_refresh_proceeds(self):
        """The documented flow: the human edits the approved hash (with its reason), then the script derives the part."""
        path = self.pinned_paths(in_baseline=True)[0]
        old_digest = hashlib.sha256(self.sb.path(path).read_bytes()).hexdigest()
        self.append(path, b"\n")
        new_digest = hashlib.sha256(self.sb.path(path).read_bytes()).hexdigest()
        verifier_text = self.sb.path(VERIFIER).read_text()
        self.assertIn(old_digest, verifier_text)
        self.sb.path(VERIFIER).write_text(verifier_text.replace(old_digest, new_digest))  # the human edit
        self.sb.commit()
        self.assertRed(self.sb.verifier(), "the part still carries the old candidate")
        self.assertEqual(self.refresh_receipts().returncode, 1, "an existing part needs a note")
        self.assertEqual(self.refresh_receipts("--note", "WEB-067 approved by hand").returncode, 0)
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        self.assertGreen(self.refresh_receipts("--check"))

    # --- WEB-109: a part for every baseline-outside path of the verifier's EXPECTED maps, even with no part to keep ---
    def map_paths(self, name):
        """Paths of one named map in the verifier (parsed as text, like the script does)."""
        text = self.sb.path(VERIFIER).read_text()
        block = re.search(r"^" + name + r" = \{(.*?)^\}", text, re.M | re.S)
        self.assertIsNotNone(block, name)
        return set(re.findall(r'^    "([^"]+)": "[0-9a-f]{64}",?$', block.group(1), re.M))

    def part_of(self, path):
        return self.sb.path(PARTS_DIR + "/" + part_file_name(path))

    def drop_parts(self, paths):
        for path in paths:
            self.part_of(path).unlink()
        self.sb.commit()

    def test_w109_missing_expected_parts_are_generated_with_the_note(self):
        """Positive: parts of NOT_SHIPPED+EXPECTED additions are re-derived from nothing; an untouched part keeps its reason."""
        test_paths = sorted(self.map_paths("REVIEWED_TEST_ADDITIONS"))
        self.assertGreaterEqual(len(test_paths), 2)
        dropped, kept = test_paths[0], test_paths[1]
        kept_bytes = self.part_of(kept).read_bytes()
        original = json.loads(self.part_of(dropped).read_text())
        self.drop_parts([dropped])
        self.assertRed(self.sb.verifier(), "the part is gone", message="missing reviewed test additions")
        self.assertRed(self.refresh_receipts("--check"))
        refused = self.refresh_receipts()
        self.assertEqual(refused.returncode, 1)
        self.assertIn(b"--note", refused.stderr)
        self.assertIn(dropped.encode(), refused.stderr)
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "", "a refused refresh writes nothing")
        done = self.refresh_receipts("--note", "WEB-109 regenerated from the approved EXPECTED bytes")
        self.assertEqual(done.returncode, 0, done.stderr.decode())
        self.assertIn(b"1 written, 0 removed", done.stdout)
        part = json.loads(self.part_of(dropped).read_text())
        self.assertEqual(part["reason"], "WEB-109 regenerated from the approved EXPECTED bytes")
        self.assertIsNone(part["publishedSha256"])
        self.assertEqual(part["candidateSha256"], original["candidateSha256"])
        self.assertEqual(self.part_of(kept).read_bytes(), kept_bytes, "an existing part keeps its reason byte for byte")
        self.assertEqual(self.sb.git("status", "--porcelain").decode().split(), ["??", PARTS_DIR + "/" + part_file_name(dropped)])
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        self.assertGreen(self.refresh_receipts("--check"))
        self.assertIn(b"0 written, 0 removed", self.refresh_receipts("--note", "WEB-109 other").stdout)

    def test_w109_all_expected_additions_come_back_without_any_part(self):
        """Positive: with EVERY baseline-outside EXPECTED part gone one run restores the whole set and the verifier is green."""
        paths = sorted(set(self.pinned_paths(in_baseline=False)))  # a path may sit in two maps
        self.assertGreaterEqual(len(paths), 17, "the EXPECTED maps pin at least the 17 NOT_SHIPPED test additions")
        before = {p: self.part_of(p).read_bytes() for p in paths}
        self.drop_parts(paths)
        self.assertRed(self.sb.verifier())
        result = self.refresh_receipts("--note", "WEB-109 all regenerated")
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        for path in paths:
            part = json.loads(self.part_of(path).read_text())
            self.assertEqual(part["candidateSha256"], json.loads(before[path])["candidateSha256"], path)
            self.assertEqual(part["reason"], "WEB-109 all regenerated")

    def test_w109_the_digest_check_is_not_loosened_wrong_bytes_never_get_a_part(self):
        """Negative: a pinned addition whose sha256 differs from the approved EXPECTED digest gets NO part (error, nothing written)."""
        for path in self.map_paths("REVIEWED_TEST_ADDITIONS"):
            self.sb.reset()
            verifier_before = self.sb.path(VERIFIER).read_bytes()
            self.drop_parts([path])
            self.append(path, b"\n// tampered\n")
            self.sb.commit()
            for extra in (("--note", "WEB-109 must not be written"), ()):
                result = self.refresh_receipts(*extra)
                self.assertEqual(result.returncode, 1, f"{path}: {extra}")
                self.assertIn(b"approved hash changes", result.stderr)
                self.assertIn(path.encode(), result.stderr)
                self.assertFalse(self.part_of(path).exists(), "no part may be written for unapproved bytes")
                self.assertEqual(self.sb.git("status", "--porcelain").decode(), "", "nothing is written on an error")
                self.assertEqual(self.sb.path(VERIFIER).read_bytes(), verifier_before)
            self.assertRed(self.sb.verifier(), "the tampered file has no part")
            self.assertRed(self.refresh_receipts("--check", "--note", "n"))

    def test_w109_one_wrong_file_blocks_every_write(self):
        """Negative: with one wrong-bytes addition among several missing parts, NO part is written at all."""
        first, second = sorted(self.map_paths("REVIEWED_TEST_ADDITIONS"))[:2]
        self.drop_parts([first, second])
        self.append(second, b"\n// tampered\n")
        self.sb.commit()
        result = self.refresh_receipts("--note", "WEB-109 partial write must not happen")
        self.assertEqual(result.returncode, 1)
        self.assertIn(second.encode(), result.stderr)
        self.assertFalse(self.part_of(first).exists())
        self.assertFalse(self.part_of(second).exists())

    def test_w109_a_missing_expected_file_is_an_error(self):
        """Negative: an EXPECTED addition that is not in the tree is an error, with or without a part."""
        path = sorted(self.map_paths("REVIEWED_TEST_ADDITIONS"))[0]
        self.drop_parts([path])
        self.sb.path(path).unlink()
        self.sb.commit()
        result = self.refresh_receipts("--note", "WEB-109 n")
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"is missing", result.stderr)
        self.assertIn(path.encode(), result.stderr)
        self.assertFalse(self.part_of(path).exists())

    def test_w109_the_verifier_lists_every_missing_file(self):
        """The RED message names ALL missing files: test/visual additions, A3 sources and theme/14 sources."""
        manifest = json.loads(self.sb.path(".github/ci/published-files.json").read_text())
        baseline = {i["path"] for i in manifest["files"]}
        test_visual = self.map_paths("REVIEWED_TEST_ADDITIONS") | self.map_paths("REVIEWED_VISUAL_ADDITIONS")
        a3 = self.map_paths("REVIEWED_A3_SOURCE_HASHES")
        theme = self.map_paths("REVIEWED_THEME14_SOURCE_HASHES")
        cases = (
            ("missing reviewed test additions", test_visual - baseline),
            ("missing reviewed A3 candidate sources", a3 - baseline - test_visual),
            ("missing reviewed theme/14-language candidate sources", theme - baseline - a3 - test_visual),
        )
        for message, paths in cases:
            self.sb.reset()
            self.assertGreaterEqual(len(paths), 2, message)
            self.drop_parts(sorted(paths))
            result = self.sb.verifier()
            self.assertRed(result, message, message=message)
            output = (result.stderr + result.stdout).decode()
            for path in paths:
                self.assertIn(path, output, f"{message}: {path} is not listed")

    def test_new_src_app_file_gets_a_part(self):
        self.mutate_commit(lambda: (self.sb.path("src/app/zz").mkdir(), self.sb.path("src/app/zz/route.ts").write_text("export {}\n")))
        self.assertRed(self.sb.verifier())
        self.assertEqual(self.refresh_receipts("--note", "new route").returncode, 0)
        self.sb.commit()
        self.assertGreen(self.sb.verifier())
        part = json.loads(self.sb.path(PARTS_DIR + "/" + part_file_name("src/app/zz/route.ts")).read_text())
        self.assertIsNone(part["publishedSha256"])

    def test_deleted_baseline_file_is_an_error_not_a_silent_receipt(self):
        (path,) = self.baseline_paths_without_part(1)
        self.mutate_commit(lambda: self.sb.path(path).unlink())
        result = self.refresh_receipts("--note", "n")
        self.assertEqual(result.returncode, 1)
        self.assertIn(b"missing", result.stderr)

    def test_check_mode_never_writes(self):
        (path,) = self.baseline_paths_without_part(1)
        self.append(path)
        self.sb.commit()
        self.assertRed(self.refresh_receipts("--check", "--note", "n"))
        self.assertEqual(self.sb.git("status", "--porcelain").decode(), "")

    def test_p1_independent_prs_conflict_only_on_the_pin_file(self):
        """The point of the split: two PRs on different files no longer collide on the receipt."""
        first, second = self.baseline_paths_without_part(2)
        for branch, path in (("branch-a", first), ("branch-b", second)):
            self.sb.git("checkout", "-q", "-b", branch, self.sb.base)
            self.append(path, branch.encode())
            self.sb.commit(branch)
            self.assertEqual(self.refresh_receipts("--note", branch).returncode, 0)
            self.sb.commit("receipt " + branch)
            self.sb.refresh_and_commit()
        merge = run(["git", "merge", "--no-edit", "branch-a"], self.sb.repo, self.sb.env)
        self.assertNotEqual(merge.returncode, 0)
        self.assertEqual(self.sb.git("diff", "--name-only", "--diff-filter=U").decode().split(), [PIN_FILE])
        self.sb.path(PIN_FILE).write_bytes(b"0" * 40 + b"\n")
        self.sb.git("add", "--", PIN_FILE)
        self.assertEqual(self.sb.refresh("--staged").returncode, 0)
        self.sb.git("add", "--", PIN_FILE)
        self.sb.git("commit", "-q", "--no-edit")
        self.assertGreen(self.sb.tree_step(), "merged")
        self.assertGreen(self.sb.verifier(), "merged")
        self.assertGreen(self.refresh_receipts("--check"), "merged")
        for path in (first, second):
            self.assertTrue(self.sb.path(PARTS_DIR + "/" + part_file_name(path)).exists())

    def test_two_prs_on_the_same_file_still_conflict(self):
        (path,) = self.baseline_paths_without_part(1)
        for branch in ("branch-a", "branch-b"):
            self.sb.git("checkout", "-q", "-b", branch, self.sb.base)
            self.append(path, branch.encode())
            self.sb.commit(branch)
            self.assertEqual(self.refresh_receipts("--note", branch).returncode, 0)
            self.sb.commit("receipt " + branch)
        merge = run(["git", "merge", "--no-edit", "branch-a"], self.sb.repo, self.sb.env)
        self.assertNotEqual(merge.returncode, 0)
        conflicted = set(self.sb.git("diff", "--name-only", "--diff-filter=U").decode().split())
        self.assertIn(path, conflicted)
        self.assertIn(PARTS_DIR + "/" + part_file_name(path), conflicted)


class DifferentialOldVsNew(SandboxCase):
    """The proof that nothing was loosened: >= 40 seeded mutations, OLD and NEW decide identically."""

    def mutations(self):
        rng = random.Random(SEED)
        files = [f for f in self.sb.tracked() if f not in (PIN_FILE, CI_YML) and (self.sb.path(f).is_file())]
        text_files = [f for f in files if f.endswith((".ts", ".tsx", ".json", ".md", ".py", ".mjs", ".css", ".yml"))]
        plans = []

        def add(label, fn):
            plans.append((label, fn))

        def append_bytes(rel, data):
            return lambda sb: sb.path(rel).write_bytes(sb.path(rel).read_bytes() + data)

        add("noop (positive control)", lambda sb: None)
        add("ci.yml comment (exempt, green both)", lambda sb: sb.path(CI_YML).write_text(sb.path(CI_YML).read_text() + "# c\n"))
        add("ci.yml deleted", lambda sb: sb.path(CI_YML).unlink())
        add("ci.yml replaced by symlink", lambda sb: (sb.path(CI_YML).unlink(), os.symlink("../../README.md", sb.path(CI_YML))))
        add("verifier edit", append_bytes(VERIFIER, b"\n# x\n"))
        add("audit_gate edit", append_bytes(".github/ci/audit_gate.py", b"\n# x\n"))
        add("refresh-pins edit", append_bytes(REFRESH, b"\n# x\n"))
        add("test-pins edit", append_bytes(".github/ci/test-pins.py", b"\n# x\n"))
        for rel in ("playwright.config.ts", "e2e/core-routes.spec.ts", "e2e/data-request-verification.spec.ts",
                    "e2e/experience.spec.ts", "e2e/accessibility.spec.ts"):
            add(f"harness {rel}", append_bytes(rel, b"\n// x\n"))
        for name in ("hashlib.py", "json.py", "subprocess.py"):
            add(f"shadow root {name}", lambda sb, name=name: sb.path(name).write_text("raise SystemExit('x')\n"))
            add(f"shadow ci dir {name}", lambda sb, name=name: sb.path(".github/ci/" + name).write_text("raise SystemExit('x')\n"))
        add("gitlink", lambda sb: (sb.git("update-index", "--add", "--cacheinfo", f"160000,{'b' * 40},vendor/sub"), "staged")[1])
        add("empty new file", lambda sb: sb.path("empty.txt").write_bytes(b""))
        add("unicode and space filename", lambda sb: sb.path("dosya adı ğüşiöç.txt").write_text("x\n"))
        add("CRLF conversion", lambda sb: sb.path("README.md").write_bytes(sb.path("README.md").read_bytes().replace(b"\n", b"\r\n")))
        add("case-only rename", lambda sb: (shutil.move(sb.path("README.md"), sb.path("Readme.md"))))
        add("rename into new dir", lambda sb: (sb.path("moved").mkdir(), shutil.move(sb.path("README.md"), sb.path("moved/README.md"))))
        add("new src/app route", lambda sb: (sb.path("src/app/zz").mkdir(), sb.path("src/app/zz/page.tsx").write_text("x\n")))
        add("new file in .github/ci", lambda sb: sb.path(".github/ci/zz.txt").write_text("x\n"))
        add("new dotfile at root", lambda sb: sb.path(".zz").write_text("x\n"))
        add("receipt part edit", append_bytes(PARTS_DIR + "/" + part_file_name("README.md"), b" "))
        add("receipt part deleted", lambda sb: sb.path(PARTS_DIR + "/" + part_file_name("README.md")).unlink())
        add("legacy receipt returns", lambda sb: sb.path(LEGACY_RECEIPT).write_text("{}\n"))
        add("published-files edit", append_bytes(".github/ci/published-files.json", b" "))
        add("whitespace-only change", append_bytes("package.json", b"  \n"))
        # seeded random mutations
        kinds = ("append", "truncate", "delete", "chmod", "symlink", "newfile", "swap")
        index = 0
        while len(plans) < 46:
            kind = rng.choice(kinds)
            rel = rng.choice(text_files if kind in ("append", "truncate", "swap") else files)
            index += 1
            label = f"rand{index} {kind} {rel}"
            if kind == "append":
                add(label, append_bytes(rel, bytes([rng.randrange(33, 126)])))
            elif kind == "truncate":
                add(label, lambda sb, rel=rel: sb.path(rel).write_bytes(sb.path(rel).read_bytes()[:-1] or b"\n"))
            elif kind == "delete":
                add(label, lambda sb, rel=rel: sb.path(rel).unlink())
            elif kind == "chmod":
                add(label, lambda sb, rel=rel: os.chmod(sb.path(rel), sb.path(rel).stat().st_mode ^ 0o111))
            elif kind == "symlink":
                add(label, lambda sb, rel=rel: (sb.path(rel).unlink(), os.symlink("/dev/null", sb.path(rel))))
            elif kind == "newfile":
                directory = str(Path(rel).parent)
                add(label, lambda sb, directory=directory, i=index: sb.path(f"{directory}/zz-new-{i}.txt").write_text(f"{i}\n"))
            else:
                other = rng.choice(text_files)
                add(label, lambda sb, rel=rel, other=other: (sb.path(rel).write_bytes(sb.path(other).read_bytes())
                                                              if rel != other else None))
        return plans

    def test_old_and_new_designs_decide_identically(self):
        plans = self.mutations()
        self.assertGreaterEqual(len(plans), 40)
        baseline_old_pin = old_design_hash(self.sb)
        reds = greens = 0
        disagreements = []
        for label, fn in plans:
            self.sb.reset()
            staged = fn(self.sb) == "staged"
            self.sb.commit(add=not staged)
            old_green = old_design_hash(self.sb) == baseline_old_pin
            new_green = self.sb.tree_step().returncode == 0
            check_green = self.sb.check_pin().returncode == 0
            if not (old_green == new_green == check_green):
                disagreements.append((label, old_green, new_green, check_green))
            greens += new_green
            reds += not new_green
        print(f"\ndifferential: {len(plans)} seeded mutations, {reds} red, {greens} green; old == new == refresh --check on all",
              file=sys.stderr)
        self.assertEqual(disagreements, [], "old/new/refresh --check decisions differ")
        self.assertGreaterEqual(reds, 30, "mutation set must be mostly red, not trivially green")
        self.assertGreaterEqual(greens, 2, "positive controls (no-op, ci.yml edit) must be green")


if __name__ == "__main__":
    unittest.main(verbosity=2)
