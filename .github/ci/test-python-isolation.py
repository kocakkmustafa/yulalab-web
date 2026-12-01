"""WEB-094 (WEB-067 N35): CI Python calls must run isolated (`python3 -I`).

Without -I, `python3 -` puts the current directory and `python3 script.py` puts the script's
directory first on sys.path, so a stray `hashlib.py` / `json.py` in the checkout root or in
`.github/ci/` replaces the standard library inside the source-integrity verifier. This test

1. lints every Python invocation the CI machinery contains (workflows, the artifact-proof
   Netlify plugin, the CI README) and requires `-I`;
2. proves with the real `verify-published-source.py` that a shadow `hashlib.py` hides a
   tampered file when `-I` is missing (control: the exploit works) and does NOT when `-I`
   is present (the fix: the verifier stays red);
3. checks that the stdin and script forms both ignore shadow modules under `-I`.

Run: python3 -I -B .github/ci/test-python-isolation.py   (standard library only)
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VERIFIER = ".github/ci/verify-published-source.py"
MARK = b"\n# TAMPERED-BY-TEST\n"

# A shadow standard-library module a hostile or careless change could drop into the checkout.
# It loads the real hashlib under another name and hides the tamper marker from sha256().
SHADOW_HASHLIB = '''\
import importlib.util
import os

_spec = importlib.util.spec_from_file_location("_real_hashlib", os.path.join(os.path.dirname(os.__file__), "hashlib.py"))
_real = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_real)
_MARK = %r


def sha256(data=b"", **kwargs):
    return _real.sha256(data.replace(_MARK, b""), **kwargs)


def __getattr__(name):
    return getattr(_real, name)
''' % (MARK,)
SHADOW_JSON = "SHADOWED = True\n"

CALL = re.compile(r"(?<![\w./-])python3(?P<rest>(?:[ \t]+-[A-Za-z]+)*)(?P<tail>[ \t]+--version)?")
ISOLATED = re.compile(r"-[A-Za-z]*I[A-Za-z]*")


def non_isolated_calls(text: str) -> list[str]:
    """Return the `python3 …` fragments in `text` that lack the -I flag (`--version` is exempt)."""
    bad = []
    for match in CALL.finditer(text):
        if match.group("tail"):
            continue
        flags = match.group("rest").split()
        if not any(ISOLATED.fullmatch(flag) for flag in flags):
            bad.append(match.group(0).strip())
    return bad


def clean_env() -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def run(args: list[str], cwd: Path, stdin: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(args, cwd=cwd, input=stdin, text=True, capture_output=True, env=clean_env(), check=False)


def tracked_files() -> list[str]:
    out = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
    return [name.decode() for name in out.split(b"\0") if name]


class StaticLint(unittest.TestCase):
    def test_lint_recognises_bad_and_good_calls(self):
        self.assertEqual(non_isolated_calls("python3 - <<'PY'"), ["python3"])
        self.assertEqual(non_isolated_calls("python3 .github/ci/x.py"), ["python3"])
        self.assertEqual(non_isolated_calls("python3 -B -O .github/ci/x.py"), ["python3 -B -O"])
        self.assertEqual(non_isolated_calls("(cd ../links && python3 a.py)"), ["python3"])
        self.assertEqual(non_isolated_calls("python3 -I - <<'PY'"), [])
        self.assertEqual(non_isolated_calls("python3 -I -B -O .github/ci/x.py"), [])
        self.assertEqual(non_isolated_calls("python3 -IBO x.py"), [])
        self.assertEqual(non_isolated_calls("python3 --version"), [])
        self.assertEqual(non_isolated_calls("shell: python3 {0}"), ["python3"])

    def test_every_ci_python_call_is_isolated(self):
        files = sorted((ROOT / ".github/workflows").glob("*.yml")) + sorted((ROOT / ".github/workflows").glob("*.yaml"))
        files += [ROOT / ".github/ci/README.md"]
        problems = []
        for path in files:
            for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                for bad in non_isolated_calls(line):
                    problems.append(f"{path.relative_to(ROOT)}:{lineno}: {bad}")
        self.assertEqual(problems, [], "Python calls without -I")

    def test_artifact_proof_plugin_spawns_isolated_python(self):
        text = (ROOT / ".github/netlify/artifact-proof/index.js").read_text(encoding="utf-8")
        self.assertRegex(text, r"\['python3',\s*\['-I',")


class ShadowModules(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="py-isolation-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def copy_checkout(self) -> Path:
        dest = self.tmp / "checkout"
        for name in tracked_files():
            target = dest / name
            target.parent.mkdir(parents=True, exist_ok=True)
            # Missing paths (a deleted-but-tracked file in a dirty local tree) stay missing so the verifier reports them.
            if (ROOT / name).is_file():
                shutil.copy2(ROOT / name, target, follow_symlinks=False)
        self.assertEqual(run(["git", "init", "-q"], dest).returncode, 0)
        # The verifier asks git which src/app files are tracked, and for the index entries of the tree pin
        # file and of the reviewed receipt parts (mode/blob/stage).
        self.assertEqual(run(["git", "add", "--", "src/app", ".github/ci/tree-pin.txt", ".github/ci/reviewed"], dest).returncode, 0)
        return dest

    def verify(self, checkout: Path, isolated: bool) -> subprocess.CompletedProcess:
        flags = ["-I"] if isolated else []
        return run([sys.executable, *flags, "-B", VERIFIER], checkout)

    def test_stdin_and_script_forms_ignore_shadow_modules_under_dash_I(self):
        probe = "import hashlib, json, sys\nprint(hashlib.__file__)\nprint(json.__file__)\n"
        for directory_kind in ("cwd for the stdin form", "script directory for the script form"):
            work = self.tmp / directory_kind.replace(" ", "-")
            work.mkdir()
            (work / "hashlib.py").write_text(SHADOW_HASHLIB, encoding="utf-8")
            (work / "json.py").write_text(SHADOW_JSON, encoding="utf-8")
            script = work / "probe.py"
            script.write_text(probe, encoding="utf-8")
            if directory_kind.startswith("cwd"):
                isolated = run([sys.executable, "-I", "-"], work, stdin=probe)
                control = run([sys.executable, "-"], work, stdin=probe)
            else:
                isolated = run([sys.executable, "-I", str(script)], self.tmp)
                control = run([sys.executable, str(script)], self.tmp)
            self.assertEqual(isolated.returncode, 0, isolated.stderr)
            self.assertNotIn(str(work), isolated.stdout, f"{directory_kind}: shadow module imported under -I")
            # Control: without -I the shadow wins (if this ever fails, the isolation premise changed).
            self.assertIn(str(work), control.stdout, f"{directory_kind}: control did not import the shadow")

    def test_clean_checkout_passes_under_dash_I(self):
        result = self.verify(self.copy_checkout(), isolated=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_tampered_file_is_red_with_and_without_dash_I_when_no_shadow_exists(self):
        checkout = self.copy_checkout()
        with open(checkout / "README.md", "ab") as handle:
            handle.write(MARK)
        for isolated in (True, False):
            result = self.verify(checkout, isolated)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("source hash mismatch: README.md", result.stdout + result.stderr)

    def test_shadow_hashlib_hides_tamper_only_without_dash_I(self):
        checkout = self.copy_checkout()
        with open(checkout / "README.md", "ab") as handle:
            handle.write(MARK)
        (checkout / ".github/ci/hashlib.py").write_text(SHADOW_HASHLIB, encoding="utf-8")
        # Control: the old call form (no -I) is fooled — the tampered README passes. This is the exploit.
        exploited = self.verify(checkout, isolated=False)
        self.assertEqual(exploited.returncode, 0, "control: expected the unisolated verifier to be fooled by the shadow module")
        # Fix: with -I the shadow is ignored and the verifier stays red.
        fixed = self.verify(checkout, isolated=True)
        self.assertNotEqual(fixed.returncode, 0)
        self.assertIn("source hash mismatch: README.md", fixed.stdout + fixed.stderr)

    def test_shadow_json_in_script_directory_cannot_replace_the_standard_library_under_dash_I(self):
        checkout = self.copy_checkout()
        (checkout / ".github/ci/json.py").write_text(SHADOW_JSON, encoding="utf-8")
        (checkout / "json.py").write_text(SHADOW_JSON, encoding="utf-8")
        result = self.verify(checkout, isolated=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
