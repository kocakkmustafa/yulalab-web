import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * YENI-25: .github/workflows/mail-drain.yml is the post-switch mail scheduler. Plain-text
 * checks (no YAML dependency), like tests/purge-db-workflow.test.ts: cadence equals the
 * Netlify function, only MAIL_CRON_SECRET, never CRON_SECRET or /api/purge, no overlap,
 * no token permissions, and a green no-op until the secret and the target are set.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const raw = readFileSync(path.join(ROOT, ".github/workflows/mail-drain.yml"), "utf8");
const code = raw.split("\n").filter((l) => !/^\s*#/.test(l));
const text = code.join("\n");

function topBlock(key: string): string[] {
  const start = code.findIndex((l) => l.replace(/['"]/g, "").startsWith(`${key}:`));
  if (start < 0) return [];
  const out = [code[start]];
  for (let i = start + 1; i < code.length; i++) {
    if (/^\S/.test(code[i])) break;
    out.push(code[i]);
  }
  return out;
}

/** The `run:` script of the step with this name. */
function stepScript(name: string): string {
  const start = code.findIndex((l) => l.trim() === `- name: ${name}`);
  expect(start, name).toBeGreaterThan(-1);
  const out: string[] = [];
  for (let i = start + 1; i < code.length && !/^ {4}- name:/.test(code[i]); i++) out.push(code[i]);
  return out.join("\n");
}

describe("mail-drain.yml (YENI-25)", () => {
  it("runs on the Netlify function's schedule, plus manual dispatch, nothing else", () => {
    const fn = readFileSync(path.join(ROOT, "netlify/functions/mail-drain.ts"), "utf8");
    const netlifyCron = fn.match(/schedule:\s*"([^"]+)"/)![1];
    const on = topBlock("on");
    expect(on.filter((l) => /^ {2}[a-z_]+:/.test(l)).map((l) => l.trim())).toEqual(["schedule:", "workflow_dispatch:"]);
    expect(on.filter((l) => /cron:/.test(l)).map((l) => l.trim())).toEqual([`- cron: '${netlifyCron}'`]);
    expect(text).not.toMatch(/pull_request|push:|workflow_run/);
  });

  it("sends MAIL_CRON_SECRET only, never the shared CRON_SECRET", () => {
    const secrets = [...text.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
    expect(new Set(secrets)).toEqual(new Set(["MAIL_CRON_SECRET"]));
    // CRON_SECRET only ever as the tail of MAIL_CRON_SECRET (comments included)
    expect(raw.replace(/MAIL_CRON_SECRET/g, "")).not.toMatch(/CRON_SECRET/);
    expect(stepScript("Drain the outbox")).toMatch(/Authorization: Bearer %s\\n' "\$MAIL_CRON_SECRET"/);
  });

  it("calls /api/mail and never /api/purge", () => {
    expect(text).toMatch(/\/api\/mail"/);
    expect(raw).not.toMatch(/api\/purge/);
    expect(text).not.toMatch(/purge/i);
  });

  it("never overlaps: one concurrency group, no cancelling of a running drain", () => {
    expect(topBlock("concurrency").map((l) => l.trim())).toEqual(["concurrency:", "group: mail-drain", "cancel-in-progress: false"]);
  });

  it("holds no token permissions and uses no action (so nothing to pin); any future action must be SHA-pinned", () => {
    expect(code.filter((l) => /^permissions:/.test(l))).toEqual(["permissions: {}"]);
    expect(code.filter((l) => /^\s+permissions:/.test(l))).toEqual([]);
    const uses = code.filter((l) => /^\s*-?\s*uses:/.test(l));
    expect(uses.filter((l) => !/@[0-9a-f]{40}(\s|$)/.test(l))).toEqual([]);
    expect(uses).toEqual([]);
  });

  it("ends green without a request when the secret or the target is missing", () => {
    const gate = stepScript("Check the secret and the target exist");
    expect(gate).toMatch(/HAS_SECRET: \$\{\{ secrets\.MAIL_CRON_SECRET != '' \}\}/);
    expect(gate).toMatch(/BASE_URL: \$\{\{ vars\.YULA_MAIL_DRAIN_BASE_URL \}\}/);
    expect(gate).toMatch(/if \[ "\$\{HAS_SECRET:-false\}" != "true" \] \|\| \[ -z "\$\{BASE_URL:-\}" \]; then\n\s+echo "mail-drain skipped[^\n]*\n\s+echo "run=false" >> "\$GITHUB_OUTPUT"\n\s+exit 0/);
    expect(gate).not.toMatch(/curl|wget/);
    // the request step runs only on the gate's explicit yes
    const drainStart = code.findIndex((l) => l.trim() === "- name: Drain the outbox");
    expect(code[drainStart + 1].trim()).toBe("if: ${{ steps.gate.outputs.run == 'true' }}");
    // the secret itself reaches the drain step only
    expect(code.filter((l) => /secrets\.MAIL_CRON_SECRET \}\}/.test(l))).toHaveLength(1);
    expect(stepScript("Drain the outbox")).toMatch(/MAIL_CRON_SECRET: \$\{\{ secrets\.MAIL_CRON_SECRET \}\}/);
  });

  it("ends green without a request while the forms are closed (YULA_LEADS_ENABLED not exactly 1), like mailDrainEnabled", () => {
    const fn = readFileSync(path.join(ROOT, "netlify/lib/call-cron-route.ts"), "utf8");
    expect(fn).toMatch(/return env\.LEADS_ENABLED === "1";/);
    const gate = stepScript("Check the secret and the target exist");
    expect(gate).toMatch(/LEADS: \$\{\{ vars\.YULA_LEADS_ENABLED \}\}/);
    expect(gate).toMatch(/set -euo pipefail\n(\s+#[^\n]*\n)*\s+if \[ "\$\{LEADS:-\}" != "1" \]; then\n\s+echo "mail-drain skipped[^\n]*\n\s+echo "run=false" >> "\$GITHUB_OUTPUT"\n\s+exit 0\n\s+fi/);
  });

  it("follows no redirect, keeps the secret out of argv and the body out of the log, and is red on anything but 200", () => {
    const drain = stepScript("Drain the outbox");
    expect(drain).toMatch(/--max-redirs 0/);
    expect(drain).toMatch(/--proto '=https'/);
    expect(drain).toMatch(/-o \/dev\/null/);
    expect(drain).toMatch(/-H @-/);
    expect(drain).not.toMatch(/-H "Authorization|-H 'Authorization|--header/);
    expect(drain).toMatch(/if \[ "\$status" != "200" \]; then\n[^\n]*\n\s+exit 1/);
  });

  it("does not remove the Netlify scheduler yet (it is the live one until the switch PR)", () => {
    expect(readFileSync(path.join(ROOT, "netlify/functions/mail-drain.ts"), "utf8")).toMatch(/callCronRoute\("\/api\/mail"\)/);
  });
});
