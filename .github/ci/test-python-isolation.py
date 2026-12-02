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
#
# Also pypy / pypy3, and the `py` launcher when it is given a flag (`py -3 x.py`).
NAME = r"(?:python(?:3(?:\.\d+)?)?|pypy3?|py(?=[ \t]+-))"
INTERPRETER = r"(?<![\w.-])" + NAME + r"(?![\w-]|\.\d)"
CALL = re.compile(INTERPRETER + r"(?!['\"])(?P<rest>(?:[ \t]+-[A-Za-z]+)*)(?P<tail>[ \t]+--version)?")
# `-I` counts only inside a cluster of argument-less flags (-I, -IB, -BIO, -sI …). A cluster that
# carries an option with a value (-X, -W, -c, -m, as in `-XI` or `-WI`) is NOT isolation: the I there
# is the option's value, not a flag (`python3 -XI x.py` runs with sys.flags.isolated == 0).
ISOLATED = re.compile(r"-[bBdEhiIOPqRsSuvV]*I[bBdEhiIOPqRsSuvV]*")
# argv element in JS/TS/Python source: 'python3' / "python" / '/usr/bin/python3' ...
QUOTED_TOKEN = re.compile(r"""(?P<q>['"])(?:[\w./-]*/)?""" + NAME.replace("(?=[ \\t]+-)", "") + r"""(?P=q)""")
# ['python3', ['-I', …]] (JS tuple), ["python3", "-I", …] (Python list) and spawn('python3', ['-I', …]).
ISOLATED_ARGV = re.compile(r"""\s*,\s*(?:\[\s*)?['"]-I['"]""")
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
SCAN_PATTERNS = (".github/workflows/*", ".github/ci/**/*", ".github/netlify/**/*", ".github/actions/**/*",
                 "netlify/**/*", "scripts/**/*", "netlify.toml", "package.json")
SKIP_SUFFIXES = {".json", ".lock", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".svg", ".woff", ".woff2", ".ttf",
                 ".zip", ".gz", ".map", ".pdf", ".mp4", ".webm", ".wasm", ".bin", ".pyc"}
HASH_COMMENT = {".yml", ".yaml", ".sh", ".toml", ""}   # whole-line `#` comments are not commands
SLASH_COMMENT = {".js", ".mjs", ".cjs", ".ts", ".tsx"}  # whole-line `//`, `/*`, ` *` comments
# Local developer tools with a python shebang that CI and package.json never call (checked below).
SHEBANG_ALLOWED = {"scripts/build-wordmark-sdf.py"}
# W8 file, absent on release/2026-12 (WEB-106 r2). The ONLY by-name exemption: the scan-scope test may skip this one
# path while it is not in the tree. Once the file exists it is a normal required path again (no silent escape).
ABSENT_OK_PATHS = frozenset({"scripts/build-wordmark-sdf.py"})
REQUIRED_SCAN_PATHS = (".github/workflows/ci.yml", ".github/workflows/store-readback.yml", ".github/ci/README.md",
                       ".github/ci/verify-published-source.py", ".github/netlify/artifact-proof/index.js",
                       ".github/netlify/ignore-build.sh", "netlify/functions/mail-drain.ts", "netlify.toml",
                       "package.json", "scripts/build-wordmark-sdf.py", "scripts/release/live-readback.py")


def required_scan_paths(root: Path) -> list[str]:
    """Paths the scan scope must cover; an ABSENT_OK_PATHS entry is dropped only when it is not in `root`."""
    return [p for p in REQUIRED_SCAN_PATHS if p not in ABSENT_OK_PATHS or (root / p).exists()]


def scan_targets() -> list[Path]:
    """Files linted: workflows, .github/{ci,netlify,actions}/**, netlify/**, scripts/**, netlify.toml, package.json.

    Extensionless files are included (shebang scripts); binaries and this test itself are not.
    """
    found = set()
    for pattern in SCAN_PATTERNS:
        for path in ROOT.glob(pattern):
            if not path.is_file() or path.resolve() == SELF or "__pycache__" in path.parts or "node_modules" in path.parts:
                continue
            if path.name != "package.json" and path.suffix in SKIP_SUFFIXES:
                continue
            found.add(path)
    return sorted(found)


def read_text(path: Path) -> str | None:
    """Text of a scanned file, or None for a binary or oversized one."""
    data = path.read_bytes()
    if b"\0" in data or len(data) > 2_000_000:
        return None
    return data.decode("utf-8", errors="replace")


def code_lines(text: str, suffix: str) -> list[str]:
    """Lines that can run: whole-line comments are dropped (a trailing comment on a code line stays)."""
    lines = text.splitlines()
    if suffix in HASH_COMMENT:
        return [line for line in lines if not line.lstrip().startswith("#") or line.startswith("#!")]
    if suffix in SLASH_COMMENT:
        return [line for line in lines if not re.match(r"\s*(//|/\*|\*)", line)]
    return lines


def python_string_constants(text: str) -> list[str] | None:
    """String literals of a Python file that are not docstrings (os.system("python3 x"), shell=True commands …).

    None when the file does not parse: the caller falls back to comment-stripped lines.
    """
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    docstrings = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                docstrings.add(id(first.value))
    return [node.value for node in ast.walk(tree)
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings]


def shebang_problems(first_line: str) -> list[str]:
    if first_line.startswith("#!") and re.search(INTERPRETER, first_line[2:]):
        return ["python shebang without -I: " + first_line] if non_isolated_calls(first_line[2:]) else []
    return []


def lint_text(relative: str, text: str) -> list[str]:
    """Every isolation problem in one file's text; `relative` (posix, from the repo root) picks the rules."""
    suffix = Path(relative).suffix
    name = Path(relative).name
    problems = []
    first = text.splitlines()[0] if text else ""
    if relative not in SHEBANG_ALLOWED:
        problems += [f"{relative}:1: {p}" for p in shebang_problems(first)]
    if suffix == ".py":
        constants = python_string_constants(text)
        # A string that is just an interpreter name is an argv element: non_isolated_argv() judges it with its neighbours.
        bare = re.compile(r"(?:[\w./-]*/)?" + NAME.replace("(?=[ \\t]+-)", ""))
        lines = ([line for chunk in constants if not bare.fullmatch(chunk.strip()) for line in chunk.splitlines()]
                 if constants is not None else code_lines(text, ".sh"))
        for line in lines:
            problems += [f"{relative}: {bad}" for bad in non_isolated_calls(line)]
        code = "\n".join(code_lines(text, ".sh"))
        problems += [f"{relative}: argv spawn without -I: {bad}" for bad in non_isolated_argv(code)]
    elif suffix in SLASH_COMMENT:
        code = "\n".join(code_lines(text, suffix))
        for lineno, line in enumerate(code.splitlines(), 1):
            problems += [f"{relative}: {bad}" for bad in non_isolated_calls(line)]
        problems += [f"{relative}: argv spawn without -I: {bad}" for bad in non_isolated_argv(code)]
    else:  # yml, sh, toml, md, package.json, extensionless scripts
        lines = code_lines(text, suffix) if suffix in HASH_COMMENT else text.splitlines()
        for lineno, line in enumerate(lines, 1):
            problems += [f"{relative}: {bad}" for bad in non_isolated_calls(line)]
    return problems


def forbidden_dynamic_python(source: str) -> list[str]:
    """AST scan of a heredoc python block: dynamic import / attribute tricks that could rewrite sys.path."""
    problems = []
    tree = ast.parse(source)
    banned_names = {"getattr", "setattr", "delattr", "vars", "globals", "locals", "exec", "eval", "compile", "__import__"}
    banned_methods = {"import_module", "exec_module", "load_module", "__import__", "find_spec", "spec_from_file_location"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Name) and func.id in banned_names:
                problems.append(f"line {node.lineno}: call to {func.id}()")
            elif isinstance(func, ast.Attribute) and func.attr in banned_methods:
                problems.append(f"line {node.lineno}: call to .{func.attr}()")
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            names = [alias.name for alias in node.names] + ([node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
            for module in names:
                if module and module.split(".")[0] in {"importlib", "runpy", "pkgutil", "imp", "zipimport"}:
                    problems.append(f"line {node.lineno}: import of {module}")
    return problems


def heredoc_blocks(workflow_text: str) -> dict[str, str]:
    """`python3 -I - <<'TAG' … TAG` blocks of a workflow, de-indented, keyed by tag."""
    blocks = {}
    for match in re.finditer(r"python3 -I - <<'(?P<tag>\w+)'\n(?P<body>.*?)\n[ \t]*(?P=tag)\n", workflow_text, re.S):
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

    def test_option_clusters_with_values_are_not_isolation(self):
        # `-XI` / `-WI` / `-cI` / `-mI`: the I belongs to the option's value; sys.flags.isolated stays 0.
        for cluster in ("-XI", "-WI", "-cI", "-mI", "-IX", "-XIB"):
            self.assertEqual(non_isolated_calls(f"python3 {cluster} x.py"), [f"python3 {cluster}"], cluster)
        self.assertEqual(non_isolated_calls("python3 -X dev x.py"), ["python3 -X"])
        for cluster in ("-I", "-IB", "-BI", "-sIO", "-EsI", "-IPq"):
            self.assertEqual(non_isolated_calls(f"python3 {cluster} x.py"), [], cluster)

    def test_other_interpreters_and_python_style_argv(self):
        self.assertEqual(non_isolated_calls("pypy3 x.py"), ["pypy3"])
        self.assertEqual(non_isolated_calls("pypy x.py"), ["pypy"])
        self.assertEqual(non_isolated_calls("py -3 x.py"), ["py"])
        self.assertEqual(non_isolated_calls("pypy3 -I x.py"), [])
        self.assertEqual(non_isolated_calls("this is a py file and happy"), [])
        # Python-style argv lists are accepted when isolated and refused when not.
        self.assertEqual(non_isolated_argv('subprocess.run(["python3", "-I", "x.py"])'), [])
        self.assertEqual(len(non_isolated_argv('subprocess.run(["python3", "x.py"])')), 1)
        self.assertEqual(len(non_isolated_argv("subprocess.run(['pypy3', '-B', 'x.py'])")), 1)

    def test_lint_text_covers_python_sources_shebangs_and_extensionless_files(self):
        lint = lint_text
        # os.system / shell=True strings inside a .py file (the old lint only saw argv lists).
        self.assertTrue(lint("a/x.py", 'import os\nos.system("python3 y.py")\n'))
        self.assertTrue(lint("a/x.py", 'import subprocess\nsubprocess.run("python3 -B y.py", shell=True)\n'))
        self.assertEqual(lint("a/x.py", 'import os\nos.system("python3 -I y.py")\n'), [])
        # Docstrings and comments are prose, not commands.
        self.assertEqual(lint("a/x.py", '"""Usage: python3 y.py"""\n# python3 y.py\nx = 1\n'), [])
        self.assertEqual(lint("a/x.sh", "# python3 y.py\necho ok\n"), [])
        self.assertEqual(lint("a/x.yml", "steps:\n  # python3 y.py\n  - run: python3 -I y.py\n"), [])
        self.assertEqual(lint("a/x.mjs", "// python3 y.py\n/* python3 y.py */\n * python3 y.py\nconst a = 1;\n"), [])
        self.assertTrue(lint("a/x.yml", "steps:\n  - run: python3 y.py  # trailing comment keeps the command\n"))
        # A python shebang without -I (called as ./x.py) is a finding; with -I it is fine; a bash shebang is no interpreter.
        self.assertTrue(lint("a/x.py", "#!/usr/bin/env python3\nx = 1\n"))
        self.assertTrue(lint("a/runner", "#!/usr/bin/python3\nprint(1)\n"))
        self.assertEqual(lint("a/runner", "#!/usr/bin/python3 -I\nprint(1)\n"), [])
        self.assertEqual(lint("a/runner", "#!/bin/bash\necho ok\n"), [])
        # Extensionless shell scripts are scanned line by line.
        self.assertTrue(lint("a/runner", "#!/bin/sh\npython3 y.py\n"))
        self.assertEqual(lint("a/runner", "#!/bin/sh\npython3 -I y.py\n"), [])
        # The allow-listed local tool is exempt from the shebang rule only.
        self.assertEqual(lint("scripts/build-wordmark-sdf.py", "#!/usr/bin/env python3\nx = 1\n"), [])

    def test_scan_scope_covers_ci_netlify_scripts_and_package_manifest(self):
        names = {path.relative_to(ROOT).as_posix() for path in scan_targets()}
        for required in required_scan_paths(ROOT):
            self.assertIn(required, names, f"{required} is not scanned")
        self.assertNotIn(".github/ci/test-python-isolation.py", names)  # it holds the bad samples on purpose
        self.assertFalse([n for n in names if n.endswith((".png", ".jpg", ".svg", ".json")) and n != "package.json"])
        # Scope patterns that match nothing today stay declared (.github/actions/**) so a future composite action is scanned.
        self.assertIn(".github/actions/**/*", SCAN_PATTERNS)
        self.assertIn("scripts/**/*", SCAN_PATTERNS)

    def test_absent_ok_exemption_is_by_name_and_only_while_the_file_is_missing(self):
        """The W8 exemption skips scripts/build-wordmark-sdf.py when absent and requires it again once it exists."""
        exempt = "scripts/build-wordmark-sdf.py"
        self.assertEqual(ABSENT_OK_PATHS, {exempt}, "the exemption list is one named path, nothing generic")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertNotIn(exempt, required_scan_paths(root))
            self.assertIn("package.json", required_scan_paths(root), "every other required path stays required")
            self.assertIn("scripts/release/live-readback.py", required_scan_paths(root))
            (root / "scripts").mkdir()
            (root / exempt).write_text("#!/usr/bin/env python3\n")
            self.assertIn(exempt, required_scan_paths(root), "once the file exists it must be scanned")

    def test_allow_listed_shebang_tools_are_not_called_from_ci_or_package_scripts(self):
        callers = []
        for path in scan_targets():
            text = read_text(path) or ""
            for tool in SHEBANG_ALLOWED:
                if Path(tool).name in text and path.relative_to(ROOT).as_posix() != tool:
                    callers.append(f"{path.relative_to(ROOT)} mentions {tool}")
        self.assertEqual(callers, [], "a shebang-exempt script is referenced by CI machinery: give it -I or drop the exemption")

    def test_every_ci_python_call_is_isolated(self):
        problems = []
        for path in scan_targets():
            text = read_text(path)
            if text is None:
                continue
            problems += lint_text(path.relative_to(ROOT).as_posix(), text)
        self.assertEqual(problems, [], "Python calls without -I")

    def test_artifact_proof_plugin_spawns_only_isolated_python(self):
        text = (ROOT / ".github/netlify/artifact-proof/index.js").read_text(encoding="utf-8")
        spawns = QUOTED_TOKEN.findall(text)
        self.assertGreaterEqual(len(spawns), 1, "the plugin no longer spawns python: update this test deliberately")
        self.assertEqual(non_isolated_argv(text), [])


def imported_modules(statements) -> list:
    """(module, names) of every import in the statements, nested ones included (`;`-chained, in try/if/def …)."""
    found = []
    for statement in statements:
        for node in ast.walk(statement):
            if isinstance(node, ast.Import):
                found += [(alias.name, ()) for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                found.append((("." * node.level) + (node.module or ""), tuple(alias.name for alias in node.names)))
    return found


class RestoredImportPath(unittest.TestCase):
    """ci.yml's PY_RESULTS block adds `.github/ci` to sys.path to import audit_gate.

    It APPENDS: the standard library always resolves first, so a stray `re.py` / `json.py` in
    `.github/ci/` cannot replace it (`insert(0, …)` would let it). Everything is checked on the syntax
    tree, not on lines, so `x = 0; import other` and nested imports do not slip through: nothing but
    `from audit_gate import …` may be imported after the append, `audit_gate.py` may only import modules the
    block has already loaded, and no heredoc block may use dynamic-import or attribute tricks.
    """
    APPEND = "sys.path.append('.github/ci')"
    ALLOWED_AFTER = [("audit_gate", ("classify", "ACCEPTED_STATES"))]

    def setUp(self):
        self.workflow = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.blocks = heredoc_blocks(self.workflow)
        self.assertIn("PY_RESULTS", self.blocks, "PY_RESULTS block not found: update this test deliberately")
        self.tree = ast.parse(self.blocks["PY_RESULTS"])
        positions = [i for i, statement in enumerate(self.tree.body) if ast.unparse(statement) == self.APPEND]
        self.assertEqual(len(positions), 1, "expected exactly one top-level sys.path.append('.github/ci') in PY_RESULTS")
        self.before = self.tree.body[: positions[0]]
        self.after = self.tree.body[positions[0] + 1:]

    def all_heredoc_blocks(self) -> dict:
        blocks = {}
        for workflow in sorted((ROOT / ".github/workflows").glob("*.y*ml")):
            for tag, body in heredoc_blocks(workflow.read_text(encoding="utf-8")).items():
                blocks[f"{workflow.name}:{tag}"] = body
        return blocks

    def test_sys_path_is_touched_nowhere_else(self):
        # Syntax-tree level: exactly one `sys.path` attribute in every heredoc block of every workflow.
        uses = []
        for name, body in self.all_heredoc_blocks().items():
            for node in ast.walk(ast.parse(body)):
                if isinstance(node, ast.Attribute) and node.attr == "path" and isinstance(node.value, ast.Name) and node.value.id == "sys":
                    uses.append(name)
        self.assertEqual(uses, ["ci.yml:PY_RESULTS"])
        # Text level: no other file or line mentions sys.path or the Python path environment variables.
        hits = []
        for path in scan_targets():
            text = read_text(path)
            if text is None or path.suffix == ".md":
                continue
            for lineno, line in enumerate(text.splitlines(), 1):
                if re.search(r"sys\.path|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PYTHONSAFEPATH", line):
                    hits.append(f"{path.relative_to(ROOT)}:{lineno}")
        self.assertEqual(hits, [".github/workflows/ci.yml:%d" % self.workflow_line_of_append()])

    def workflow_line_of_append(self) -> int:
        for lineno, line in enumerate(self.workflow.splitlines(), 1):
            if line.strip() == self.APPEND:
                return lineno
        raise AssertionError("sys.path.append('.github/ci') not found in ci.yml")

    def test_no_insert_extend_or_other_path_edit(self):
        # The one allowed edit is an append; an insert/extend/+=/assignment on sys.path would put the checkout first.
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and ast.unparse(node.func.value) == "sys.path":
                self.assertEqual(node.func.attr, "append", f"sys.path.{node.func.attr}() is not allowed")

    def test_only_audit_gate_is_imported_after_the_append(self):
        self.assertEqual(imported_modules(self.after), self.ALLOWED_AFTER)

    def test_no_dynamic_import_or_attribute_tricks_in_any_heredoc_block(self):
        problems = {}
        for name, body in self.all_heredoc_blocks().items():
            found = forbidden_dynamic_python(body)
            if found:
                problems[name] = found
        self.assertEqual(problems, {})

    def test_syntax_tree_checks_catch_the_known_evasions(self):
        samples = {
            "same-line import": "import os\nsys.path.append('.github/ci')\nx = 0; import audit_extra\n",
            "nested import": "import os\nsys.path.append('.github/ci')\nif os:\n    import audit_extra\n",
            "function import": "import os\nsys.path.append('.github/ci')\ndef f():\n    from x import y\n",
        }
        for label, source in samples.items():
            tree = ast.parse(source)
            index = [i for i, s in enumerate(tree.body) if ast.unparse(s) == self.APPEND][0]
            self.assertNotEqual(imported_modules(tree.body[index + 1:]), self.ALLOWED_AFTER, label)
        for label, source in {
            "getattr": "import sys\ngetattr(sys, 'pa' + 'th').insert(0, 'x')\n",
            "importlib": "import importlib\nimportlib.import_module('x')\n",
            "exec": "exec('import x')\n",
            "__import__": "__import__('x')\n",
            "eval": "eval('1')\n",
        }.items():
            self.assertTrue(forbidden_dynamic_python(source), label)
        self.assertEqual(forbidden_dynamic_python("import re\nre.compile('x')\n"), [])

    def test_imports_before_the_append_are_standard_library(self):
        modules = {name.split(".")[0] for name, _ in imported_modules(self.before)}
        self.assertTrue(modules, "no imports found before the append")
        self.assertLessEqual(modules, set(sys.stdlib_module_names))

    def test_audit_gate_imports_only_modules_loaded_before_the_append(self):
        loaded = {name.split(".")[0] for name, _ in imported_modules(self.before)}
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
