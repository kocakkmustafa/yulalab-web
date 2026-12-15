import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// WEB-242: the production work runs in parallel with the W8 job; a thin gate job keeps the required check name.
const ci = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");

const jobBlock = (id: string): string => {
  const start = ci.indexOf(`\n  ${id}:\n`);
  expect(start, `job ${id} exists`).toBeGreaterThan(-1);
  const rest = ci.slice(start + 1);
  const next = rest.slice(id.length + 4).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, id.length + 4 + next);
};
// Job-level keys only (4-space indent), so step-level `if` / `needs` / `continue-on-error` do not count.
const jobKey = (block: string, key: string): string | undefined => block.match(new RegExp(`^ {4}${key}:[ \\t]*(.*)$`, "m"))?.[1];

const REQUIRED_NAME = "lint, typecheck, unit, Next build, localhost e2e, raw audit";
const gate = jobBlock("build-and-test");
const work = jobBlock("production-mode");

describe("zorunlu kapı: build-and-test ince kapıdır (WEB-242)", () => {
  it("ad dal korumasına bağlı ad ile birebir aynı", () => {
    expect(jobKey(gate, "name")).toBe(REQUIRED_NAME);
  });

  it("if always(), needs iki işi tutar, continue-on-error yok, atlanamaz", () => {
    expect(jobKey(gate, "if")).toBe("${{ always() }}");
    expect(jobKey(gate, "needs")).toBe("[production-mode, w8-regression]");
    expect(gate).not.toMatch(/continue-on-error/);
    expect(jobKey(gate, "timeout-minutes")).toBe("5");
    expect(gate).not.toMatch(/actions\/checkout|pnpm install/);
  });

  it("iş işi: needs yok, iş düzeyinde if yok, ad zorunlu adla çakışmaz", () => {
    expect(jobKey(work, "needs")).toBeUndefined();
    expect(jobKey(work, "if")).toBeUndefined();
    expect(jobKey(work, "name")).not.toBe(REQUIRED_NAME);
    expect(jobKey(work, "timeout-minutes")).toBe("45");
    expect(work).not.toMatch(/needs\./);
  });

  it("w8-regression kapının dışında kalmaz ve kapıya bağlı değildir", () => {
    expect(jobKey(jobBlock("w8-regression"), "needs")).toBeUndefined();
  });

  const heredoc = gate.match(/python3 -I - <<'PY_REQUIRED_GATE'\n([\s\S]*?)\n {8}PY_REQUIRED_GATE/);
  it("kapı betiği YAML'dan çıkarılabilir", () => {
    expect(heredoc).not.toBeNull();
  });
  const script = (heredoc?.[1] ?? "").split("\n").map((l) => l.replace(/^ {8}/, "")).join("\n") + "\n";
  const results = ["success", "failure", "cancelled", "skipped"];
  const cases = results.flatMap((production) => results.map((w8) => ({ production, w8 })));

  it.each(cases)("production=$production w8=$w8", ({ production, w8 }) => {
    const r = spawnSync("python3", ["-I", "-"], {
      input: script,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", PRODUCTION_RESULT: production, W8_RESULT: w8 },
    });
    const green = production === "success" && w8 === "success";
    expect(r.status === 0).toBe(green);
    expect(r.stdout).toContain(`production-mode result=${production}`);
    expect(r.stdout).toContain(`w8-regression result=${w8}`);
    if (w8 !== "success") expect(r.stderr).toContain(`W8_REGRESSION_MODE_NOT_GREEN: job w8-regression result=${w8}`);
    else if (production !== "success") expect(r.stderr).toContain(`PRODUCTION_MODE_NOT_GREEN: job production-mode result=${production}`);
  });
});
