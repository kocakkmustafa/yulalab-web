"""WEB-094 (WEB-067 N35): CI Python calls must run isolated (`python3 -I`).

Without -I, `python3 -` puts the current directory and `python3 script.py` puts the script's
directory first on sys.path, so a stray `hashlib.py` / `json.py` in the checkout root or in
`.github/ci/` replaces the standard library inside the source-integrity verifier. This test

1. lints every Python invocation the CI machinery contains (workflows, `.github/ci/**`,
   `.github/netlify/**`, `netlify/**`, `netlify.toml`, `package.json`) and requires `-I`:
   `python`, `python3`, `python3.12`, absolute paths, `shell: python {0}`, and every argv-style
   spawn (all occurrences, not only the first) are covered (WEB-095);
2. proves with the real `verify-published-source.py` that a shadow `hashlib.py` hides a
   tampered file when `-I` is missing (control: the exploit works) and does NOT when `-I`
   is present (the fix: the verifier stays red);
3. checks that the stdin and script forms both ignore shadow modules under `-I`;
4. pins the one place that deliberately restores the checkout to `sys.path` (ci.yml PY_RESULTS:
   `sys.path.insert(0, '.github/ci')` for `audit_gate`): no other `sys.path`/`PYTHON*` edits
   anywhere, nothing but `from audit_gate import …` after it, and `audit_gate.py` may only
   import modules the block has already loaded (otherwise they would resolve from the checkout).

Run: python3 -I -B .github/ci/test-python-isolation.py   (standard library only)
"""
import os
import re
import shutil
import ast
import subprocess
import sys
import tempfile
import textwrap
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

# An interpreter token: python, python3, python3.12 or any path ending in it (/usr/bin/python3,
# ../venv/bin/python). `python-version`, `setup-python`, `my_python` and the capitalised word
# Python are not invocations. A quoted token ('python3') is an argv element: see QUOTED_TOKEN.
INTERPRETER = r"(?<![\w.-])python(?:3(?:\.\d+)?)?(?![\w-]|\.\d)"
CALL = re.compile(INTERPRETER + r"(?!['\"])(?P<rest>(?:[ \t]+-[A-Za-z]+)*)(?P<tail>[ \t]+--version)?")
ISOLATED = re.compile(r"-[A-Za-z]*I[A-Za-z]*")
# argv element in JS/TS/Python source: 'python3' / "python" / '/usr/bin/python3' ...
QUOTED_TOKEN = re.compile(r"""(?P<q>['"])(?:[\w./-]*/)?python(?:3(?:\.\d+)?)?(?P=q)""")
ISOLATED_ARGV = re.compile(r"""\s*,\s*\[\s*['"]-I['"]""")
EXECUTABLE_ARGV = re.compile(r"""sys\.executable(?!\s*,\s*['"]-I['"])""")


def non_isolated_calls(text: str) -> list[str]:
    """Return the interpreter invocations in `text` that lack the -I flag (`--version` is exempt)."""
    bad = []
    for match in CALL.finditer(text):
        if match.group("tail"):
            continue
        flags = match.group("rest").split()
        if not any(ISOLATED.fullmatch(flag) for flag in flags):
            bad.append(match.group(0).strip())
    return bad


def non_isolated_argv(text: str) -> list[str]:
    """Return argv-style spawns ('python3', [...]) or [sys.executable, ...] whose argv does not start with -I.

    Every occurrence is checked, not just the first one.
    """
    bad = []
    for match in QUOTED_TOKEN.finditer(text):
        if not ISOLATED_ARGV.match(text, match.end()):
            bad.append(text[match.start():match.end() + 40].splitlines()[0])
    for match in EXECUTABLE_ARGV.finditer(text):
        bad.append(text[match.start():match.end() + 40].splitlines()[0])
    return bad


SELF = Path(__file__).resolve()
TEXT_SUFFIXES = {".yml", ".yaml", ".md", ".sh", ".js", ".mjs", ".cjs", ".ts", ".toml"}
ARGV_SUFFIXES = {".py", ".js", ".mjs", ".cjs", ".ts"}
SCAN_PATTERNS = (".github/workflows/*", ".github/ci/**/*", ".github/netlify/**/*", "netlify/**/*", "netlify.toml", "package.json")


def scan_targets() -> list[Path]:
    """Files whose Python invocations are linted: workflows, .github/ci/**, .github/netlify/**, netlify/**, netlify.toml, package.json."""
    found = set()
    for pattern in SCAN_PATTERNS:
        for path in ROOT.glob(pattern):
            if not path.is_file() or path.resolve() == SELF or "__pycache__" in path.parts:
                continue
            if path.suffix in TEXT_SUFFIXES or path.suffix in ARGV_SUFFIXES or path.name == "package.json":
                found.add(path)
    return sorted(found)


def heredoc_blocks(workflow_text: str) -> dict[str, str]:
    """`python3 -I - <<'PY_X' … PY_X` blocks of a workflow, de-indented, keyed by tag."""
    blocks = {}
    for match in re.finditer(r"python3 -I - <<'(?P<tag>PY_\w+)'\n(?P<body>.*?)\n[ \t]*(?P=tag)\n", workflow_text, re.S):
        blocks[match.group("tag")] = textwrap.dedent(match.group("body"))
    return blocks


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

    def test_lint_closes_the_known_false_negatives(self):
        # WEB-095: bare `python`, absolute paths, versioned names, `shell: python {0}`, env wrappers.
        self.assertEqual(non_isolated_calls("python x.py"), ["python"])
        self.assertEqual(non_isolated_calls("shell: python {0}"), ["python"])
        self.assertEqual(non_isolated_calls("/usr/bin/python3 x.py"), ["python3"])
        self.assertEqual(non_isolated_calls("../venv/bin/python -B x.py"), ["python -B"])
        self.assertEqual(non_isolated_calls("python3.12 -O x.py"), ["python3.12 -O"])
        self.assertEqual(non_isolated_calls("/usr/bin/env python3 x.py"), ["python3"])
        self.assertEqual(non_isolated_calls("sudo python3 -B x.py"), ["python3 -B"])
        self.assertEqual(non_isolated_calls("shell: python -I {0}"), [])
        self.assertEqual(non_isolated_calls("/usr/bin/python3 -I x.py"), [])
        self.assertEqual(non_isolated_calls("python3.12 -I x.py"), [])
        # Not invocations: option names, actions, capitalised prose.
        self.assertEqual(non_isolated_calls("python-version: 3.12 uses: actions/setup-python@v5 Python calls"), [])
        # Argv-style spawns: every occurrence is checked, not only the first.
        good = "['python3', ['-I', '-B', 'a.py']]"
        bad = "['python3', ['-B', 'a.py']]"
        self.assertEqual(non_isolated_argv(good), [])
        self.assertEqual(len(non_isolated_argv(good + "\n" + bad)), 1)
        self.assertEqual(len(non_isolated_argv(bad + "\n" + bad)), 2)
        self.assertEqual(len(non_isolated_argv('spawnSync("/usr/bin/python3", args)')), 1)
        self.assertEqual(non_isolated_argv('spawnSync("python", ["-I", "a.py"])'), [])
        self.assertEqual(len(non_isolated_argv("subprocess.run([sys.executable, 'a.py'])")), 1)
        self.assertEqual(non_isolated_argv("subprocess.run([sys.executable, '-I', 'a.py'])"), [])

    def test_scan_scope_covers_ci_netlify_and_package_manifest(self):
        names = {path.relative_to(ROOT).as_posix() for path in scan_targets()}
        for required in (".github/workflows/ci.yml", ".github/workflows/store-readback.yml", ".github/ci/README.md",
                         ".github/ci/verify-published-source.py", ".github/netlify/artifact-proof/index.js",
                         "netlify/functions/mail-drain.ts", "netlify.toml", "package.json"):
            self.assertIn(required, names, f"{required} is not scanned")
        self.assertNotIn(".github/ci/test-python-isolation.py", names)  # it holds the bad samples on purpose

    def test_every_ci_python_call_is_isolated(self):
        problems = []
        for path in scan_targets():
            text = path.read_text(encoding="utf-8")
            if path.suffix in TEXT_SUFFIXES or path.name == "package.json":
                for lineno, line in enumerate(text.splitlines(), 1):
                    for bad in non_isolated_calls(line):
                        problems.append(f"{path.relative_to(ROOT)}:{lineno}: {bad}")
            if path.suffix in ARGV_SUFFIXES:
                for bad in non_isolated_argv(text):
                    problems.append(f"{path.relative_to(ROOT)}: argv spawn without -I: {bad}")
        self.assertEqual(problems, [], "Python calls without -I")

    def test_artifact_proof_plugin_spawns_only_isolated_python(self):
        text = (ROOT / ".github/netlify/artifact-proof/index.js").read_text(encoding="utf-8")
        spawns = QUOTED_TOKEN.findall(text)
        self.assertGreaterEqual(len(spawns), 1, "the plugin no longer spawns python: update this test deliberately")
        self.assertEqual(non_isolated_argv(text), [])


class RestoredImportPath(unittest.TestCase):
    """ci.yml's PY_RESULTS block deliberately re-adds `.github/ci` to sys.path to import audit_gate.

    After that line a module name resolves from the checkout FIRST, so nothing but audit_gate may be
    imported there, and audit_gate itself may only import modules the block has already loaded.
    """
    INSERT = "sys.path.insert(0, '.github/ci')"
    ALLOWED_AFTER = ["from audit_gate import classify, ACCEPTED_STATES"]

    def setUp(self):
        self.workflow = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.blocks = heredoc_blocks(self.workflow)
        self.assertIn("PY_RESULTS", self.blocks, "PY_RESULTS block not found: update this test deliberately")
        lines = self.blocks["PY_RESULTS"].splitlines()
        inserts = [i for i, line in enumerate(lines) if line.strip() == self.INSERT]
        self.assertEqual(len(inserts), 1, "expected exactly one sys.path.insert in PY_RESULTS")
        self.before = "\n".join(lines[: inserts[0]])
        self.after = "\n".join(lines[inserts[0] + 1:])

    def test_sys_path_is_edited_nowhere_else_in_any_workflow_or_ci_script(self):
        hits = []
        for path in scan_targets():
            if path.suffix in {".yml", ".yaml", ".py", ".sh", ".js", ".mjs", ".cjs", ".ts"}:
                for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                    if re.search(r"sys\.path|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP", line):
                        hits.append(f"{path.relative_to(ROOT)}:{lineno}")
        self.assertEqual(hits, [".github/workflows/ci.yml:%d" % self.workflow_line_of_insert()])

    def workflow_line_of_insert(self) -> int:
        for lineno, line in enumerate(self.workflow.splitlines(), 1):
            if line.strip() == self.INSERT:
                return lineno
        raise AssertionError("sys.path.insert not found in ci.yml")

    def test_only_audit_gate_is_imported_after_the_insert(self):
        statements = [line.strip() for line in self.after.splitlines() if re.match(r"\s*(import|from)\s", line)]
        self.assertEqual(statements, self.ALLOWED_AFTER)
        for token in ("__import__", "importlib", "runpy", "exec(", "eval(", "compile(", "pkgutil"):
            self.assertNotIn(token, self.after, f"dynamic import surface after sys.path.insert: {token}")

    def test_imports_before_the_insert_are_standard_library(self):
        tree = ast.parse(self.before)
        modules = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                modules |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                modules.add(node.module.split(".")[0])
        self.assertTrue(modules, "no imports found before sys.path.insert")
        self.assertLessEqual(modules, set(sys.stdlib_module_names))

    def test_audit_gate_imports_only_modules_loaded_before_the_insert(self):
        loaded = set()
        for node in ast.walk(ast.parse(self.before)):
            if isinstance(node, ast.Import):
                loaded |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                loaded.add(node.module.split(".")[0])
        gate = ast.parse((ROOT / ".github/ci/audit_gate.py").read_text(encoding="utf-8"))
        wanted = set()
        for node in ast.walk(gate):
            if isinstance(node, ast.Import):
                wanted |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom):
                self.assertEqual(node.level, 0, "audit_gate must not use relative imports")
                wanted.add((node.module or "").split(".")[0])
            elif isinstance(node, ast.Call) and getattr(node.func, "id", "") == "__import__":
                self.fail("audit_gate must not call __import__")
        self.assertLessEqual(wanted, loaded, "audit_gate imports a module the block has not loaded yet: it would resolve from .github/ci first")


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
        # The verifier asks git which src/app files are tracked.
        self.assertEqual(run(["git", "add", "--", "src/app"], dest).returncode, 0)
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
