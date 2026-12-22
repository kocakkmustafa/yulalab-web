import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * YENI-27: db-backup.yml takes the encrypted backup. It must stay disabled (manual trigger only, no schedule) until
 * the founder turns it on, fail RED when a secret is missing, never put a secret value into a command line, never
 * soft-fail, and send only the encrypted file, only to the private target (YL-055). Plain-text checks (no YAML dependency).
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

describe("pins and least rights of all three backup workflows (YL-055)", () => {
  it.each(["db-backup.yml", "backup-age.yml", "backup-proof.yml"])("%s", (file) => {
    const lines = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows", file), "utf8").split("\n").filter((l) => !/^\s*#/.test(l));
    const uses = lines.filter((l) => /\buses:/.test(l));
    expect(uses.length).toBeGreaterThan(1);
    for (const l of uses) expect(l).toMatch(/^ {6}uses: actions\/(checkout|setup-node)@[0-9a-f]{40}$/);
    // Nothing for the whole file, reading the code for the one job, and no login left behind in the checkout.
    expect(lines.filter((l) => /^\s*permissions:/.test(l))).toEqual(["permissions: {}", "    permissions:"]);
    const at = lines.indexOf("    permissions:");
    expect(lines[at + 1]).toBe("      contents: read");
    expect(lines[at + 2]).toMatch(/^ {4}\S/);
    expect(lines.filter((l) => /persist-credentials:/.test(l)).map((l) => l.trim())).toEqual(["persist-credentials: false"]);
    expect(lines.filter((l) => /^ {2}\S+:$/.test(l) && lines.indexOf(l) > lines.indexOf("jobs:"))).toHaveLength(1);
    expect(lines.join("\n")).not.toMatch(/pull_request_target|workflow_run|write-all|: write\b|github\.token|GITHUB_TOKEN/);
  });

  it("the proof runs on pull requests, so it knows no secret, variable or environment", () => {
    const proof = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/backup-proof.yml"), "utf8");
    expect(proof).toMatch(/^ {2}pull_request:$/m);
    expect(proof).not.toMatch(/secrets\.|vars\.|secrets:|^ {4}environment:/m);
  });
});

describe("backup-age.yml, the watch on the target (YL-055)", () => {
  const watch = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/backup-age.yml"), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

  it("asks the target for the age and the removal of copies, by hand only, and can never end green on a fault", () => {
    expect(watch).toMatch(/^'on':\n {2}workflow_dispatch:\npermissions: \{\}$/m);
    expect(watch).toContain("run: node scripts/backup/private-target.mjs newest --max-age-hours 20 --keep-days 7 --max-total-mb 9000\n");
    expect(watch).not.toMatch(/continue-on-error|\|\||set \+e|schedule:/);
  });

  it("has an environment and an access of its own, and neither the database nor the writing access", () => {
    expect(watch).toMatch(/^ {4}environment: backup-watch$/m);
    expect(watch).not.toMatch(/backup-prod|DATABASE|RECIPIENT|private-target\.mjs (put|get)/);
    for (const l of watch.split("\n").filter((x) => x.includes("secrets."))) expect(l).toMatch(/^ {8}(YULA_BACKUP_TARGET_\w+): \$\{\{ secrets\.\1 \}\}$/);
  });
});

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

  it("fails red, as its first step, when one of the five secrets is missing", () => {
    const firstStep = code.findIndex((l) => /^ {4}- name:/.test(l));
    const guardBlock = code.slice(firstStep, code.findIndex((l, i) => i > firstStep && /^ {4}- name:/.test(l)));
    const g = guardBlock.join("\n");
    expect(g).toContain("secrets.YULA_BACKUP_DATABASE_URL != ''");
    expect(g).toContain("secrets.YULA_BACKUP_AGE_RECIPIENT != ''");
    expect(g).toMatch(/exit 1/);
    // each missing secret is recorded, and a non-empty list ends the step with exit 1
    expect(g).toContain('[ "${HAS_URL:-false}" = "true" ] || missing="$missing YULA_BACKUP_DATABASE_URL"');
    expect(g).toContain('[ "${HAS_KEY:-false}" = "true" ] || missing="$missing YULA_BACKUP_AGE_RECIPIENT"');
    for (const [flag, name] of [["HAS_TARGET", "YULA_BACKUP_TARGET_URL"], ["HAS_TARGET_ID", "YULA_BACKUP_TARGET_KEY_ID"], ["HAS_TARGET_SECRET", "YULA_BACKUP_TARGET_SECRET"]]) {
      expect(g).toContain(`${flag}: \${{ secrets.${name} != '' }}`);
      expect(g).toContain(`[ "\${${flag}:-false}" = "true" ] || missing="$missing ${name}"`);
    }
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
      expect(l).toMatch(/^\s+(HAS_URL|HAS_KEY|HAS_TARGET|HAS_TARGET_ID|HAS_TARGET_SECRET|YULA_BACKUP_(?:DATABASE_URL|AGE_RECIPIENT|TARGET_URL|TARGET_KEY_ID|TARGET_SECRET|TARGET_REGION)):\s+\$\{\{/);
    }
    for (const name of ["DATABASE_URL", "AGE_RECIPIENT", "TARGET_URL", "TARGET_KEY_ID", "TARGET_SECRET"]) {
      expect(text.split(`secrets.YULA_BACKUP_${name} `).length - 1, name).toBe(2);
    }
  });

  it("pins every action to a full commit SHA", () => {
    const uses = code.filter((l) => /\buses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l).toMatch(/uses:\s+\S+@[0-9a-f]{40}(\s|$)/);
  });

  it("writes no plaintext dump: the only dump path is pg-backup.sh, output outside the checkout, only *.dump.age is sent", () => {
    expect(text).toContain("bash scripts/backup/pg-backup.sh");
    const dumpLines = code.filter((l) => /pg_dump/.test(l) && !/^\s+pg_dump --version \|/.test(l)).join("\n");
    expect(dumpLines).not.toMatch(/>|--file|-f\s/);
    expect(text).not.toMatch(/pg_restore|--format=plain|-Fp/);
    expect(text).toContain('out="$RUNNER_TEMP/yula-backup"');
    expect(text).toContain('private-target.mjs put "$BACKUP_DIR"/yula-backup-*.dump.age');
  });

  it("keeps the copy out of this public repository: no artifact, no cache, no summary, and no private key by any name", () => {
    expect(text).not.toMatch(/upload-artifact|actions\/cache|GITHUB_STEP_SUMMARY|gh release|git push|age-keygen|IDENTITY|AGE-SECRET/i);
  });

  it("takes its secrets from an environment that can be limited to main, and stops memory images before the copy", () => {
    expect(text).toMatch(/^ {4}environment: backup-prod$/m);
    expect(text).toContain("kernel.core_pattern=core");
    expect(text.indexOf("kernel.core_pattern=core")).toBeLessThan(text.indexOf("pg-backup.sh"));
  });

  it("the step that reads the database has no access to the target, and the other way round", () => {
    const steps = text.split(/^ {4}- name:/m);
    const dump = steps.find((s) => s.includes("pg-backup.sh"))!;
    const send = steps.find((s) => s.includes("private-target.mjs"))!;
    expect(dump).not.toContain("TARGET");
    expect(send).not.toMatch(/DATABASE_URL|RECIPIENT/);
    expect(steps.indexOf(send)).toBeGreaterThan(steps.indexOf(dump));
  });

  it("checks the output really is an age file before it is sent", () => {
    expect(text).toContain("age-encryption.org/v1");
  });
});
