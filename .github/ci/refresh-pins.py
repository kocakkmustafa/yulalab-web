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

Kaynak makbuzu (yol başına parça, `.github/ci/reviewed/p-<kodlu-yol>.json`; WEB-067 adım 1b):
    python3 -I -B .github/ci/refresh-pins.py --receipts --note "<neden>"   # parçaları ağaçtan türet, yaz
    python3 -I -B .github/ci/refresh-pins.py --receipts --check            # eskimiş mi? (yazmaz)
    python3 -I -B .github/ci/refresh-pins.py --receipts --fix-reason <yol> --note "<yeni gerekçe>"
        # WEB-209: TEK parçanın `reason` alanını değiştirir (özetlere ve öbür parçalara dokunmaz)
Makbuz ağacın bir fonksiyonudur: baseline dosyası baseline özetinden farklıysa parça gerekir, geri
dönmüşse parça silinir (P4); baseline dışı HER izli dosya parça ister, yalnız verifier'ın NOT_SHIPPED
listesindekiler (WEB-106; betik listeyi verifier'dan okur) ve makbuz parçalarının kendisi hariç; verifier'ın EXPECTED
haritalarındaki baseline-dışı HER yol (NOT_SHIPPED test dosyaları dahil) parça alır: var olan parça olmasa da betik
yazar (WEB-109), ama yalnız dosyanın sha256'sı EXPECTED özetine eşitse; değilse hata verir, hiçbir şey yazmaz. Yeni parça VE adayı değişen var olan parça `--note` ister
(gerekçe BU değişikliği anlatır). Verifier'ın EXPECTED özetleri onaylı bayttır: betik ASLA yazmaz; onaylı
dosya değişirse hata verir, doğrulayıcıyı ELLE (onay gerekçesiyle) güncelle, sonra yeniden çalıştır. SIRA: kodu commit'le →
`--receipts` → commit'le → pin (aşağıdaki akış).
SİLME (WEB-091): baseline dosyası ağaçta yoksa betik ASLA kendiliğinden silme parçası yazmaz (hata verir);
yalnız `--receipts --delete <tam/baseline/yolu> [--delete <başka>] --delete-reason "<gerekçe>"` ile adı
tam yazılmışsa `deleted: true` parçası yazar (glob, dizin, önek YOK; yol baseline'da birebir olmalı;
doğrulayıcıdaki EXPECTED haritalarındaki ve doğrulama düzeneği olan `.github/*`, `scripts/verify-*`,
`scripts/forbidden-patterns.mjs`, `tests/*security*` yolları silinemez). Var olan silme parçası, dosya
hâlâ yoksa yenileme/--check'te korunur; dosya geri gelmişse hata verir (parçayı elle kaldır).

Akış: değişikliği commit'le → betiği çalıştır → yalnız tree-pin.txt değişir → commit'le.
Merge çözümü: çakışmayı çöz (tree-pin.txt için herhangi bir geçerli değer; üzerine yazılır) → `git add` →
`--staged` → `git add -- .github/ci/tree-pin.txt` → merge commit'i (tek commit, pin doğru). Pin dosyası
hesaptan muaf olduğundan ikinci commit pini değiştirmez; betik idempotenttir.
"""
import argparse
import ast
import fnmatch
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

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


PARTS_DIR = ".github/ci/reviewed"
VERIFIER = ".github/ci/verify-published-source.py"
MANIFEST = ".github/ci/published-files.json"
EVIDENCE_CLASS = "CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE"
PART_NAME = re.compile(r"p-[A-Za-z0-9._~%-]+\.json")
# Verification machinery a receipt can never delete (same list as verify-published-source.py; lower-case
# fnmatch, `*` also crosses `/`). The verifier is the authority; this early check only saves a red CI run.
UNDELETABLE_PATTERNS = (".github/*", "scripts/verify-*", "scripts/forbidden-patterns.mjs", "tests/*security*")


def part_file_name(relative):
    return "p-" + quote(relative, safe="") + ".json"


def load_not_shipped(verifier_text):
    """The verifier's NOT_SHIPPED patterns (WEB-106), read as a literal: this script never executes the verifier."""
    for node in ast.parse(verifier_text).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "NOT_SHIPPED" for t in node.targets):
            return tuple(re.compile(pattern) for pattern, _reason in ast.literal_eval(node.value))
    raise SystemExit(f"NOT_SHIPPED not found in {VERIFIER}")


def canonical_part_bytes(part):
    return (json.dumps(part, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def tracked_sha256(rev, cwd):
    """{path: SHA-256 of the committed bytes} for every regular blob at `rev` (one git process)."""
    blob_of = {}
    for row in git(["ls-tree", "-r", "-z", rev], cwd).split(b"\0"):
        if not row:
            continue
        meta, name = row.split(b"\t")
        _mode, kind, blob = meta.decode().split()
        if kind == "blob":
            blob_of[name.decode()] = blob
    unique = sorted(set(blob_of.values()))
    out = subprocess.run(["git", "cat-file", "--batch"], cwd=cwd, input="\n".join(unique).encode() + b"\n",
                         capture_output=True, check=True).stdout
    digest_of = {}
    offset = 0
    for blob in unique:
        end = out.index(b"\n", offset)
        header = out[offset:end].split()
        if header[0].decode() != blob or header[1] != b"blob":
            raise SystemExit(f"unexpected git cat-file output for {blob}")
        size = int(header[2])
        digest_of[blob] = hashlib.sha256(out[end + 1:end + 1 + size]).hexdigest()
        offset = end + 1 + size + 1
    return {path: digest_of[blob] for path, blob in blob_of.items()}


def plan_receipts(rev, cwd, note, deletions=(), delete_reason=""):
    """Derive the reviewed-part set from the tree at `rev`; returns (writes, removals, errors).

    A baseline file that is ABSENT at `rev` is an error unless a reviewed deletion covers it: an existing
    deletion part (kept while the file stays absent) or an explicit `deletions` path (exact baseline path;
    a NEW deletion part also needs `delete_reason`). This script never invents a deletion by itself.

    The receipt is a function of the tree: a baseline file whose committed bytes differ from the immutable
    publication baseline needs a part; a baseline file that is back at its baseline hash needs none (P4);
    every tracked `src/app/**.ts(x)` file outside the baseline needs a part; the non-app additions pinned by
    the verifier's EXPECTED maps keep theirs. A new part needs `note` as its reason; an existing part whose
    candidate hash changes ALSO needs a `note` (it is appended: the reason must describe this change). A file
    whose approved hash is pinned in the verifier's EXPECTED maps is an error when its bytes change: the
    verifier is never written by this script, a human updates it with the approval reason.
    """
    root = Path(cwd or ".")
    manifest = json.loads((root / MANIFEST).read_text(encoding="utf-8"))
    baseline = {item["path"]: item["sha256"] for item in manifest["files"]}
    verifier_text = (root / VERIFIER).read_text(encoding="utf-8")
    # The verifier's EXPECTED maps (read only; later maps win, like the verifier's dict merge).
    expected_hash = {}
    for expected_path, expected_digest in re.findall(r'^    "([^"]+)": "([0-9a-f]{64})",?$', verifier_text, re.M):
        expected_hash[expected_path] = expected_digest
    expected_paths = set(expected_hash)
    errors = []
    existing = {}
    parts_dir = root / PARTS_DIR
    if parts_dir.is_dir():
        for entry in sorted(parts_dir.iterdir()):
            if entry.is_symlink() or not entry.is_file() or not PART_NAME.fullmatch(entry.name):
                errors.append(f"unexpected entry in {PARTS_DIR}: {entry.name} (fix or remove it by hand)")
                continue
            part = json.loads(entry.read_text(encoding="utf-8"))
            existing[part["path"]] = (entry.name, part)
    hashes = tracked_sha256(rev, cwd)
    tracked = list(hashes)
    desired = {}  # path -> (publishedSha256, candidateSha256)
    deleted = {}  # path -> reviewed deletion reason (a deletion part is written for each)
    explicit = set(deletions)
    for path in sorted(explicit):
        if path not in baseline:
            errors.append(f"--delete names a path outside the publication baseline (exact baseline file paths "
                          f"only, no glob/directory/prefix): {path}")
    for path, base_sha in baseline.items():
        current = hashes.get(path)
        old_part = existing.get(path, (None, {}))[1]
        is_deletion = old_part.get("deleted") is True
        if current is None and (path in explicit or is_deletion):
            problem = None
            if any(name.startswith(path + "/") for name in tracked):
                problem = "a tracked directory-like path exists beneath it"
            elif any(fnmatch.fnmatchcase(path.lower(), pattern) for pattern in UNDELETABLE_PATTERNS):
                problem = "the verification machinery cannot be deleted by receipt"
            elif path in expected_paths:
                problem = "a reviewed candidate path pinned by the verifier cannot be deleted"
            if problem:
                errors.append(f"reviewed deletion refused: {path}: {problem}")
            elif is_deletion:
                deleted[path] = old_part["reason"]
            elif not delete_reason.strip():
                errors.append(f"a new reviewed deletion needs --delete-reason: {path}")
            else:
                deleted[path] = delete_reason
        elif current is None:
            errors.append(f"baseline file is missing at {rev}: {path} (an exact reviewed deletion needs "
                          f"--delete <path> --delete-reason <reason>; this script never invents one)")
        elif is_deletion or path in explicit:
            errors.append(f"reviewed deletion of a file that is present at {rev}: {path} "
                          f"(remove the deletion part by hand, or delete the file)")
        elif current != base_sha:
            desired[path] = (base_sha, current)
    # WEB-106 (closed by default): every tracked file outside the baseline, the receipt parts and the verifier's
    # NOT_SHIPPED list needs a part (the verifier refuses an unreceipted file).
    not_shipped_patterns = load_not_shipped(verifier_text)
    for path in tracked:
        if path in baseline or path.startswith(PARTS_DIR + "/"):
            continue
        if not any(pattern.fullmatch(path) for pattern in not_shipped_patterns):
            desired[path] = (None, hashes[path])
    # WEB-109: the verifier demands a part for EVERY path of its EXPECTED maps (the lists it approved), so this script
    # derives one for each of them that is outside the baseline, with or without an existing part. Nothing is loosened:
    # the loop below still refuses (writes nothing, exit 1) any such file whose sha256 is not the approved EXPECTED
    # digest, and a listed file that is missing from the tree is an error too.
    for path in sorted(expected_paths):
        if path in baseline or path in desired:
            continue
        current = hashes.get(path)
        if current is None:
            errors.append(f"reviewed addition pinned by the verifier is missing at {rev}: {path}")
        else:
            desired[path] = (None, current)
    writes = {}
    for path, (published, candidate) in sorted(desired.items()):
        if path in expected_hash and candidate != expected_hash[path]:
            # The verifier's EXPECTED maps are user-approved candidate bytes. They are never rewritten by a
            # script: a human updates them (with the approval reason) and only then refreshes the parts.
            errors.append(f"approved hash changes: {path} differs from the verifier's EXPECTED map; "
                          f"update {VERIFIER} by hand with its approval reason, then re-run")
            continue
        old = existing.get(path)
        if old is not None:
            part = dict(old[1])
            if part.get("candidateSha256") != candidate:
                if not note:
                    errors.append(f"the reviewed candidate of an existing part changed and needs --note "
                                  f"(a reason for THIS change): {path}")
                    continue
                if note in part["reason"]:
                    errors.append(f"--note already appears in the reason of {path}; describe this change")
                    continue
                part["candidateSha256"] = candidate
                part["reason"] = part["reason"] + " " + note
        else:
            if not note:
                errors.append(f"new reviewed part needs --note (its reason): {path}")
                continue
            part = {"reason": note}
        part.update({
            "schemaVersion": 1,
            "publicationBaselineManifestSha256": manifest["publishedSourceManifestSha256"],
            "path": path,
            "publishedSha256": published,
            "candidateSha256": candidate,
            "evidenceClass": EVIDENCE_CLASS,
        })
        ordered = {key: part[key] for key in ("schemaVersion", "publicationBaselineManifestSha256", "path",
                                              "publishedSha256", "candidateSha256", "evidenceClass", "reason")}
        writes[part_file_name(path)] = canonical_part_bytes(ordered)
    for path, reason in sorted(deleted.items()):
        ordered = {
            "schemaVersion": 1,
            "publicationBaselineManifestSha256": manifest["publishedSourceManifestSha256"],
            "path": path,
            "publishedSha256": baseline[path],
            "deleted": True,
            "evidenceClass": EVIDENCE_CLASS,
            "reason": reason,
        }
        writes[part_file_name(path)] = canonical_part_bytes(ordered)
    removals = sorted(name for name, _part in existing.values() if name not in writes)
    return writes, removals, errors


def refresh_receipts(rev, cwd, note, check, deletions=(), delete_reason=""):
    root = Path(cwd or ".")
    writes, removals, errors = plan_receipts(rev, cwd, note, deletions, delete_reason)
    if errors:
        for message in errors:
            print(message, file=sys.stderr)
        return 1
    parts_dir = root / PARTS_DIR
    changed = []
    for name, data in writes.items():
        target = parts_dir / name
        if not target.exists() or target.read_bytes() != data:
            changed.append(("write", name))
    changed += [("remove", name) for name in removals]
    if check:
        if changed:
            print(f"reviewed parts are stale at {rev}: {changed[:10]}", file=sys.stderr)
            return 1
        print(f"reviewed parts OK at {rev}: {len(writes)} parts")
        return 0
    parts_dir.mkdir(parents=True, exist_ok=True)
    for action, name in changed:
        if action == "write":
            (parts_dir / name).write_bytes(writes[name])
        else:
            (parts_dir / name).unlink()
    print(f"reviewed parts: {len(writes)} total; {sum(a == 'write' for a, _ in changed)} written, "
          f"{sum(a == 'remove' for a, _ in changed)} removed")
    return 0


def fix_reason(cwd, target, note):
    """WEB-209: replace the `reason` of exactly ONE existing part; every other byte of every part stays.

    `target` is the part's `path` field (a tracked file path) or its part file name. It must name exactly one part
    and `note` (the new, complete reason) must be non-blank and different from the current one. The part must
    already be in canonical form, so the rewrite changes the `reason` line and nothing else (digests, other
    fields and other parts are never touched). The append-only rule of the other modes is unchanged.
    """
    root = Path(cwd or ".")
    parts_dir = root / PARTS_DIR
    if not note.strip():
        print("--fix-reason needs a non-empty --note (the new reason)", file=sys.stderr)
        return 1
    matches = []
    if parts_dir.is_dir():
        for entry in sorted(parts_dir.iterdir()):
            if entry.is_symlink() or not entry.is_file() or not PART_NAME.fullmatch(entry.name):
                continue
            part = json.loads(entry.read_text(encoding="utf-8"))
            if part.get("path") == target or entry.name == target:
                matches.append((entry, part))
    if not matches:
        print(f"--fix-reason: no reviewed part matches {target}", file=sys.stderr)
        return 1
    if len(matches) > 1:
        print(f"--fix-reason: {target} matches {len(matches)} parts ({', '.join(e.name for e, _ in matches)}); "
              f"exactly one is required", file=sys.stderr)
        return 1
    entry, part = matches[0]
    if entry.read_bytes() != canonical_part_bytes(part):
        print(f"--fix-reason: {entry.name} is not in canonical form; fix it by hand first", file=sys.stderr)
        return 1
    if part.get("reason") == note:
        print(f"--fix-reason: the reason of {entry.name} is already exactly this note", file=sys.stderr)
        return 1
    old_reason = part.get("reason")
    part["reason"] = note
    entry.write_bytes(canonical_part_bytes(part))
    print(f"reason of {entry.name} replaced; digests and other parts untouched")
    print(f"old reason: {old_reason}")
    print(f"new reason: {note}")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--receipts", action="store_true",
                        help="refresh the reviewed receipt parts (.github/ci/reviewed/) from the tree instead of the pin")
    parser.add_argument("--note", default="", help="reason for a NEW part / appended to a changed one (--receipts)")
    parser.add_argument("--delete", action="append", default=[], metavar="PATH",
                        help="(--receipts) exact baseline file path to record as a reviewed deletion; repeatable")
    parser.add_argument("--delete-reason", default="", help="(--receipts) reason for a NEW reviewed deletion")
    parser.add_argument("--fix-reason", default=None, metavar="PATH",
                        help="(--receipts) replace the reason of the ONE part for PATH with --note; nothing else changes")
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
    if (args.delete or args.delete_reason) and not args.receipts:
        print("--delete and --delete-reason belong to --receipts", file=sys.stderr)
        return 1
    if args.fix_reason is not None:
        if not args.receipts or args.check or args.staged or args.delete or args.delete_reason or args.rev != "HEAD":
            print("--fix-reason is used alone with --receipts and --note (no --check/--staged/--rev/--delete)",
                  file=sys.stderr)
            return 1
        return fix_reason(cwd, args.fix_reason, args.note)
    if args.receipts:
        return refresh_receipts(args.rev, cwd, args.note, args.check, args.delete, args.delete_reason)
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
