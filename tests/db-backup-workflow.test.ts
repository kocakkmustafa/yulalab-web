import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * YENI-27: db-backup.yml takes the encrypted backup. It must stay disabled (manual trigger only, no schedule) until
 * the founder turns it on, fail RED when a secret is missing, never put a secret value into a command line, never
 * soft-fail, and upload only the encrypted file. Plain-text checks (no YAML dependency).
 */
const FILE = path.resolve(import.meta.dirname, "../.github/workflows/db-backup.yml");
const all = readFileSync(FILE, "utf8").split("\n");
const code = all.filter((l) => !/^\s*#/.test(l));
const text = code.join("\n");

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

describe("db-backup.yml guard (YENI-27)", () => {
  it("is disabled: workflow_dispatch is the only trigger, there is no schedule", () => {
    const on = topBlock("on");
    expect(on.filter((l) => /^ {2}\S[^:]*:/.test(l)).map((l) => l.trim())).toEqual(["workflow_dispatch:"]);
    expect(text).not.toMatch(/schedule\s*:|pull_request|push\s*:|workflow_run/);
  });

  it("gives the workflow token no permissions at top level and contents: read to the job", () => {
    expect(code.filter((l) => /^permissions:/.test(l))).toEqual(["permissions: {}"]);
    expect(code.filter((l) => /^ {6}contents:/.test(l)).map((l) => l.trim())).toEqual(["contents: read"]);
  });

  it("fails red, as its first step, when either secret is missing", () => {
    const firstStep = code.findIndex((l) => /^ {4}- name:/.test(l));
    const guardBlock = code.slice(firstStep, code.findIndex((l, i) => i > firstStep && /^ {4}- name:/.test(l)));
    const g = guardBlock.join("\n");
    expect(g).toContain("secrets.YULA_BACKUP_DATABASE_URL != ''");
    expect(g).toContain("secrets.YULA_BACKUP_AGE_RECIPIENT != ''");
    expect(g).toMatch(/exit 1/);
    // each missing secret is recorded, and a non-empty list ends the step with exit 1
    expect(g).toContain('[ "${HAS_URL:-false}" = "true" ] || missing="$missing YULA_BACKUP_DATABASE_URL"');
    expect(g).toContain('[ "${HAS_KEY:-false}" = "true" ] || missing="$missing YULA_BACKUP_AGE_RECIPIENT"');
    expect(g).toMatch(/if \[ -n "\$missing" \]; then\n(?:.*\n)*?\s+exit 1\n\s+fi/);
    expect(g).not.toMatch(/exit 0|run=false|skipped/);
    // the guard runs before anything is installed, fetched or dumped
    expect(guardBlock.join("\n")).not.toMatch(/uses:|pg_dump|apt-get/);
  });

  it("never soft-fails", () => {
    expect(text).not.toMatch(/continue-on-error|\|\|\s*true|set \+e/);
    expect(text).toMatch(/set -euo pipefail/);
  });

  it("hands secrets to steps only as env values, never inside a run line", () => {
    for (const l of code) {
      if (!/\$\{\{\s*secrets\./.test(l)) continue;
      expect(l).toMatch(/^\s+(HAS_URL|HAS_KEY|YULA_BACKUP_DATABASE_URL|YULA_BACKUP_AGE_RECIPIENT):\s+\$\{\{/);
    }
    expect(text.match(/secrets\.YULA_BACKUP_DATABASE_URL/g)?.length).toBe(2);
  });

  it("pins every action to a full commit SHA", () => {
    const uses = code.filter((l) => /\buses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l).toMatch(/uses:\s+\S+@[0-9a-f]{40}(\s|$)/);
  });

  it("writes no plaintext dump: the only dump path is pg-backup.sh, output outside the checkout, only *.dump.age is uploaded", () => {
    expect(text).toContain("bash scripts/backup/pg-backup.sh");
    const dumpLines = code.filter((l) => /pg_dump/.test(l) && !/^\s+pg_dump --version \|/.test(l)).join("\n");
    expect(dumpLines).not.toMatch(/>|--file|-f\s/);
    expect(text).not.toMatch(/pg_restore|--format=plain|-Fp/);
    expect(text).toContain('out="$RUNNER_TEMP/yula-backup"');
    const up = code.findIndex((l) => /actions\/upload-artifact@/.test(l));
    const uploadBlock = code.slice(up).join("\n");
    expect(uploadBlock).toMatch(/path:\s+\$\{\{ env\.BACKUP_DIR \}\}\/yula-backup-\*\.dump\.age\s*$/m);
    expect(uploadBlock).toMatch(/if-no-files-found:\s+error/);
    expect(uploadBlock).toMatch(/retention-days:\s+\d+/);
  });

  it("checks the output really is an age file before it uploads", () => {
    expect(text).toContain("age-encryption.org/v1");
  });
});
