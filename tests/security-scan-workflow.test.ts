import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * WEB-246: security-scan.yml runs OSV-Scanner and gitleaks. Plain-text checks (no YAML
 * dependency): triggers, token permissions, pinned actions, no soft-fail, both jobs, and
 * expiring OSV ignore entries.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const workflow = readFileSync(path.join(ROOT, ".github/workflows/security-scan.yml"), "utf8").split("\n");
const code = workflow.filter((l) => !/^\s*#/.test(l));
// The OSV ignore list is optional (none today); when present every entry must expire in time.
const OSV_FILE = path.join(ROOT, "osv-scanner.toml");
const osv = existsSync(OSV_FILE) ? readFileSync(OSV_FILE, "utf8").split("\n") : [];

/** Lines of a top-level block: from `key:` at column 0 to the next column-0 key. */
function topBlock(key: string): string[] {
  const start = code.findIndex((l) => l.startsWith(`${key}:`));
  if (start < 0) return [];
  const out = [code[start]];
  for (let i = start + 1; i < code.length; i++) {
    if (/^\S/.test(code[i])) break;
    out.push(code[i]);
  }
  return out;
}

describe("security-scan.yml guard (WEB-246)", () => {
  it("triggers only on pull_request, push and workflow_dispatch", () => {
    const on = topBlock("on");
    expect(on.filter((l) => /^ {2}\S[^:]*:/.test(l)).map((l) => l.trim())).toEqual([
      "pull_request:",
      "push:",
      "workflow_dispatch:",
    ]);
    expect(code.join("\n")).not.toMatch(/pull_request_target|schedule\s*:|workflow_run/);
  });

  it("has top-level permissions of exactly contents: read", () => {
    expect(topBlock("permissions").map((l) => l.trim()).filter(Boolean)).toEqual(["permissions:", "contents: read"]);
    expect(code.filter((l) => /^\s+permissions:/.test(l))).toHaveLength(0);
    expect(code.join("\n")).not.toMatch(/secrets\./);
  });

  it("pins every action to a 40-hex commit id", () => {
    const uses = code.filter((l) => /\buses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l).toMatch(/uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}(\s+#.*)?$/);
  });

  it("never soft-fails", () => {
    expect(code.join("\n")).not.toMatch(/continue-on-error|\|\|\s*true|--exit-code\s+0/);
  });

  it("has both scanner jobs, each with a timeout", () => {
    const jobs = topBlock("jobs");
    for (const id of ["osv-scanner", "gitleaks"]) {
      expect(jobs.filter((l) => l === `  ${id}:`)).toHaveLength(1);
    }
    expect(jobs.filter((l) => /^ {4}timeout-minutes:\s*\d+\s*$/.test(l))).toHaveLength(2);
  });

  it("pins the runner image, never skips a job or step, verifies checksums and redacts", () => {
    const jobs = topBlock("jobs");
    expect(jobs.filter((l) => /^\s+runs-on:/.test(l)).map((l) => l.trim())).toEqual([
      "runs-on: ubuntu-24.04",
      "runs-on: ubuntu-24.04",
    ]);
    expect(code.filter((l) => /^\s*(-\s+)?(if|"if"|'if')\s*:/.test(l))).toHaveLength(0);
    for (const id of ["osv-scanner", "gitleaks"]) {
      const start = jobs.indexOf(`  ${id}:`);
      const block: string[] = [];
      for (let i = start + 1; i < jobs.length && !/^ {2}\S/.test(jobs[i]); i++) block.push(jobs[i]);
      expect(block.filter((l) => /sha256sum -c -\s*$/.test(l)), id).toHaveLength(1);
    }
    const leaks = code.filter((l) => /\.\/gitleaks\s+git\b/.test(l));
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatch(/\s--redact(\s|$)/);
    // The default is 1 already; the flag stays written so nobody can read the step as non-failing.
    expect(leaks[0]).toMatch(/\s--exit-code\s+1(\s|$)/);
    // Flow-mapping form (`{if: x}`, `{name: a, "if": b}`) is a skip too.
    expect(code.filter((l) => /[{,]\s*["']?if["']?\s*:/.test(l))).toHaveLength(0);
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
    const downloads = code.filter((l) => /\bcurl\b/.test(l));
    expect(downloads).toHaveLength(pins.length);
    for (const { file, url, sha } of pins) {
      expect(downloads.filter((l) => l.trim() === `curl -sSfL -o ${file} ${url}`), file).toHaveLength(1);
      expect(code.filter((l) => l.trim() === `echo "${sha}  ${file}" | sha256sum -c -`), file).toHaveLength(1);
    }
    expect(code.filter((l) => /\bwget\b|\|\s*(ba)?sh\b/.test(l))).toHaveLength(0);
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
