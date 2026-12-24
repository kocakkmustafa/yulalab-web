"""YL-093: what does the start of the Worker cost? Compares two or more finished uploads on this machine.

  python3 -I -B scripts/quality/worker-start.py <rounds> [--first /api/health] <name>=<folder> <name>=<folder>

A folder is what a dry run writes with `--outdir <folder>` (docs/cloudflare-preview.md, "Start"). Every start is a new workerd process; the uploads
take turns in a new random order each round, so a busy machine hits all of them alike. Counted is the processor time of the
process until it listens (with --first: until it has answered that address too), less that of an empty Worker ("floor").

It proves a COMPARISON: this upload starts with so much less work than that one, with the workerd of the lockfile. It does
not prove Cloudflare's own figure: other machines, and their count is read in the panel ("Startup time") after an upload.
"""
import http.client
import json
import os
import random
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
KINDS = {".js": "esModule", ".mjs": "esModule", ".txt": "text", ".wasm": "wasm", ".bin": "data"}


def profile() -> dict:
    """The preview profile, read by the same code as the guards."""
    code = "import { readProfile } from './scripts/cloudflare-profile.mjs'; console.log(JSON.stringify(readProfile('.', 'preview')))"
    return json.loads(subprocess.run(["node", "--input-type=module", "-e", code], cwd=ROOT, check=True, capture_output=True, text=True).stdout)


def workerd() -> str:
    found = sorted(ROOT.glob("node_modules/.pnpm/@cloudflare+workerd-*/node_modules/@cloudflare/workerd-*/bin/workerd"))
    if len(found) != 1:
        sys.exit(f"expected one workerd in node_modules, found {len(found)}")
    return str(found[0])


def config(folder: Path, settings: dict, to: Path) -> Path:
    files = sorted(p.relative_to(folder) for p in folder.rglob("*") if p.suffix in KINDS and p.is_file())
    entries = [f for f in files if len(f.parts) == 1 and f.suffix == ".js"]
    if len(entries) != 1:
        sys.exit(f"{folder}: expected one Worker file, found {len(entries)}")
    files.sort(key=lambda f: f != entries[0])
    text = json.dumps  # a JSON string is a valid Cap'n Proto string for these names
    modules = ",\n    ".join(f"(name = {text(str(f))}, {KINDS[f.suffix]} = embed {text(os.path.relpath(folder / f, to.parent))})" for f in files)
    names = ", ".join(f"(name = {text(k)}, text = {text(v)})" for k, v in settings.get("vars", {}).items())
    to.write_text(f"""using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .site), (name = "assets", worker = .assets)],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "main")]);
const assets :Workerd.Worker = (compatibilityDate = {text(settings["compatibility_date"])},
  modules = [(name = "a.js", esModule = "export default {{ fetch() {{ return new Response('none', {{ status: 404 }}); }} }}")]);
const site :Workerd.Worker = (compatibilityDate = {text(settings["compatibility_date"])}, compatibilityFlags = {json.dumps(settings["compatibility_flags"])},
  bindings = [(name = "ASSETS", service = "assets"){", " if names else ""}{names}],
  modules = [
    {modules}]);
""")
    return to


def start(binary: str, path: Path, first: str | None) -> tuple[float, int | None]:
    read, write = os.pipe()
    process = subprocess.Popen([binary, "serve", f"--control-fd={write}", str(path)], pass_fds=[write], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.close(write)
    status = None
    try:
        with os.fdopen(read, "rb") as control:
            line = control.readline()
        if b'"listen"' not in line:
            sys.exit(f"{path.stem}: did not start")
        if first:
            ask = http.client.HTTPConnection("127.0.0.1", json.loads(line)["port"], timeout=60)
            ask.request("GET", first, headers={"host": "localhost"})
            answer = ask.getresponse()
            answer.read()
            status = answer.status
    finally:
        process.kill()
        _, _, used = os.wait4(process.pid, 0)
        process.returncode = 0
    return (used.ru_utime + used.ru_stime) * 1000, status


def main(args: list[str]) -> int:
    first = None
    if "--first" in args:
        i = args.index("--first")
        first = args[i + 1]
        del args[i:i + 2]
    if len(args) < 2 or not args[0].isdigit() or not all("=" in a for a in args[1:]):
        print(__doc__)
        return 2
    rounds, settings, binary = int(args[0]), profile(), workerd()
    with tempfile.TemporaryDirectory() as work:
        empty = Path(work, "empty")
        empty.mkdir()
        (empty / "main.js").write_text("export default { fetch() { return new Response('x'); } };")
        folders = {"floor": empty, **{n: Path(f).resolve() for n, f in (a.split("=", 1) for a in args[1:])}}
        paths = {name: config(folder, settings, Path(work, f"{name}.capnp")) for name, folder in folders.items()}
        times: dict[str, list[float]] = {name: [] for name in paths}
        answers: dict[str, set] = {name: set() for name in paths}
        for _ in range(rounds):
            for name in random.sample(list(paths), len(paths)):
                spent, status = start(binary, paths[name], first)
                times[name].append(spent)
                answers[name].add(status)
    floor = statistics.median(times["floor"])
    print(f"{rounds} starts each, load {os.getloadavg()[0]:.0f}, processor time in ms{f', with the first answer of {first}' if first else ''}")
    print(f"{'':12}{'median':>8}{'p90':>8}{'max':>8}{'median less floor':>20}")
    for name, all_times in times.items():
        s = sorted(all_times)
        said = f"   answers {sorted(answers[name])}" if first else ""
        print(f"{name:12}{statistics.median(s):8.0f}{s[max(0, -(-len(s) * 9 // 10) - 1)]:8.0f}{s[-1]:8.0f}{statistics.median(s) - floor:20.0f}{said}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
