// YL-082 (WEB-051/092, YENI-32): the component, licence and exception list is a reviewed file,
// docs/security/components.json. This check fails when the REAL lockfile (pnpm-lock.yaml, not package.json)
// brings a component, a licence or a scope that the list does not allow, and when an exception is
// incomplete or expired. No network, no dependency, no write. Usage:
//   node scripts/verify-components.mjs [--installed] [--authors <git-range>]
// --installed also compares the licences of the installed packages (pnpm licenses list --json) with the list,
//             so a version bump that changes a licence fails too (the lockfile alone has no licence text).
// --authors   fails when a commit of the range shows an address that is not a GitHub no-reply address (WEB-085;
//             history is never rewritten, this only guards what is new before a release).
// Adding a component = adding a reviewed entry to the list in the same change; the check never writes it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const STATUSES = ["allowed", "needs-notice", "needs-decision", "unknown"];
// A component can never be listed weaker than the policy of its licence: allowed < needs-notice < needs-decision < unknown.
const STRENGTH = new Map(STATUSES.map((s, i) => [s, i]));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Ratchet (YL-082b): the most "unknown" entries the check ever accepts. Lower these numbers when entries are settled;
// raising one is a visible change of this file. The list repeats the live count (`unknownCeiling`, `unknownAssetCeiling`)
// and must match it exactly, so the number written down can only fall together with the real one.
export const MAX_UNKNOWN_COMPONENTS = 0;
export const MAX_UNKNOWN_ASSETS = 5;

function unquote(s) {
  return s.length > 1 && (s[0] === "'" || s[0] === '"') && s.endsWith(s[0]) ? s.slice(1, -1) : s;
}

/** Package name of a `name@version(peers)` key (scoped names keep their first @). */
export function nameOfKey(key) {
  const bare = key.replace(/\(.*$/, "");
  const at = bare.lastIndexOf("@");
  return at > 0 ? bare.slice(0, at) : bare;
}

/** Top-level sections of a lockfile v9 as arrays of lines. */
function sections(text) {
  const out = {};
  let cur = null;
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z]+):\s*$/.exec(line);
    if (m) {
      cur = m[1];
      out[cur] = [];
    } else if (cur && /^\s/.test(line)) out[cur].push(line);
    else if (line.trim() !== "") cur = null;
  }
  return out;
}

/**
 * Reads pnpm-lock.yaml (lockfileVersion 9) with no YAML library.
 * Returns { names: Set<string> (every package in `packages:`), prod: Set<string>, dev: Set<string> }.
 * prod = reachable from the root importer's dependencies and optionalDependencies; dev = the rest.
 */
export function parseLockfile(text) {
  if (!/^lockfileVersion: '9\./m.test(text)) throw new Error("unsupported lockfile version (expected 9.x)");
  const sec = sections(text);
  const names = new Set();
  const external = new Set();
  let pkg = null;
  for (const line of sec.packages ?? []) {
    const m = /^ {2}(\S.*):\s*$/.exec(line);
    if (m) {
      pkg = nameOfKey(unquote(m[1]));
      names.add(pkg);
    }
    // registry packages resolve with an integrity hash only; anything else is a different source
    if (pkg && /^ {4}resolution:/.test(line) && /\b(tarball|type|repo|directory):/.test(line)) external.add(pkg);
  }
  if (names.size === 0) throw new Error("no packages found in the lockfile");
  // Graph of snapshots (keys keep the peer suffix, so an edge name@version(peers) finds its snapshot).
  const edges = new Map();
  let key = null;
  let kind = null;
  for (const line of sec.snapshots ?? []) {
    const k = /^ {2}(\S.*?):(?: \{\})?\s*$/.exec(line);
    if (k) {
      key = unquote(k[1]);
      edges.set(key, []);
      kind = null;
      continue;
    }
    const s = /^ {4}(\w+):\s*$/.exec(line);
    if (s) {
      kind = s[1];
      continue;
    }
    const d = /^ {6}(\S.*?): (.+)$/.exec(line);
    if (d && key && (kind === "dependencies" || kind === "optionalDependencies")) {
      const dep = unquote(d[1]);
      const ver = unquote(d[2]);
      edges.get(key).push(/^\d/.test(ver) ? `${dep}@${ver}` : ver); // `x: real@1.0.0` is an alias
    }
  }
  const roots = { prod: [], dev: [] };
  let group = null;
  let dep = null;
  let inRoot = false;
  for (const line of sec.importers ?? []) {
    if (/^ {2}\S/.test(line)) inRoot = /^ {2}\.:\s*$/.test(line);
    if (!inRoot) continue;
    const g = /^ {4}(\w+):\s*$/.exec(line);
    if (g) {
      group = g[1];
      continue;
    }
    const n = /^ {6}(\S.*):\s*$/.exec(line);
    if (n) dep = unquote(n[1]);
    const v = /^ {8}version: (.+)$/.exec(line);
    if (v && dep && group) {
      const ver = unquote(v[1]);
      const target = /^\d/.test(ver) ? `${dep}@${ver}` : ver;
      if (group === "dependencies" || group === "optionalDependencies") roots.prod.push(target);
      else if (group === "devDependencies") roots.dev.push(target);
    }
  }
  const walk = (start) => {
    const seen = new Set();
    const stack = [...start];
    while (stack.length) {
      const k = stack.pop();
      if (seen.has(k)) continue;
      seen.add(k);
      for (const e of edges.get(k) ?? []) stack.push(e);
    }
    return seen;
  };
  const prodKeys = walk(roots.prod);
  const prod = new Set([...prodKeys].map(nameOfKey));
  const dev = new Set([...walk(roots.dev)].map(nameOfKey).filter((n) => !prod.has(n)));
  // name -> versions reached from production (one name can have a production and a development version)
  const prodVersions = new Map();
  for (const k of prodKeys) {
    const n = nameOfKey(k);
    const version = k.replace(/\(.*$/, "").slice(n.length + 1);
    prodVersions.set(n, (prodVersions.get(n) ?? new Set()).add(version));
  }
  // Anything in `packages:` that neither walk reached (should not happen) is treated as prod: the safe side.
  for (const n of names) if (!prod.has(n) && !dev.has(n)) prod.add(n);
  return { names, prod, dev, prodVersions, external };
}

/**
 * Lockfile against the list. `list` = docs/security/components.json.
 * Returns problems (strings, empty = ok) and `stale` (list names no longer in the lockfile; informational).
 */
export function checkComponents(list, lock) {
  const problems = [];
  const policy = list.licensePolicy ?? {};
  const comps = list.components ?? {};
  for (const [l, p] of Object.entries(policy)) if (!STRENGTH.has(p.status) || p.status === "unknown") problems.push(`licensePolicy ${l}: status "${p.status}" is not allowed, needs-notice or needs-decision`);
  for (const name of [...lock.names].sort()) {
    const c = comps[name];
    if (!c) {
      problems.push(`not on the list: ${name} (add a reviewed entry to docs/security/components.json)`);
      continue;
    }
    const scope = lock.prod.has(name) ? "prod" : "dev";
    if (!STATUSES.includes(c.status)) problems.push(`${name}: status "${c.status}" is not one of ${STATUSES.join(", ")}`);
    if (scope === "prod" && c.scope === "dev") problems.push(`${name}: listed as dev-only, but the lockfile now reaches it from production`);
    if (lock.external.has(name) && !c.external) problems.push(`${name}: the lockfile resolves it from outside the npm registry (tarball, git or directory); mark the entry "external": true only after reviewing the source`);
    if (scope === "prod" && c.status === "unknown" && c.basis === "none") problems.push(`${name}: reached from production with no licence evidence at all (no installed package, no sibling); decide it before it ships`);
    if (!c.license || /^unknown$/i.test(c.license)) {
      if (c.status !== "unknown" && c.status !== "needs-decision") problems.push(`${name}: no licence, so the status must be "unknown" or "needs-decision"`);
      continue;
    }
    for (const l of [c.license, ...Object.values(c.perVersion ?? {})]) {
      const p = policy[l];
      if (!p) {
        problems.push(`${name}: licence ${l} has no entry in licensePolicy`);
        continue;
      }
      if (c.status !== "unknown" && STRENGTH.get(c.status) < STRENGTH.get(p.status)) problems.push(`${name}: ${l} is "${p.status}" by policy, so the entry cannot be "${c.status}"`);
    }
    // A development-only licence must not sit on a version that the lockfile reaches from production.
    for (const v of lock.prodVersions.get(name) ?? []) {
      const l = c.perVersion?.[v] ?? c.license;
      if (policy[l]?.devOnly) problems.push(`${name}@${v}: ${l} is allowed for development tools only but the lockfile reaches this version from production`);
    }
    if (c.status === "allowed" && c.basis !== "installed" && c.basis !== "registry") problems.push(`${name}: "allowed" needs a licence read from the installed package (basis "installed") or from the registry entry of the locked version (basis "registry"), not "${c.basis}"`);
    if (c.basis === "registry" && (typeof c.source !== "string" || c.source.trim() === "")) problems.push(`${name}: basis "registry" needs a written "source" (registry entry, integrity compared with the lockfile)`);
  }
  problems.push(...checkUnknownCeilings(list));
  const stale = Object.keys(comps).filter((n) => !lock.names.has(n)).sort();
  return { problems, stale };
}

/** The number of "unknown" entries may only fall: every one over the ceiling is red, the ceiling must equal the live count and stay at or below the script's maximum. */
export function checkUnknownCeilings(list) {
  const problems = [];
  // Nothing may leave the count by a rename: a status must be one of the four words, and an entry with no licence
  // evidence (licence "unknown", or basis "none" for a component) can only be "unknown".
  for (const [name, c] of Object.entries(list.components ?? {})) {
    if (c.basis === "none" && c.status !== "unknown") problems.push(`${name}: basis "none" (no licence evidence) can only be "unknown", not "${c.status}"`);
  }
  if (!Array.isArray(list.assets)) problems.push("assets must be a list");
  const assets = Array.isArray(list.assets) ? list.assets : [];
  for (const a of assets) {
    if (!STATUSES.includes(a.status)) problems.push(`asset ${a.path}: status "${a.status}" is not one of ${STATUSES.join(", ")}`);
    if (/^unknown$/i.test(a.license ?? "") && a.status !== "unknown") problems.push(`asset ${a.path}: licence is unknown, so the status must be "unknown" (settle it with evidence first)`);
  }
  const count = (items, max, field, what) => {
    const n = items.filter((c) => c.status === "unknown").length;
    const ceiling = list[field];
    if (!Number.isInteger(ceiling)) problems.push(`${field} is missing (write how many ${what} entries are still unknown: ${n})`);
    else if (ceiling > max) problems.push(`${field} ${ceiling} is above the maximum ${max} in scripts/verify-components.mjs (the number of unknown entries may only fall)`);
    else if (n > ceiling) problems.push(`${n} ${what} entries are "unknown", ceiling ${ceiling}: a new unknown entry is not accepted (settle it with evidence)`);
    else if (n < ceiling) problems.push(`${field} is ${ceiling} but only ${n} ${what} entries are unknown: lower it to ${n}`);
    if (n > max) problems.push(`${n} ${what} entries are "unknown", more than the maximum ${max}`);
  };
  count(Object.values(list.components ?? {}), MAX_UNKNOWN_COMPONENTS, "unknownCeiling", "component");
  count(assets, MAX_UNKNOWN_ASSETS, "unknownAssetCeiling", "asset");
  return problems;
}

/** Installed licences (`pnpm licenses list --json` output) against the list. */
export function checkInstalled(list, rawJson) {
  const problems = [];
  const comps = list.components ?? {};
  for (const [license, pkgs] of Object.entries(JSON.parse(rawJson))) {
    for (const pkg of pkgs) {
      const c = comps[pkg.name];
      if (!c) problems.push(`installed but not on the list: ${pkg.name} (${license})`);
      else if (c.basis === "none") continue; // licence never read on the reviewing machine; reported as unknown on the list
      else for (const v of pkg.versions) if ((c.perVersion?.[v] ?? c.license) !== license) problems.push(`${pkg.name}@${v}: installed licence of ${v} is ${license}, the list says ${c.perVersion?.[v] ?? c.license}`);
    }
  }
  return problems;
}

/** Every exception needs reason, owner, date, reviewBy (not expired). */
export function checkExceptions(list, today) {
  const problems = [];
  const ids = new Set();
  for (const e of list.exceptions ?? []) {
    const tag = `exception ${e.id ?? "(no id)"}`;
    if (!e.id) problems.push(`${tag}: no id`);
    else if (ids.has(e.id)) problems.push(`${tag}: duplicate id`);
    ids.add(e.id);
    for (const f of ["kind", "subject", "reason", "owner", "date", "reviewBy", "source"]) {
      if (typeof e[f] !== "string" || e[f].trim() === "") problems.push(`${tag}: missing ${f}`);
    }
    for (const f of ["date", "reviewBy"]) if (typeof e[f] === "string" && !DATE.test(e[f])) problems.push(`${tag}: ${f} must be YYYY-MM-DD`);
    if (DATE.test(e.reviewBy ?? "") && e.reviewBy < today) problems.push(`${tag}: review date ${e.reviewBy} has passed (review it, then move the date)`);
    if (DATE.test(e.date ?? "") && DATE.test(e.reviewBy ?? "") && e.reviewBy < e.date) problems.push(`${tag}: reviewBy is before date`);
  }
  return problems;
}

/** Lines of `git log --format=%ae%x09%ce`: only GitHub no-reply addresses are accepted. */
export function checkAuthors(lines) {
  const ok = (a) => /@users\.noreply\.github\.com$/.test(a) || a === "noreply@github.com";
  const problems = [];
  lines.filter(Boolean).forEach((line, i) => {
    const [author, committer] = line.split("\t");
    if (!ok(author ?? "") || !ok(committer ?? "")) problems.push(`commit ${i + 1} of the range shows a non-no-reply address (author or committer)`);
  });
  return problems;
}

export function run(argv, root, today) {
  const list = JSON.parse(readFileSync(path.join(root, "docs/security/components.json"), "utf8"));
  const lock = parseLockfile(readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8"));
  const { problems, stale } = checkComponents(list, lock);
  problems.push(...checkExceptions(list, today));
  if (argv.includes("--installed")) {
    problems.push(...checkInstalled(list, execFileSync("pnpm", ["licenses", "list", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })));
  }
  const ai = argv.indexOf("--authors");
  if (ai >= 0) {
    const range = argv[ai + 1];
    if (!range || range.startsWith("-")) problems.push("--authors needs a git range");
    else problems.push(...checkAuthors(execFileSync("git", ["log", "--format=%ae%x09%ce", range], { cwd: root, encoding: "utf8" }).split("\n")));
  }
  return { problems, stale, packages: lock.names.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { problems, stale, packages } = run(process.argv.slice(2), root, new Date().toISOString().slice(0, 10));
  for (const p of problems) console.error(p);
  if (stale.length) console.log(`note: ${stale.length} list entries are no longer in the lockfile (remove them in the next review)`);
  console.log(`verify-components: ${packages} packages, ${problems.length} problems`);
  process.exit(problems.length ? 1 : 0);
}
