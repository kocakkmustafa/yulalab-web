"""WEB-067 (Seçenek B): ağaç pini `.github/ci/tree-pin.txt` hesaplayıcısı ve yenileyicisi.

Pin, `git ls-tree -r <rev>` ile okunan TÜM izlenen dosyaların ({yol, mod, blob}) normalize git
ağaç özetidir. İki dosya kendi özetini içeremez, bu yüzden hesapta sabit yer tutucu blob ile
değiştirilir:
  * `.github/workflows/ci.yml`  (bugünkü muafiyet; kendi pinini artık içermez ama değişmeden kalır)
  * `.github/ci/tree-pin.txt`   (pinin kendisi)
Bu hesap `.github/workflows/ci.yml` içindeki "Verify exact candidate tree" adımının (PY_TREE)
hesabının aynısıdır; `test-pins.py` ikisinin aynı sonucu verdiğini sınar (iki kopya sürüklenemez).

Kullanım (cwd = depo; stdlib; her zaman izole):
    python3 -I -B .github/ci/refresh-pins.py                # HEAD için hesapla, tree-pin.txt'e yaz
    python3 -I -B .github/ci/refresh-pins.py --check        # HEAD'deki tree-pin.txt doğru mu? (yazmaz)
    python3 -I -B .github/ci/refresh-pins.py --rev <ref>    # başka bir ref için (örn. origin/release/2026-12)
    python3 -I -B .github/ci/refresh-pins.py --staged       # commit'ten ÖNCE: indeksteki ağaç için (merge çözümünde)

Akış: değişikliği commit'le → betiği çalıştır → yalnız tree-pin.txt değişir → commit'le.
Merge çözümü: çakışmayı çöz (tree-pin.txt için herhangi bir geçerli değer; üzerine yazılır) → `git add` →
`--staged` → `git add -- .github/ci/tree-pin.txt` → merge commit'i (tek commit, pin doğru). Pin dosyası
hesaptan muaf olduğundan ikinci commit pini değiştirmez; betik idempotenttir.
"""
import argparse
import hashlib
import re
import subprocess
import sys
from pathlib import Path

CI_WORKFLOW = ".github/workflows/ci.yml"
CI_WORKFLOW_PLACEHOLDER = "7eb8852fcbd50b94c4bdd60b6f5ae04691ecb368"
PIN_FILE = ".github/ci/tree-pin.txt"
# git blob SHA of the bytes b"tree-pin placeholder\n".
PIN_PLACEHOLDER = "554793e394b11771d2376dc273ab0b02dc5b3396"
PIN_RE = re.compile(rb"[0-9a-f]{40}\n")


def git(args, cwd, **kwargs):
    return subprocess.check_output(["git", *args], cwd=cwd, **kwargs)


def tree_hash(node):
    data = b""
    for name, value in sorted(node.items(), key=lambda p: p[0] + ("/" if isinstance(p[1], dict) else "")):
        mode, digest = ("40000", tree_hash(value)) if isinstance(value, dict) else value
        data += mode.encode() + b" " + name.encode() + b"\0" + bytes.fromhex(digest)
    return hashlib.sha1(b"tree " + str(len(data)).encode() + b"\0" + data).hexdigest()


def compute_pin(rev="HEAD", cwd=None):
    """Normalize git tree hash of `rev` with both exempt files replaced by their placeholders."""
    tree = {}
    pin_seen = False
    for row in git(["ls-tree", "-r", "-z", rev], cwd).split(b"\0"):
        if not row:
            continue
        meta, name = row.split(b"\t")
        mode, _kind, digest = meta.decode().split()
        name = name.decode()
        if name == CI_WORKFLOW:
            digest = CI_WORKFLOW_PLACEHOLDER
        elif name == PIN_FILE:
            digest = PIN_PLACEHOLDER
            pin_seen = True
        node = tree
        for part in name.split("/")[:-1]:
            node = node.setdefault(part, {})
        node[name.split("/")[-1]] = (mode, digest)
    if not pin_seen:
        # First commit of the pin file: its place in the tree is fixed (a regular 100644 blob).
        node = tree
        for part in PIN_FILE.split("/")[:-1]:
            node = node.setdefault(part, {})
        node[PIN_FILE.split("/")[-1]] = ("100644", PIN_PLACEHOLDER)
    return tree_hash(tree)


def committed_pin(rev, cwd):
    """Pin file bytes as committed at `rev` (None when absent)."""
    try:
        return git(["show", f"{rev}:{PIN_FILE}"], cwd)
    except subprocess.CalledProcessError:
        return None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--rev", default="HEAD", help="git revision to pin (default HEAD)")
    parser.add_argument("--check", action="store_true", help="verify the committed pin, do not write")
    parser.add_argument("--staged", action="store_true",
                        help="pin the index (git write-tree) instead of --rev; for resolving a merge before committing")
    parser.add_argument("--repo", default=None, help="repository directory (default: current directory)")
    args = parser.parse_args(argv)
    cwd = args.repo
    if args.staged:
        try:
            args.rev = git(["write-tree"], cwd, stderr=subprocess.DEVNULL).decode().strip()
        except subprocess.CalledProcessError:
            print("--staged needs a fully resolved index: resolve every conflict (tree-pin.txt may take either "
                  "value, it is rewritten here) and `git add` it first", file=sys.stderr)
            return 1
    expected = compute_pin(args.rev, cwd).encode() + b"\n"
    if args.check:
        actual = committed_pin(args.rev, cwd)
        if actual != expected:
            print(f"tree pin mismatch at {args.rev}: committed {actual!r}, computed {expected!r}", file=sys.stderr)
            return 1
        print(f"tree pin OK at {args.rev}: {expected.decode().strip()}")
        return 0
    target = Path(cwd or ".") / PIN_FILE
    if target.is_symlink():
        print(f"refusing to write through a symlink: {PIN_FILE}", file=sys.stderr)
        return 1
    target.parent.mkdir(parents=True, exist_ok=True)
    previous = target.read_bytes() if target.exists() else None
    if previous == expected:
        print(f"tree pin unchanged: {expected.decode().strip()}")
        return 0
    with open(target, "wb") as handle:  # keeps the existing file mode (100644 in git)
        handle.write(expected)
    print(f"tree pin written: {expected.decode().strip()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
