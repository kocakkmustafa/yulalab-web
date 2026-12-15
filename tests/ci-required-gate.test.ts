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
// Also reads the other YAML spellings of a key: `'if':`, `"if":`, `if :`.
const jobKey = (block: string, key: string): string | undefined =>
  block.match(new RegExp(`^ {4}['"]?${key}['"]?[ \\t]*:[ \\t]*(.*)$`, "m"))?.[1];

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

  it("iki iş işinde iş düzeyinde continue-on-error yok (kırmızı iş success görünmez)", () => {
    expect(jobKey(work, "continue-on-error")).toBeUndefined();
    expect(jobKey(jobBlock("w8-regression"), "continue-on-error")).toBeUndefined();
    expect(work).not.toMatch(/^ {4}\S*continue-on-error/m);
    expect(jobBlock("w8-regression")).not.toMatch(/^ {4}\S*continue-on-error/m);
  });

  it("zorunlu görünen ad ci.yml'de tam bir işte geçer", () => {
    const named = [...ci.matchAll(/^ {4}name:[ \t]*(.*)$/gm)].filter((m) => m[1].replace(/^['"]|['"]$/g, "") === REQUIRED_NAME);
    expect(named).toHaveLength(1);
  });

  it("kapı adımı: env sonuçları doğru işten okur, her ad env'de tam bir kez geçer", () => {
    expect(gate).toMatch(/^ {8}PRODUCTION_RESULT: \$\{\{ needs\.production-mode\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}W8_RESULT: \$\{\{ needs\.w8-regression\.result \}\}$/m);
    const envBlock = gate.match(/^ {6}env:\n((?: {8}.*\n)+)/m)?.[1] ?? "";
    expect(envBlock.match(/^ {8}PRODUCTION_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}W8_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}PRODUCTION_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}W8_RESULT:/gm)).toHaveLength(1);
    // env bloğunda (yorum satırları hariç) tam iki anahtar vardır.
    expect(envBlock.trimEnd().split("\n").filter((l) => !/^\s*#/.test(l))).toHaveLength(2);
  });

  it("kapı adımı tek adımdır: adım düzeyinde if / continue-on-error yok, run son anahtar", () => {
    expect(gate.match(/^ {4}- /gm)).toHaveLength(1);
    expect(gate).not.toMatch(/^ {6}if:/m);
    expect(gate).not.toMatch(/continue-on-error/);
    // Adım anahtarları (6 boşluk) yalnız bunlar; `if`, `continue-on-error`, `timeout-minutes`, `working-directory` vb. girerse kırmızı.
    const stepKeys = [...gate.matchAll(/^ {6}([A-Za-z0-9_-]+):/gm)].map((m) => m[1]);
    expect(stepKeys).toEqual(["shell", "env", "run"]);
    expect(gate).toMatch(/^ {4}- name: .+$/m);
    // Adım düzeyinde (6 boşluk) yalnız şu üç satır vardır; tırnaklı `'if':` ya da `if :` yazımı da burada kırmızı olur.
    expect(gate.split("\n").filter((l) => /^ {6}[^ #]/.test(l))).toEqual(["      shell: bash", "      env:", "      run: |"]);
    expect(gate.match(/^ {6}shell:[ \t]*(.*)$/m)?.[1]).toBe("bash");
  });

  // Zararsız ama kırmızı olan iki düzenleme: bir sonraki iş kimliğinin hemen üstüne yorum satırı eklemek (kapı bloğunun son satırı
  // olur) ve ince işe iç içe iş düzeyi eşleme eklemek (adım düzeyi satır listesini bozar). İkisinde de testi bilerek güncelleyin.
  it("kapı betiği run bloğunun ilk ve son satırıdır: öncesinde exit, sonrasında komut yok", () => {
    const runStart = gate.indexOf("      run: |\n");
    expect(runStart).toBeGreaterThan(-1);
    const runLines = gate.slice(runStart + "      run: |\n".length).replace(/\s+$/, "").split("\n");
    expect(runLines[0]).toBe("        python3 -I - <<'PY_REQUIRED_GATE'");
    expect(runLines[runLines.length - 1]).toBe("        PY_REQUIRED_GATE");
    expect(runLines.filter((l) => l.trim() === "PY_REQUIRED_GATE")).toHaveLength(1);
    expect(runLines.filter((l) => /python3/.test(l))).toHaveLength(1);
  });

  const heredoc = gate.match(/python3 -I - <<'PY_REQUIRED_GATE'\n([\s\S]*?)\n {8}PY_REQUIRED_GATE/);
  it("kapı betiği YAML'dan çıkarılabilir", () => {
    expect(heredoc).not.toBeNull();
  });
  const script = (heredoc?.[1] ?? "").split("\n").map((l) => l.replace(/^ {8}/, "")).join("\n") + "\n";
  const results = ["success", "failure", "cancelled", "skipped"];
  const cases = results.flatMap((production) => results.map((w8) => ({ production, w8 })));

  it("kapı betiği beklenen satırlarla birebir aynı", () => {
    expect(script).toBe(
      [
        "import os",
        "production = os.environ['PRODUCTION_RESULT']",
        "w8 = os.environ['W8_RESULT']",
        "print('production-mode result=' + production)",
        "print('w8-regression result=' + w8)",
        "if w8 != 'success':",
        "    raise SystemExit('W8_REGRESSION_MODE_NOT_GREEN: job w8-regression result=' + w8)",
        "if production != 'success':",
        "    raise SystemExit('PRODUCTION_MODE_NOT_GREEN: job production-mode result=' + production)",
        "print('Both jobs are success.')",
        "",
      ].join("\n"),
    );
  });

  it.each(cases)("production=$production w8=$w8", ({ production, w8 }) => {
    const r = spawnSync("python3", ["-I", "-"], {
      input: script,
      encoding: "utf8",
      env: { ...process.env, PRODUCTION_RESULT: production, W8_RESULT: w8 },
    });
    const green = production === "success" && w8 === "success";
    expect(r.status === 0).toBe(green);
    expect(r.stdout).toContain(`production-mode result=${production}`);
    expect(r.stdout).toContain(`w8-regression result=${w8}`);
    if (w8 !== "success") expect(r.stderr).toContain(`W8_REGRESSION_MODE_NOT_GREEN: job w8-regression result=${w8}`);
    else if (production !== "success") expect(r.stderr).toContain(`PRODUCTION_MODE_NOT_GREEN: job production-mode result=${production}`);
  });
});
