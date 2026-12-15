// WEB-051: production SBOM (CycloneDX 1.5 JSON) + license report from `pnpm licenses list --prod --json`.
// No new dependency, no network. Usage: node scripts/license-report.mjs <output-dir>
// Output is deterministic (sorted, no timestamp). Exit 1 if a package has no license or the
// command output is unusable; copyleft/attribution licenses are listed, not failed.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PERMISSIVE = new Set(["MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "Apache-2.0 AND MIT"]);

export function flatten(grouped) {
  const rows = [];
  for (const [license, pkgs] of Object.entries(grouped)) {
    for (const pkg of pkgs) {
      for (const version of pkg.versions) {
        rows.push({ name: pkg.name, version, license, homepage: pkg.homepage ?? "" });
      }
    }
  }
  rows.sort((a, b) => (a.name + "@" + a.version).localeCompare(b.name + "@" + b.version));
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
  for (const [license, n] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) lines.push(`| ${license} | ${n} |`);
  const flagged = rows.filter((r) => !PERMISSIVE.has(r.license));
  lines.push("", "## Outside the permissive set (see NOTICE)", "");
  if (flagged.length === 0) lines.push("None.");
  for (const r of flagged) lines.push(`- ${r.name}@${r.version}: ${r.license}`);
  lines.push("", "## All packages", "", "| Package | Version | License |", "|---|---|---|");
  for (const r of rows) lines.push(`| ${r.name} | ${r.version} | ${r.license} |`);
  return lines.join("\n") + "\n";
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop());
if (isMain) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error("usage: node scripts/license-report.mjs <output-dir>");
    process.exit(2);
  }
  const raw = execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const rows = flatten(JSON.parse(raw));
  if (rows.length === 0) {
    console.error("no packages found");
    process.exit(1);
  }
  const bad = rows.filter((r) => !r.license || /^unknown$/i.test(r.license));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "sbom-production.cdx.json"), JSON.stringify(cyclonedx(rows), null, 2) + "\n");
  writeFileSync(join(outDir, "license-report.md"), report(rows));
  copyFileSync("NOTICE", join(outDir, "NOTICE"));
  console.log(`license-report: ${rows.length} packages, ${bad.length} without license`);
  if (bad.length > 0) {
    for (const r of bad) console.error(`unlicensed: ${r.name}@${r.version}`);
    process.exit(1);
  }
}
