import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * WEB-246: the two security scan jobs, OSV-Scanner and gitleaks, live in ci.yml (step 2 moved them out of
 * security-scan.yml) and the required gate `build-and-test` needs both. Checks on the two job blocks as text and on
 * the parsed YAML: triggers, token permissions, pinned actions, no soft-fail, no skip, checksums, the gitleaks scope,
 * and expiring OSV ignore entries.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const lines = ci.split("\n");
// The YAML library is not a direct dependency; pnpm's hoisted copy of the locked `yaml` is read (as in ci-required-gate.test.ts).
const { parse: parseYaml } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as {
  parse: (text: string) => unknown;
};
type Job = Record<string, unknown> & { steps?: Record<string, unknown>[] };
const parsed = parseYaml(ci) as { on: Record<string, unknown>; permissions: unknown; jobs: Record<string, Job> };
const SCANNERS = ["osv-scanner", "gitleaks"] as const;
// The OSV ignore list is optional (none today); when present every entry must expire in time.
const OSV_FILE = path.join(ROOT, "osv-scanner.toml");
const osv = existsSync(OSV_FILE) ? readFileSync(OSV_FILE, "utf8").split("\n") : [];

/** Non-comment lines of one job: from `  id:` to the next 2-space key. */
function jobLines(id: string): string[] {
  const start = lines.indexOf(`  ${id}:`);
  expect(start, `job ${id} exists`).toBeGreaterThan(-1);
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length && !/^ {0,2}\S/.test(lines[i]); i++) out.push(lines[i]);
  return out.filter((l) => !/^\s*#/.test(l));
}
const scanCode = SCANNERS.flatMap((id) => jobLines(id));

describe("security scan jobs in ci.yml (WEB-246)", () => {
  it("the old separate workflow is gone, so nothing runs twice", () => {
    expect(existsSync(path.join(ROOT, ".github/workflows/security-scan.yml"))).toBe(false);
  });

  it("ci.yml runs on pull_request and on push to main, never on a privileged or scheduled trigger", () => {
    expect(Object.keys(parsed.on).sort()).toEqual(["pull_request", "push"]);
    expect((parsed.on.push as { branches: string[] }).branches).toEqual(["main"]);
    expect(ci).not.toMatch(/pull_request_target|workflow_run/);
  });

  it("token permission is exactly contents: read, and the scan jobs neither widen it nor read secrets", () => {
    expect(parsed.permissions).toEqual({ contents: "read" });
    for (const id of SCANNERS) expect(Object.keys(parsed.jobs[id]), id).not.toContain("permissions");
    expect(scanCode.join("\n")).not.toMatch(/secrets\.|permissions\s*:/);
  });

  it("the required gate needs both scan jobs", () => {
    const needs = parsed.jobs["build-and-test"].needs as string[];
    for (const id of SCANNERS) expect(needs).toContain(id);
  });

  it("each scan job starts at once (no needs), never skips, never soft-fails, has a timeout and the pinned runner", () => {
    for (const id of SCANNERS) {
      const job = parsed.jobs[id];
      expect(Object.keys(job), id).not.toContain("needs");
      expect(Object.keys(job), id).not.toContain("if");
      expect(Object.keys(job), id).not.toContain("continue-on-error");
      expect(job["runs-on"], id).toBe("ubuntu-24.04");
      expect(typeof job["timeout-minutes"], id).toBe("number");
      for (const step of job.steps ?? []) {
        expect(Object.keys(step), id).not.toContain("if");
        expect(Object.keys(step), id).not.toContain("continue-on-error");
      }
    }
    const text = scanCode.join("\n");
    expect(text).not.toMatch(/continue-on-error|\|\|\s*true|--exit-code\s+0/);
    // Any spelling of an `if` key (plain, quoted, flow mapping) is a skip too.
    expect(scanCode.filter((l) => /^\s*(-\s+)?["']?if["']?\s*:/.test(l) || /[{,]\s*["']?if["']?\s*:/.test(l))).toHaveLength(0);
  });

  it("pins every action of the scan jobs to a 40-hex commit id", () => {
    const uses = scanCode.filter((l) => /\buses:/.test(l));
    expect(uses).toHaveLength(2);
    for (const l of uses) expect(l).toMatch(/uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}(\s+#.*)?$/);
  });

  it("checks each download's sha256, redacts, fails on a finding and scans only the checked-out commit's history", () => {
    for (const id of SCANNERS) {
      expect(jobLines(id).filter((l) => /sha256sum -c -\s*$/.test(l)), id).toHaveLength(1);
    }
    const leaks = scanCode.filter((l) => /\.\/gitleaks\s+git\b/.test(l));
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatch(/\s--redact(\s|$)/);
    // The default is 1 already; the flag stays written so nobody can read the step as non-failing.
    expect(leaks[0]).toMatch(/\s--exit-code\s+1(\s|$)/);
    // Scope: the history of HEAD only (main plus the PR on a pull request), not `git log --all` over every fetched ref.
    expect(leaks[0]).toMatch(/\s--log-opts=HEAD(\s|$)/);
    // Full history is needed for that scope.
    const checkout = parsed.jobs.gitleaks.steps?.find((s) => String(s.uses ?? "").startsWith("actions/checkout@"));
    expect((checkout?.with as Record<string, unknown>)["fetch-depth"]).toBe(0);
  });

  it("downloads each scanner from its reviewed URL, with the sha256 line of that same file", () => {
    // Version, URL and checksum move together: change all three here and in the workflow in one pull request.
    const pins = [
      {
        file: "osv-scanner",
        url: "https://github.com/google/osv-scanner/releases/download/v2.7.1/osv-scanner_linux_amd64",
        sha: "fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8",
      },
      {
        file: "gitleaks.tar.gz",
        url: "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz",
        sha: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
      },
    ];
    // One refused download is no finding: it is tried again, and the checksum decides what is used.
    const retry = "--retry 5 --retry-all-errors --retry-delay 10";
    const downloads = scanCode.filter((l) => /\bcurl\b/.test(l));
    expect(downloads).toHaveLength(pins.length);
    for (const { file, url, sha } of pins) {
      expect(downloads.filter((l) => l.trim() === `curl -sSfL ${retry} -o ${file} ${url}`), file).toHaveLength(1);
      expect(scanCode.filter((l) => l.trim() === `echo "${sha}  ${file}" | sha256sum -c -`), file).toHaveLength(1);
    }
    expect(scanCode.filter((l) => /\bwget\b|\|\s*(ba)?sh\b/.test(l))).toHaveLength(0);
  });

  it("expires every OSV ignore entry no later than 2027-01-31", () => {
    const dates = osv.filter((l) => /^\s*(ignoreUntil|effectiveUntil)\s*=/.test(l));
    const entries = osv.filter((l) => /^\[\[(IgnoredVulns|PackageOverrides)\]\]/.test(l));
    expect(dates).toHaveLength(entries.length);
    for (const l of dates) {
      const m = l.match(/=\s*(\d{4}-\d{2}-\d{2})\s*$/);
      expect(m, l).not.toBeNull();
      expect(m![1] <= "2027-01-31").toBe(true);
    }
  });
});
