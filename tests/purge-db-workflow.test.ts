import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * WEB-177: purge-db.yml DELETES live data. It must stay bound to the GitHub environment
 * `purge-prod` (founder as required reviewer, deployment rule `main` only), be manually
 * triggered only, and hold no token permissions. Plain-text checks on the file (no YAML
 * dependency); the file is a small, flat document.
 */
const FILE = path.resolve(import.meta.dirname, "../.github/workflows/purge-db.yml");
const lines = readFileSync(FILE, "utf8").split("\n");
const code = lines.filter((l) => !/^\s*#/.test(l));

/** Lines of a top-level block: from `key:` at column 0 to the next column-0 key. */
function topBlock(key: string): string[] {
  const start = code.findIndex((l) => l.replace(/['"]/g, "") === `${key}:` || l.startsWith(`${key}:`));
  if (start < 0) return [];
  const out = [code[start]];
  for (let i = start + 1; i < code.length; i++) {
    if (/^\S/.test(code[i])) break;
    out.push(code[i]);
  }
  return out;
}

describe("purge-db.yml guard (WEB-177)", () => {
  it("binds the purge job to the purge-prod environment", () => {
    const jobs = topBlock("jobs");
    const start = jobs.findIndex((l) => /^ {2}purge:\s*$/.test(l));
    expect(start).toBeGreaterThan(-1);
    const job: string[] = [];
    for (let i = start + 1; i < jobs.length; i++) {
      if (/^ {2}\S/.test(jobs[i])) break;
      job.push(jobs[i]);
    }
    // a direct child of the job (4 spaces), not a step or a comment
    expect(job.filter((l) => /^ {4}environment:\s*purge-prod\s*$/.test(l))).toHaveLength(1);
    expect(job.filter((l) => /^ {4}environment:/.test(l))).toHaveLength(1);
  });

  it("is triggered by workflow_dispatch only", () => {
    const on = topBlock("on").join("\n");
    expect(on).toMatch(/^ {2}workflow_dispatch:/m);
    expect(on.match(/^ {2}\S[^:]*:/gm)).toEqual(["  workflow_dispatch:"]);
    for (const trigger of ["schedule", "push", "pull_request", "pull_request_target", "workflow_run"]) {
      expect(code.join("\n")).not.toMatch(new RegExp(`^\\s*${trigger}\\s*:`, "m"));
    }
  });

  it("grants the workflow token no permissions", () => {
    expect(code.filter((l) => /^permissions:/.test(l))).toEqual(["permissions: {}"]);
  });
});
