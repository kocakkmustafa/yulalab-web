// WEB-051: production SBOM (CycloneDX 1.5 JSON) + license report from `pnpm licenses list --prod --json`.
// No new dependency, no network. Usage: node scripts/license-report.mjs <output-dir>
// Output is deterministic (sorted, no timestamp). Exit 1 if a package has no license or the
// command output is unusable, or if a package outside the permissive set is not on the explicit
// ALLOWED_OUTSIDE_PERMISSIVE list (WEB-222: a new LGPL/GPL/BlueOak dependency must be reviewed
// against NOTICE before it is added here; it never passes silently).
// Note (WEB-224): the prod list also shows @playwright/test. It is only a devDependency, but Next
// declares it as an optional peer and pnpm resolves that peer to the installed copy, so the production
// graph reaches it through next. It is kept on purpose (over-inclusive is the safe side for an SBOM).
// (The "sees only the installed platform, not compared with the Netlify build" limit is in NOTICE.)
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PERMISSIVE = new Set(["MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "Apache-2.0 AND MIT"]);

// Expected packages outside PERMISSIVE (WEB-222). Each entry pins package AND license, so a license
// change on an allowed package fails too. `name` is an exact name or a RegExp (platform variants).
// Both are described in NOTICE (items 1 and 2); keep the two in step.
export const ALLOWED_OUTSIDE_PERMISSIVE = [
  { name: /^@img\/sharp-libvips-[a-z0-9-]+$/, license: "LGPL-3.0-or-later" },
  { name: "caniuse-lite", license: "CC-BY-4.0" },
];

// WEB-229: small, dependency-free handling of simple compound SPDX expressions. Only `(A OR B)` /
// `A OR B` and `A AND B` (one operator kind, single license ids, at most one pair of outer parens)
// are split. Anything else (WITH, nested parens, mixed OR/AND, lower case operators) returns null and
// falls back to the exact-match lists, so an unknown expression still fails closed (exit 1).
const SPDX_ID = /^[A-Za-z0-9.+-]+$/;
export function parseSimpleSpdx(expression) {
  let s = String(expression ?? "").trim();
  if (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1).trim();
  if (/[()]/.test(s)) return null;
  const tokens = s.split(/\s+/);
  if (tokens.length < 3 || tokens.length % 2 === 0) return null;
  const ids = [];
  const ops = new Set();
  for (let i = 0; i < tokens.length; i++) {
    if (i % 2 === 0) {
      if (!SPDX_ID.test(tokens[i]) || tokens[i] === "AND" || tokens[i] === "OR" || tokens[i] === "WITH") return null;
      ids.push(tokens[i]);
    } else {
      if (tokens[i] !== "OR" && tokens[i] !== "AND") return null;
      ops.add(tokens[i]);
    }
  }
  if (ops.size !== 1) return null;
  return { op: [...ops][0], ids };
}

// Is `license` acceptable? `exact(license)` is the existing exact-match check; compound parts are
// checked with `exact` too. OR: one allowed part is enough; AND: every part must be allowed.
function licenseOk(license, exact) {
  if (exact(license)) return true;
  const parsed = parseSimpleSpdx(license);
  if (!parsed) return false;
  return parsed.op === "OR" ? parsed.ids.some(exact) : parsed.ids.every(exact);
}

function isPermissive(license) {
  return licenseOk(license, (l) => PERMISSIVE.has(l));
}

export function isUnlicensed(r) {
  return !r.license || /^unknown$/i.test(r.license);
}

export function unexpectedLicenses(rows) {
  return rows.filter(
    (r) =>
      !isUnlicensed(r) &&
      !licenseOk(r.license, (l) => PERMISSIVE.has(l) || ALLOWED_OUTSIDE_PERMISSIVE.some((a) => a.license === l && (typeof a.name === "string" ? a.name === r.name : a.name.test(r.name)))),
  );
}

// Code point order (not localeCompare): the output must not depend on the machine's locale / ICU.
export function compareCodePoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function flatten(grouped) {
  const rows = [];
  for (const [license, pkgs] of Object.entries(grouped)) {
    for (const pkg of pkgs) {
      for (const version of pkg.versions) {
        rows.push({ name: pkg.name, version, license, homepage: pkg.homepage ?? "" });
      }
    }
  }
  rows.sort((a, b) => compareCodePoints(a.name + "@" + a.version, b.name + "@" + b.version));
  return rows;
}

export function purl(name, version) {
  const encoded = name.startsWith("@") ? "%40" + name.slice(1) : name;
  return `pkg:npm/${encoded}@${version}`;
}

export function cyclonedx(rows) {
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: { component: { type: "application", name: "yulalab-web" }, tools: { components: [{ type: "application", name: "pnpm licenses list --prod --json" }] } },
    components: rows.map((r) => ({
      type: "library",
      "bom-ref": purl(r.name, r.version),
      name: r.name,
      version: r.version,
      purl: purl(r.name, r.version),
      licenses: [{ expression: r.license }],
    })),
  };
}

export function report(rows) {
  const counts = new Map();
  for (const r of rows) counts.set(r.license, (counts.get(r.license) ?? 0) + 1);
  const lines = ["# Production dependency license report", "", `Packages (name@version): ${rows.length}`, "", "| License | Count |", "|---|---|"];
  for (const [license, n] of [...counts].sort((a, b) => b[1] - a[1] || compareCodePoints(a[0], b[0]))) lines.push(`| ${license} | ${n} |`);
  const flagged = rows.filter((r) => !isPermissive(r.license));
  lines.push("", "## Outside the permissive set (see NOTICE)", "");
  if (flagged.length === 0) lines.push("None.");
  for (const r of flagged) lines.push(`- ${r.name}@${r.version}: ${r.license}`);
  lines.push("", "## All packages", "", "| Package | Version | License |", "|---|---|---|");
  for (const r of rows) lines.push(`| ${r.name} | ${r.version} | ${r.license} |`);
  return lines.join("\n") + "\n";
}

// Testable main block. Returns the exit code (0 ok, 1 fail); never calls process.exit.
export function main(raw, outDir, { noticePath = "NOTICE", log = console.log, error = console.error } = {}) {
  let rows;
  try {
    rows = flatten(JSON.parse(raw));
  } catch (e) {
    error(`unusable license data: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (rows.length === 0) {
    error("no packages found");
    return 1;
  }
  const bad = rows.filter(isUnlicensed);
  const unexpected = unexpectedLicenses(rows);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "sbom-production.cdx.json"), JSON.stringify(cyclonedx(rows), null, 2) + "\n");
  writeFileSync(join(outDir, "license-report.md"), report(rows));
  copyFileSync(noticePath, join(outDir, "NOTICE"));
  log(`license-report: ${rows.length} packages, ${bad.length} without license`);
  for (const r of bad) error(`unlicensed: ${r.name}@${r.version}`);
  for (const r of unexpected) error(`license not allowed: ${r.name}@${r.version} is ${r.license}; not in ALLOWED_OUTSIDE_PERMISSIVE (review NOTICE, then add it)`);
  return bad.length > 0 || unexpected.length > 0 ? 1 : 0;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error("usage: node scripts/license-report.mjs <output-dir>");
    process.exit(2);
  }
  const raw = execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  process.exit(main(raw, outDir));
}
