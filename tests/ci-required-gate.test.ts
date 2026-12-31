import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// WEB-242: the production work runs in parallel with the W8 job; a thin gate job keeps the required check name.
const ci = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");

// The YAML library is not a direct dependency (no package.json change in this lane); pnpm's hoisted copy of the locked
// `yaml` is read instead. The text helpers below keep their layout checks; the "must not" checks also read the parsed file,
// so another YAML spelling of the same key (quoted, escaped, flow style) cannot slip past them.
const { parse: parseYaml } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as {
  parse: (text: string) => unknown;
};
type Step = Record<string, unknown> & { env?: Record<string, unknown>; run?: string };
type Job = Record<string, unknown> & { name?: unknown; steps?: Step[] };
const jobs = (parseYaml(ci) as { jobs: Record<string, Job> }).jobs;

// WEB-253 (j): the coverage-flag check reads lines continued with a backslash, `--config` / `-c`, and the package.json `test` script.
const joinContinued = (text: string): string => text.replace(/\\\r?\n[ \t]*/g, " ");
const testCommandsOf = (run: string): string[] => joinContinued(run).split("\n").filter((l) => /^\s*pnpm test\b/.test(l));
const coverageFlags = (command: string): string[] => command.match(/--(?:no-)?coverage\S*/g) ?? [];
const configFlags = (command: string): string[] =>
  (command.match(/(?:^|\s)(?:--config(?:[= ]\S+)?|-c(?:[= ]\S+)?)(?=\s|$)/g) ?? []).map((m) => m.trim());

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
const gateJob = jobs["build-and-test"];
const workJob = jobs["production-mode"];
const stepsOf = (job: Job): Step[] => job.steps ?? [];

const EXPECTED_SCRIPT = [
  "import os",
  "production = os.environ['PRODUCTION_RESULT']",
  "unit = os.environ['UNIT_RESULT']",
  "e2e = os.environ['E2E_RESULT']",
  "w8_unit = os.environ['W8_UNIT_RESULT']",
  "w8 = os.environ['W8_RESULT']",
  "osv = os.environ['OSV_RESULT']",
  "gitleaks = os.environ['GITLEAKS_RESULT']",
  "measurement = os.environ['MEASUREMENT_RESULT']",
  "print('production-mode result=' + production)",
  "print('unit result=' + unit)",
  "print('production-e2e-gate result=' + e2e)",
  "print('w8-unit result=' + w8_unit)",
  "print('w8-regression-gate result=' + w8)",
  "print('osv-scanner result=' + osv)",
  "print('gitleaks result=' + gitleaks)",
  "print('measurement-e2e result=' + measurement)",
  "if w8 != 'success':",
  "    raise SystemExit('W8_REGRESSION_MODE_NOT_GREEN: job w8-regression-gate result=' + w8)",
  "if w8_unit != 'success':",
  "    raise SystemExit('W8_UNIT_NOT_GREEN: job w8-unit result=' + w8_unit)",
  "if production != 'success':",
  "    raise SystemExit('PRODUCTION_MODE_NOT_GREEN: job production-mode result=' + production)",
  "if unit != 'success':",
  "    raise SystemExit('UNIT_NOT_GREEN: job unit result=' + unit)",
  "if e2e != 'success':",
  "    raise SystemExit('PRODUCTION_E2E_NOT_GREEN: job production-e2e-gate result=' + e2e)",
  "if osv != 'success':",
  "    raise SystemExit('OSV_SCANNER_NOT_GREEN: job osv-scanner result=' + osv)",
  "if gitleaks != 'success':",
  "    raise SystemExit('GITLEAKS_NOT_GREEN: job gitleaks result=' + gitleaks)",
  "if measurement != 'success':",
  "    raise SystemExit('MEASUREMENT_E2E_NOT_GREEN: job measurement-e2e result=' + measurement)",
  "print('All eight jobs are success.')",
  "",
].join("\n");

describe("an outdated run of a pull request ends, a run on main never does", () => {
  it("one group per pull request, a group of its own per push, cancelling for pull requests only", () => {
    expect((parseYaml(ci) as { concurrency: unknown }).concurrency).toEqual({
      group: "${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.run_id }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
  });

  it("every job that judges other jobs still runs after a cancel, so it ends red and is never skipped", () => {
    for (const id of ["unit", "production-e2e-gate", "w8-regression-gate", "build-and-test"]) expect(jobs[id].if, id).toBe("${{ always() }}");
  });
});

describe("kapsam bayrağı denetiminin okuyucusu (WEB-253 j)", () => {
  it("ters eğik çizgiyle devam eden satırı tek komut olarak okur", () => {
    const run = "pnpm test --exclude a \\\n  --no-coverage \\\n  --coverage\necho done";
    expect(testCommandsOf(run)).toHaveLength(1);
    expect(coverageFlags(testCommandsOf(run)[0])).toEqual(["--no-coverage", "--coverage"]);
  });

  it("--config / -c anahtarını (boşluklu ve `=` biçimi) bulur, başka anahtarı config sanmaz", () => {
    expect(configFlags("pnpm test --config other.mts --coverage")).toEqual(["--config other.mts"]);
    expect(configFlags("pnpm test --config=other.mts")).toEqual(["--config=other.mts"]);
    expect(configFlags("pnpm test -c other.mts --coverage")).toEqual(["-c other.mts"]);
    expect(configFlags("pnpm test --coverage --exclude tests/x.test.ts")).toEqual([]);
  });

  it("package.json `test` betiğindeki kapatma anahtarlarını yakalar", () => {
    expect(coverageFlags(joinContinued("vitest run --coverage.enabled=false"))).toEqual(["--coverage.enabled=false"]);
    expect(coverageFlags(joinContinued("vitest run"))).toEqual([]);
  });
});

describe("zorunlu kapı: build-and-test ince kapıdır (WEB-242)", () => {
  it("ad dal korumasına bağlı ad ile birebir aynı", () => {
    expect(jobKey(gate, "name")).toBe(REQUIRED_NAME);
  });

  it("if always(), needs sekiz işi tutar, continue-on-error yok, atlanamaz", () => {
    expect(jobKey(gate, "if")).toBe("${{ always() }}");
    expect(jobKey(gate, "needs")).toBe("[production-mode, unit, production-e2e-gate, w8-unit, w8-regression-gate, osv-scanner, gitleaks, measurement-e2e]");
    expect(gate).not.toMatch(/continue-on-error/);
    expect(jobKey(gate, "timeout-minutes")).toBe("5");
    expect(gate).not.toMatch(/actions\/checkout|pnpm install/);
  });

  it("ayrıştırılmış YAML: kapıda iş ya da adım düzeyinde continue-on-error, uses, if yok", () => {
    expect(Object.keys(gateJob)).not.toContain("continue-on-error");
    expect(stepsOf(gateJob)).toHaveLength(1);
    for (const step of stepsOf(gateJob)) {
      expect(Object.keys(step)).not.toContain("continue-on-error");
      expect(Object.keys(step)).not.toContain("uses");
      expect(Object.keys(step)).not.toContain("if");
    }
    expect(gateJob.needs).toEqual(["production-mode", "unit", "production-e2e-gate", "w8-unit", "w8-regression-gate", "osv-scanner", "gitleaks", "measurement-e2e"]);
    expect(gateJob.if).toBe("${{ always() }}");
  });

  it("iş işi: needs yok, iş düzeyinde if yok, ad zorunlu adla çakışmaz", () => {
    expect(jobKey(work, "needs")).toBeUndefined();
    expect(jobKey(work, "if")).toBeUndefined();
    expect(jobKey(work, "name")).not.toBe(REQUIRED_NAME);
    expect(jobKey(work, "timeout-minutes")).toBe("15");
    expect(work).not.toMatch(/needs\./);
    // Ayrıştırılmış YAML: aynı anahtarın başka yazımı da yakalanır.
    expect(Object.keys(workJob)).not.toContain("needs");
    expect(Object.keys(workJob)).not.toContain("if");
    expect(Object.keys(workJob)).not.toContain("continue-on-error");
    expect(workJob.name).not.toBe(REQUIRED_NAME);
  });

  it("unit işinin unit adımı vitest'i --coverage ile koşar ve vitest.config.mts sayısal lines/branches eşiği bildirir", () => {
    const unitSteps = stepsOf(jobs.unit).filter((s) => s.id === "unit");
    expect(unitSteps).toHaveLength(1);
    const run = String(unitSteps[0].run ?? "");
    const testCommands = testCommandsOf(run);
    expect(testCommands).toHaveLength(1);
    // Tam olarak bir `--coverage` anahtarı: `--coverage.enabled=false`, `--no-coverage`, `--coverage.thresholds.*` gibi
    // eşiği ya da ölçümü kapatabilecek ek anahtarlar kırmızı olur.
    expect(coverageFlags(testCommands[0])).toEqual(["--coverage"]);
    // Başka bir yapılandırma dosyası (`--config`, `-c`) eşikleri sessizce değiştirebilir.
    expect(configFlags(testCommands[0])).toEqual([]);
    // `pnpm test` = package.json `test` betiği; orada da ölçümü kapatan ya da yapılandırmayı değiştiren anahtar olamaz.
    const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(typeof pkg.scripts.test).toBe("string");
    expect(coverageFlags(joinContinued(pkg.scripts.test))).toEqual([]);
    expect(configFlags(joinContinued(pkg.scripts.test))).toEqual([]);
    // Eşik sayıları sabitlenmez (başka bir dal yükseltir); yalnız bildirimin var ve sayısal olduğu.
    const config = readFileSync(path.resolve(import.meta.dirname, "../vitest.config.mts"), "utf8");
    expect(config).toMatch(/thresholds:\s*\{[^}]*\blines:\s*\d+(\.\d+)?\b[^}]*\}/);
    expect(config).toMatch(/thresholds:\s*\{[^}]*\bbranches:\s*\d+(\.\d+)?\b[^}]*\}/);
  });

  it("w8-regression kapının dışında kalmaz ve kapıya bağlı değildir", () => {
    expect(jobKey(jobBlock("w8-regression"), "needs")).toBeUndefined();
    expect(jobKey(jobBlock("w8-unit"), "needs")).toBeUndefined();
    expect(Object.keys(jobs["w8-unit"])).not.toContain("needs");
    // Ayrıştırılmış YAML: `"ne\x65ds"` gibi başka yazımlar da yakalanır.
    expect(Object.keys(jobs["w8-regression"])).not.toContain("needs");
  });

  it("iki iş işinde iş düzeyinde continue-on-error yok (kırmızı iş success görünmez)", () => {
    expect(jobKey(work, "continue-on-error")).toBeUndefined();
    expect(jobKey(jobBlock("w8-regression"), "continue-on-error")).toBeUndefined();
    expect(Object.keys(jobs["w8-regression"])).not.toContain("continue-on-error");
    expect(Object.keys(jobs["w8-unit"])).not.toContain("continue-on-error");
    expect(jobBlock("w8-unit")).not.toMatch(/continue-on-error/);
    expect(jobBlock("w8-regression-gate")).not.toMatch(/continue-on-error/);
    expect(work).not.toMatch(/^ {4}\S*continue-on-error/m);
    expect(jobBlock("w8-regression")).not.toMatch(/^ {4}\S*continue-on-error/m);
  });

  it("zorunlu görünen ad ci.yml'de tam bir işte geçer", () => {
    const named = [...ci.matchAll(/^ {4}name:[ \t]*(.*)$/gm)].filter((m) => m[1].replace(/^['"]|['"]$/g, "") === REQUIRED_NAME);
    expect(named).toHaveLength(1);
  });

  it("zorunlu görünen adı yalnız kapı işi taşır (ayrıştırılmış YAML; başka iş taşıyamaz)", () => {
    const carriers = Object.entries(jobs)
      .filter(([, job]) => String(job.name ?? "").trim() === REQUIRED_NAME)
      .map(([id]) => id);
    expect(carriers).toEqual(["build-and-test"]);
  });

  it("kapı adımı: env sonuçları doğru işten okur, her ad env'de tam bir kez geçer", () => {
    expect(gate).toMatch(/^ {8}PRODUCTION_RESULT: \$\{\{ needs\.production-mode\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}UNIT_RESULT: \$\{\{ needs\.unit\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}W8_RESULT: \$\{\{ needs\.w8-regression-gate\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}W8_UNIT_RESULT: \$\{\{ needs\.w8-unit\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}E2E_RESULT: \$\{\{ needs\.production-e2e-gate\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}OSV_RESULT: \$\{\{ needs\.osv-scanner\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}GITLEAKS_RESULT: \$\{\{ needs\.gitleaks\.result \}\}$/m);
    expect(gate).toMatch(/^ {8}MEASUREMENT_RESULT: \$\{\{ needs\.measurement-e2e\.result \}\}$/m);
    const envBlock = gate.match(/^ {6}env:\n((?: {8}.*\n)+)/m)?.[1] ?? "";
    expect(envBlock.match(/^ {8}PRODUCTION_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}W8_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}UNIT_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}W8_UNIT_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}E2E_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}OSV_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}GITLEAKS_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}MEASUREMENT_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}PRODUCTION_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}W8_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}UNIT_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}W8_UNIT_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}E2E_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}OSV_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}GITLEAKS_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}MEASUREMENT_RESULT:/gm)).toHaveLength(1);
    // env bloğunda (yorum satırları hariç) tam sekiz anahtar vardır.
    expect(envBlock.trimEnd().split("\n").filter((l) => !/^\s*#/.test(l))).toHaveLength(8);
    // Ayrıştırılmış YAML: env tam bu sekiz anahtardır (başka anahtar ya da değer yok); iş düzeyinde env de yok.
    expect(stepsOf(gateJob)[0].env).toEqual({
      PRODUCTION_RESULT: "${{ needs.production-mode.result }}",
      UNIT_RESULT: "${{ needs.unit.result }}",
      E2E_RESULT: "${{ needs.production-e2e-gate.result }}",
      W8_UNIT_RESULT: "${{ needs.w8-unit.result }}",
      W8_RESULT: "${{ needs.w8-regression-gate.result }}",
      OSV_RESULT: "${{ needs.osv-scanner.result }}",
      GITLEAKS_RESULT: "${{ needs.gitleaks.result }}",
      MEASUREMENT_RESULT: "${{ needs.measurement-e2e.result }}",
    });
    expect(Object.keys(gateJob)).not.toContain("env");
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
    expect(parsedScript).not.toBeNull();
  });
  const script = (heredoc?.[1] ?? "").split("\n").map((l) => l.replace(/^ {8}/, "")).join("\n") + "\n";
  // The same script from the YAML parser's own reading (the run value, indentation removed).
  const parsedScript = (stepsOf(gateJob)[0].run ?? "").match(/^python3 -I - <<'PY_REQUIRED_GATE'\n([\s\S]*)\nPY_REQUIRED_GATE\n?$/)?.[1] ?? null;
  const results = ["success", "failure", "cancelled", "skipped"];
  // All 256 states of the first four with both scans green, all 16 scan states with the first four green, and a non-green
  // scan next to a non-green first-four job (4^6 states would mean 4096 python runs; each condition is checked on its own).
  const four = results.flatMap((production) => results.flatMap((w8) => results.flatMap((e2e) => results.map((w8Unit) => ({ production, w8, e2e, w8Unit })))));
  const ok = { production: "success", w8: "success", e2e: "success", w8Unit: "success" };
  const cases = [
    ...four.map((c) => ({ ...c, unit: "success", osv: "success", gitleaks: "success" })),
    // YL-081: the job `unit` is waited for: red, cancelled or skipped (missing) turns the required check red, alone and with others.
    ...results.map((unit) => ({ ...ok, unit, osv: "success", gitleaks: "success" })).filter((c) => c.unit !== "success"),
    ...results.filter((r) => r !== "success").flatMap((r) => [
      { ...ok, unit: r, e2e: "failure", osv: "success", gitleaks: "success" },
      { ...ok, unit: r, osv: "failure", gitleaks: "cancelled" },
    ]),
    ...results.flatMap((osv) => results.map((gitleaks) => ({ ...ok, unit: "success", osv, gitleaks }))).filter((c) => c.osv !== "success" || c.gitleaks !== "success"),
    ...results.filter((r) => r !== "success").flatMap((r) => [
      { ...ok, unit: "success", e2e: r, osv: "failure", gitleaks: "success" },
      { ...ok, unit: "success", production: r, osv: "success", gitleaks: "failure" },
      { ...ok, unit: "success", w8: r, osv: "cancelled", gitleaks: "skipped" },
    ]),
  ];

  it("kapı betiği beklenen satırlarla birebir aynı", () => {
    expect(script).toBe(EXPECTED_SCRIPT);
    expect(`${parsedScript}\n`).toBe(EXPECTED_SCRIPT);
  });

  // YL-079c: the choice in a browser is waited for too: anything but success turns the check red, alone and beside another red job.
  const withMeasurement = [
    ...cases.map((c) => ({ ...c, measurement: "success" })),
    ...results.filter((r) => r !== "success").flatMap((measurement) => [
      { ...ok, unit: "success", osv: "success", gitleaks: "success", measurement },
      { ...ok, unit: "success", osv: "success", gitleaks: "failure", measurement },
    ]),
  ];

  it.each(withMeasurement)("production=$production unit=$unit w8=$w8 e2e=$e2e w8Unit=$w8Unit osv=$osv gitleaks=$gitleaks measurement=$measurement", ({ production, unit, w8, e2e, w8Unit, osv, gitleaks, measurement }) => {
    // Every state runs exactly the pinned script text (a changed script turns every state red).
    expect(script).toBe(EXPECTED_SCRIPT);
    const r = spawnSync("python3", ["-I", "-"], {
      input: script,
      encoding: "utf8",
      env: { ...process.env, PRODUCTION_RESULT: production, UNIT_RESULT: unit, W8_RESULT: w8, E2E_RESULT: e2e, W8_UNIT_RESULT: w8Unit, OSV_RESULT: osv, GITLEAKS_RESULT: gitleaks, MEASUREMENT_RESULT: measurement },
    });
    const green = [production, unit, w8, e2e, w8Unit, osv, gitleaks, measurement].every((r) => r === "success");
    expect(r.status === 0).toBe(green);
    expect(r.stdout).toContain(`production-mode result=${production}`);
    expect(r.stdout).toContain(`unit result=${unit}`);
    expect(r.stdout).toContain(`w8-unit result=${w8Unit}`);
    expect(r.stdout).toContain(`w8-regression-gate result=${w8}`);
    expect(r.stdout).toContain(`production-e2e-gate result=${e2e}`);
    expect(r.stdout).toContain(`osv-scanner result=${osv}`);
    expect(r.stdout).toContain(`gitleaks result=${gitleaks}`);
    expect(r.stdout).toContain(`measurement-e2e result=${measurement}`);
    if (w8 !== "success") expect(r.stderr).toContain(`W8_REGRESSION_MODE_NOT_GREEN: job w8-regression-gate result=${w8}`);
    else if (w8Unit !== "success") expect(r.stderr).toContain(`W8_UNIT_NOT_GREEN: job w8-unit result=${w8Unit}`);
    else if (production !== "success") expect(r.stderr).toContain(`PRODUCTION_MODE_NOT_GREEN: job production-mode result=${production}`);
    else if (unit !== "success") expect(r.stderr).toContain(`UNIT_NOT_GREEN: job unit result=${unit}`);
    else if (e2e !== "success") expect(r.stderr).toContain(`PRODUCTION_E2E_NOT_GREEN: job production-e2e-gate result=${e2e}`);
    else if (osv !== "success") expect(r.stderr).toContain(`OSV_SCANNER_NOT_GREEN: job osv-scanner result=${osv}`);
    else if (gitleaks !== "success") expect(r.stderr).toContain(`GITLEAKS_NOT_GREEN: job gitleaks result=${gitleaks}`);
    else if (measurement !== "success") expect(r.stderr).toContain(`MEASUREMENT_E2E_NOT_GREEN: job measurement-e2e result=${measurement}`);
    else expect(r.stdout).toContain("All eight jobs are success.");
  });
});

// Production e2e runs in four parallel shards (own jobs, not in production-mode); a gate job judges the four reports.
const shard = jobs["production-e2e"];
const e2eGate = jobs["production-e2e-gate"];
const shardRuns = stepsOf(shard).map((st) => String(st.run ?? ""));
const EXPECTED_E2E_GATE_SCRIPT = [
  "from pathlib import Path",
  "import os, json",
  "result = os.environ['SHARDS_RESULT']",
  "print('production-e2e result=' + result)",
  "if result != 'success':",
  "    raise SystemExit('PRODUCTION_E2E_NOT_GREEN: job production-e2e result=' + result)",
  "reports = sorted(Path(os.environ['RUNNER_TEMP'], 'shards').rglob('results-shard-*.json'))",
  "if len(reports) != 4:",
  "    raise SystemExit('PRODUCTION_E2E_REPORTS: expected exactly 4 shard reports, found ' + str(len(reports)))",
  "totals = {'expected': 0, 'unexpected': 0, 'flaky': 0, 'skipped': 0}",
  "css_specs = []",
  "shards = []",
  "def visit(suites):",
  "    for suite in suites:",
  "        for spec in suite.get('specs', []):",
  "            if spec.get('file', '').endswith('tailwind-migration.spec.ts'):",
  "                css_specs.append(spec)",
  "        visit(suite.get('suites', []))",
  "for report in reports:",
  "    browser = json.loads(report.read_text())",
  "    shard = browser.get('config', {}).get('shard') or {}",
  "    shards.append((shard.get('current'), shard.get('total')))",
  "    for key in totals:",
  "        totals[key] += browser['stats'].get(key, 0)",
  "    visit(browser['suites'])",
  "if sorted(shards, key=str) != [(1, 4), (2, 4), (3, 4), (4, 4)]:",
  "    raise SystemExit('PRODUCTION_E2E_SHARD_IDENTITY: reports are not exactly shards 1, 2, 3, 4 of 4: ' + str(shards))",
  "print(json.dumps({'reports': [r.name for r in reports], 'stats': totals, 'css_cases': len(css_specs)}))",
  "css_pass = len(css_specs) == 3 and all(spec.get('ok') is True and spec.get('tests') and all(test.get('status') == 'expected' and test.get('results') and all(run.get('status') == 'passed' for run in test['results']) for test in spec['tests']) for spec in css_specs)",
  "if totals['expected'] <= 0 or any(totals[k] for k in ['unexpected', 'flaky', 'skipped']) or not css_pass:",
  "    raise SystemExit('PRODUCTION_E2E_FAILED_SKIPPED_FLAKY_OR_MISSING_CSS')",
  "print('Production e2e shards are clean.')",
  "",
].join("\n");
const gateRun = stepsOf(e2eGate).map((st) => String(st.run ?? "")).join("\n");

describe("production e2e: dört paralel shard + kapı (production-mode içinde değil)", () => {
  it("production-mode artık Chromium kurmaz, Playwright koşmaz, e2e/chromium adımı yok", () => {
    expect(stepsOf(workJob).filter((st) => /playwright (?:test|install)/.test(String(st.run ?? "")))).toEqual([]);
    expect(stepsOf(workJob).map((st) => st.id)).not.toContain("e2e");
    expect(stepsOf(workJob).map((st) => st.id)).not.toContain("chromium");
    expect(work).not.toMatch(/tailwind-migration/);
  });

  it("shard işi: matrix 1..4, fail-fast false, needs yok, timeout 15, aynı env, bayrak kapalı", () => {
    expect(shard.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2, 3, 4] } });
    expect(Object.keys(shard)).not.toContain("needs");
    expect(Object.keys(shard)).not.toContain("continue-on-error");
    expect(shard["timeout-minutes"]).toBe(15);
    expect(shard.env).toMatchObject({ NEXT_TELEMETRY_DISABLED: "1", YULA_E2E_PORT: "4189" });
    expect(Object.keys(shard.env as object)).not.toContain("NEXT_PUBLIC_W8_EXPERIENCE");
    expect(jobBlock("production-e2e")).not.toMatch(/continue-on-error/);
  });

  it("shard işi: tam SHA checkout, HEAD doğrulaması, dondurulmuş kurulum, build, Chromium", () => {
    const steps = stepsOf(shard);
    expect(String(steps[0].uses)).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(steps[0].with).toMatchObject({ "persist-credentials": false, ref: "${{ github.event.pull_request.head.sha || github.sha }}" });
    expect(shard.env).toMatchObject({ EXPECTED_COMMIT: "${{ github.event.pull_request.head.sha || github.sha }}" });
    expect(shardRuns).toContain('test "$(git rev-parse HEAD)" = "$EXPECTED_COMMIT"');
    for (const cmd of ["pnpm install --frozen-lockfile", "pnpm build", "bash .github/ci/install-chromium.sh"]) expect(shardRuns).toContain(cmd);
    expect(shardRuns.indexOf("pnpm build")).toBeLessThan(shardRuns.findIndex((r) => r.startsWith("pnpm exec playwright test")));
  });

  it("shard işi: eski komut birebir + --shard, shard başına JSON, sonra ağaç değişmedi, yalnız JSON yüklenir, 400 MiB bütçe", () => {
    expect(shardRuns.filter((r) => r.startsWith("pnpm exec playwright test"))).toEqual([
      "pnpm exec playwright test --project=production --grep-invert '@hardware-webgl' --workers=1 --retries=0 --reporter=list,json --trace=retain-on-failure --shard=${{ matrix.shard }}/4",
    ]);
    const e2eStep = stepsOf(shard).find((st) => String(st.run ?? "").startsWith("pnpm exec playwright test"));
    expect(e2eStep?.env).toEqual({ PWTEST_SHARD_WEIGHTS: "3:242:199:589", PLAYWRIGHT_JSON_OUTPUT_FILE: "playwright-report/results-shard-${{ matrix.shard }}.json" });
    expect(e2eStep).not.toHaveProperty("continue-on-error");
    expect(shardRuns.join("\n")).toMatch(/git diff --exit-code\ngit diff --cached --exit-code/);
    const up = stepsOf(shard).filter((st) => String(st.uses ?? "").startsWith("actions/upload-artifact@"));
    expect(up).toHaveLength(1);
    expect(up[0].if).toBe("always()");
    expect(up[0].with).toEqual({
      name: "production-e2e-shard-${{ matrix.shard }}",
      path: "playwright-report/results-shard-${{ matrix.shard }}.json",
      "if-no-files-found": "error",
      "retention-days": 3,
      overwrite: true,
    });
    expect(shardRuns.join("\n")).toContain("400 * 1024 * 1024");
  });

  it("kapı işi: needs production-e2e, always(), sabitlenmiş indirme, tam 4 rapor, toplam sayımlar, CSS 3 spec", () => {
    expect(e2eGate.needs).toEqual(["production-e2e"]);
    expect(e2eGate.if).toBe("${{ always() }}");
    expect(Object.keys(e2eGate)).not.toContain("continue-on-error");
    const dl = stepsOf(e2eGate).filter((st) => String(st.uses ?? "").startsWith("actions/download-artifact@"));
    expect(dl).toHaveLength(1);
    expect(String(dl[0].uses)).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/);
    expect(gateRun).toContain("python3 -I -");
    expect(gateRun).toContain("result != 'success'");
    expect(gateRun).toContain("len(reports) != 4");
    expect(gateRun).toContain("totals['expected'] <= 0");
    expect(gateRun).toContain("['unexpected', 'flaky', 'skipped']");
    expect(gateRun).toContain("tailwind-migration.spec.ts");
    expect(gateRun).toContain("len(css_specs) == 3");
    expect(e2eGate.env).toEqual({ SHARDS_RESULT: "${{ needs.production-e2e.result }}" });
  });
  it("kapı işi: iş ya da adım düzeyinde continue-on-error yok, adım düzeyinde if yok, betik birebir sabit", () => {
    expect(Object.keys(e2eGate)).not.toContain("continue-on-error");
    expect(e2eGate["timeout-minutes"]).toBe(5);
    for (const step of stepsOf(e2eGate)) {
      expect(Object.keys(step)).not.toContain("continue-on-error");
      expect(Object.keys(step)).not.toContain("if");
    }
    expect(e2eGate.name).not.toBe(REQUIRED_NAME);
    const scripts = stepsOf(e2eGate)
      .map((st) => String(st.run ?? "").match(/^python3 -I - <<'PY_E2E_GATE'\n([\s\S]*)\nPY_E2E_GATE\n?$/)?.[1])
      .filter((x) => x !== undefined);
    expect(scripts).toHaveLength(1);
    expect(`${scripts[0]}\n`).toBe(EXPECTED_E2E_GATE_SCRIPT);
  });

  it("kapı betiği: her rapor kendi shard kimliğini taşır (1, 2, 3, 4 / 4)", () => {
    expect(EXPECTED_E2E_GATE_SCRIPT).toContain("config");
    expect(EXPECTED_E2E_GATE_SCRIPT).toContain("[(1, 4), (2, 4), (3, 4), (4, 4)]");
  });

  it("shard yüklemesi overwrite: true (tek shard yeniden koşunca ad çakışması olmaz)", () => {
    const up = stepsOf(shard).find((st) => String(st.uses ?? "").startsWith("actions/upload-artifact@"));
    expect((up?.with as Record<string, unknown>).overwrite).toBe(true);
  });
});

// W8 regression e2e: the same pattern with ten shards (own jobs), a gate job judging the reports, and the four W8 unit files in
// their own job so they run exactly once.
const w8Shard = jobs["w8-regression"];
const w8Gate = jobs["w8-regression-gate"];
const w8Unit = jobs["w8-unit"];
const w8ShardRuns = stepsOf(w8Shard).map((st) => String(st.run ?? ""));
const EXPECTED_W8_GATE_SCRIPT = [
  "from pathlib import Path",
  "import os, json",
  "result = os.environ['SHARDS_RESULT']",
  "print('w8-regression result=' + result)",
  "if result != 'success':",
  "    raise SystemExit('W8_REGRESSION_NOT_GREEN: job w8-regression result=' + result)",
  "reports = sorted(Path(os.environ['RUNNER_TEMP'], 'shards').rglob('w8-results-shard-*.json'))",
  "if len(reports) != 10:",
  "    raise SystemExit('W8_REGRESSION_REPORTS: expected exactly 10 shard reports, found ' + str(len(reports)))",
  "totals = {'expected': 0, 'unexpected': 0, 'flaky': 0, 'skipped': 0}",
  "shards = []",
  "for report in reports:",
  "    browser = json.loads(report.read_text())",
  "    shard = browser.get('config', {}).get('shard') or {}",
  "    shards.append((shard.get('current'), shard.get('total')))",
  "    for key in totals:",
  "        totals[key] += browser['stats'].get(key, 0)",
  "if sorted(shards, key=str) != sorted([(1, 10), (2, 10), (3, 10), (4, 10), (5, 10), (6, 10), (7, 10), (8, 10), (9, 10), (10, 10)], key=str):",
  "    raise SystemExit('W8_REGRESSION_SHARD_IDENTITY: reports are not exactly shards 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 of 10: ' + str(shards))",
  "print(json.dumps({'reports': [r.name for r in reports], 'stats': totals}))",
  "if totals['expected'] <= 0 or any(totals[k] for k in ['unexpected', 'flaky', 'skipped']):",
  "    raise SystemExit('W8_REGRESSION_FAILED_SKIPPED_OR_FLAKY')",
  "print('W8 regression shards are clean.')",
  "",
].join("\n");
const W8_UNIT_COMMAND =
  'pnpm exec vitest run tests/home-page-claim-gate.test.tsx tests/content-locale-wiring.test.tsx tests/experience-locale-content.test.tsx tests/page-revalidate.test.tsx --reporter=default --reporter=json --outputFile="$RUNNER_TEMP/w8-unit-results.json"';

describe("W8 regression: on paralel shard + kapı + ayrı birim işi", () => {
  it("shard işi: matrix 1..10, fail-fast false, needs yok, timeout 30, bayrak açık, port 4193", () => {
    expect(w8Shard.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } });
    expect(Object.keys(w8Shard)).not.toContain("needs");
    expect(Object.keys(w8Shard)).not.toContain("continue-on-error");
    expect(w8Shard["timeout-minutes"]).toBe(30);
    expect(w8Shard.env).toEqual({
      NEXT_TELEMETRY_DISABLED: "1",
      YULA_E2E_PORT: "4193",
      NEXT_PUBLIC_W8_EXPERIENCE: "1",
      EXPECTED_COMMIT: "${{ github.event.pull_request.head.sha || github.sha }}",
    });
    expect(w8Shard.name).not.toBe(REQUIRED_NAME);
  });

  it("shard işi: tam SHA checkout, HEAD doğrulaması, dondurulmuş kurulum, build, Chromium, vitest yok", () => {
    const steps = stepsOf(w8Shard);
    expect(String(steps[0].uses)).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(steps[0].with).toMatchObject({ "persist-credentials": false, ref: "${{ github.event.pull_request.head.sha || github.sha }}" });
    expect(w8ShardRuns).toContain('test "$(git rev-parse HEAD)" = "$EXPECTED_COMMIT"');
    for (const cmd of ["pnpm install --frozen-lockfile", "pnpm build", "bash .github/ci/install-chromium.sh"]) expect(w8ShardRuns).toContain(cmd);
    expect(w8ShardRuns.indexOf("pnpm build")).toBeLessThan(w8ShardRuns.findIndex((r) => r.startsWith("pnpm exec playwright test")));
    expect(w8ShardRuns.filter((r) => /vitest/.test(r))).toEqual([]);
  });

  it("shard işi: eski komut birebir + --shard, shard başına JSON, ağaç değişmedi, yalnız JSON yüklenir, 400 MiB bütçe", () => {
    expect(w8ShardRuns.filter((r) => r.startsWith("pnpm exec playwright test"))).toEqual([
      "pnpm exec playwright test --project=w8-regression --grep-invert '@hardware-webgl' --workers=1 --retries=0 --reporter=list,json --trace=retain-on-failure --shard=${{ matrix.shard }}/10",
    ]);
    const e2eStep = stepsOf(w8Shard).find((st) => String(st.run ?? "").startsWith("pnpm exec playwright test"));
    expect(e2eStep?.env).toEqual({ PWTEST_SHARD_WEIGHTS: "85:41:69:21:9:16:10:64:62:107", PLAYWRIGHT_JSON_OUTPUT_FILE: "playwright-report/w8-results-shard-${{ matrix.shard }}.json" });
    expect(e2eStep).not.toHaveProperty("continue-on-error");
    expect(w8ShardRuns.join("\n")).toMatch(/git diff --exit-code\ngit diff --cached --exit-code/);
    const up = stepsOf(w8Shard).filter((st) => String(st.uses ?? "").startsWith("actions/upload-artifact@"));
    expect(up).toHaveLength(1);
    expect(up[0].if).toBe("always()");
    expect(up[0].with).toEqual({
      name: "w8-regression-shard-${{ matrix.shard }}",
      path: "playwright-report/w8-results-shard-${{ matrix.shard }}.json",
      "if-no-files-found": "error",
      "retention-days": 3,
      overwrite: true,
    });
    expect(w8ShardRuns.join("\n")).toContain("400 * 1024 * 1024");
  });

  it("birim işi: needs yok, continue-on-error yok, bayrak açık, dört dosya birebir, sıfır atlama denetimi var, adımlarda if yok", () => {
    expect(Object.keys(w8Unit)).not.toContain("needs");
    expect(Object.keys(w8Unit)).not.toContain("continue-on-error");
    expect(Object.keys(w8Unit)).not.toContain("strategy");
    expect(w8Unit.name).not.toBe(REQUIRED_NAME);
    expect(w8Unit.env).toEqual({ NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_W8_EXPERIENCE: "1" });
    const runs = stepsOf(w8Unit).map((st) => String(st.run ?? ""));
    expect(runs.filter((r) => /vitest/.test(r))).toEqual([W8_UNIT_COMMAND]);
    expect(runs.join("\n")).toContain("counts['numTotalTests'] <= 0 or counts['numPassedTests'] != counts['numTotalTests'] or any(counts[k] for k in ['numFailedTests', 'numPendingTests', 'numTodoTests'])");
    expect(runs).toContain("pnpm install --frozen-lockfile");
    for (const step of stepsOf(w8Unit)) {
      expect(Object.keys(step)).not.toContain("continue-on-error");
      expect(Object.keys(step)).not.toContain("if");
    }
    expect(String(stepsOf(w8Unit)[0].uses)).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
  });

  it("kapı işi: needs w8-regression, always(), sabitlenmiş indirme, CSS denetimi yok, betik birebir sabit", () => {
    expect(w8Gate.needs).toEqual(["w8-regression"]);
    expect(w8Gate.if).toBe("${{ always() }}");
    expect(Object.keys(w8Gate)).not.toContain("continue-on-error");
    expect(w8Gate["timeout-minutes"]).toBe(5);
    expect(w8Gate.name).not.toBe(REQUIRED_NAME);
    expect(w8Gate.env).toEqual({ SHARDS_RESULT: "${{ needs.w8-regression.result }}" });
    const dl = stepsOf(w8Gate).filter((st) => String(st.uses ?? "").startsWith("actions/download-artifact@"));
    expect(dl).toHaveLength(1);
    expect(String(dl[0].uses)).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/);
    expect(dl[0].with).toMatchObject({ pattern: "w8-regression-shard-*" });
    for (const step of stepsOf(w8Gate)) {
      expect(Object.keys(step)).not.toContain("continue-on-error");
      expect(Object.keys(step)).not.toContain("if");
    }
    const scripts = stepsOf(w8Gate)
      .map((st) => String(st.run ?? "").match(/^python3 -I - <<'PY_W8_GATE'\n([\s\S]*)\nPY_W8_GATE\n?$/)?.[1])
      .filter((x) => x !== undefined);
    expect(scripts).toHaveLength(1);
    expect(`${scripts[0]}\n`).toBe(EXPECTED_W8_GATE_SCRIPT);
    expect(EXPECTED_W8_GATE_SCRIPT).toContain("[(1, 10), (2, 10), (3, 10), (4, 10), (5, 10), (6, 10), (7, 10), (8, 10), (9, 10), (10, 10)]");
  });

  it("kapı betiği gerçek rapor üzerinde: temiz geçer; kimlik, sayı, unexpected/flaky/skipped hatası kırmızı yapar", () => {
    const run = (result: string, reports: unknown[]) => {
      const dir = mkdtempSync(path.join(tmpdir(), "w8gate-"));
      mkdirSync(path.join(dir, "shards", "x"), { recursive: true });
      reports.forEach((rep, i) => writeFileSync(path.join(dir, "shards", "x", `w8-results-shard-${i + 1}.json`), JSON.stringify(rep)));
      const r = spawnSync("python3", ["-I", "-"], { input: EXPECTED_W8_GATE_SCRIPT, encoding: "utf8", env: { ...process.env, SHARDS_RESULT: result, RUNNER_TEMP: dir } });
      rmSync(dir, { recursive: true, force: true });
      return r;
    };
    const rep = (current: number, stats: Record<string, number> = {}) => ({ config: { shard: { current, total: 10 } }, stats: { expected: 5, unexpected: 0, flaky: 0, skipped: 0, ...stats } });
    const clean = [rep(1), rep(2), rep(3), rep(4), rep(5), rep(6), rep(7), rep(8), rep(9), rep(10)];
    expect(run("success", clean).status).toBe(0);
    expect(run("failure", clean).status).not.toBe(0);
    expect(run("success", clean.slice(0, 9)).status).not.toBe(0);
    expect(run("success", clean.slice(0, 2)).status).not.toBe(0);
    expect(run("success", [rep(1), rep(1), rep(3), rep(4), rep(5), rep(6), rep(7), rep(8), rep(9), rep(10)]).status).not.toBe(0);
    expect(run("success", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => rep(n, { expected: 0 }))).status).not.toBe(0);
    for (const k of ["unexpected", "flaky", "skipped"]) expect(run("success", [rep(1), rep(2), rep(3), rep(4), rep(5), rep(6), rep(7), rep(8), rep(9), rep(10, { [k]: 1 })]).status).not.toBe(0);
  });
});

// YL-081b: job time limits come from measured times (table in .github/ci/README.md); verify-components is blocking.
const readme = readFileSync(path.resolve(import.meta.dirname, "../.github/ci/README.md"), "utf8");
const limitRows = readme
  .slice(readme.indexOf("### Job time limits (YL-081b, YL-081, YL-081d)"))
  .split("\n")
  .filter((l) => /^\|\s*`/.test(l))
  .map((l) => l.split("|").map((c) => c.trim()))
  .map((c) => ({ ids: [...c[1].matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]), time: Number(c[2]), limit: Number(c[3]) }));
const tableOf = new Map(limitRows.flatMap((r) => r.ids.map((id) => [id, r] as const)));

describe("job time limits (YL-081b)", () => {
  it("every job has a numeric timeout-minutes and a row in the README table", () => {
    for (const [id, job] of Object.entries(jobs)) {
      expect(typeof job["timeout-minutes"], id).toBe("number");
      expect(tableOf.has(id), `${id} is in the README table`).toBe(true);
    }
    for (const id of tableOf.keys()) expect(Object.keys(jobs), `table row ${id} is a job`).toContain(id);
  });

  it("the README times are the numbers of the table (five main runs, web-checks-2026-12-22.md; estimates for the split jobs)", () => {
    const measured: Record<string, number> = {
      "production-mode": 5.6, "unit-shard": 6.5, unit: 1.5, "production-e2e": 5.5, "w8-regression": 9.3, lighthouse: 6.1, "leads-open-e2e": 4.9, "candidate-e2e": 9.0, "measurement-e2e": 5.0, "engines-e2e": 7.3, "worker-boundary": 12.0, "worker-size": 0.5, "mobile-e2e": 5.6,
      "w8-unit": 0.5, "osv-scanner": 0.5, gitleaks: 0.5, "production-e2e-gate": 0.5, "w8-regression-gate": 0.5, "build-and-test": 0.5, "deploy-gate": 0.5,
    };
    for (const [id, time] of Object.entries(measured)) expect(tableOf.get(id)?.time, id).toBe(time);
    expect(Object.keys(measured).sort()).toEqual(Object.keys(jobs).sort());
  });

  it("each limit equals the table, is at least twice the highest time, a multiple of 5 and never below 5", () => {
    for (const [id, job] of Object.entries(jobs)) {
      const row = tableOf.get(id)!;
      const limit = job["timeout-minutes"] as number;
      expect(Number.isFinite(row.time) && row.time > 0, `${id} time`).toBe(true);
      expect(limit, `${id} matches the table`).toBe(row.limit);
      expect(limit, `${id} is at least twice ${row.time}`).toBeGreaterThanOrEqual(2 * row.time);
      expect(limit % 5, `${id} is a multiple of 5`).toBe(0);
      expect(limit, `${id} is at least 5`).toBeGreaterThanOrEqual(5);
    }
  });

  it("no step has its own timeout-minutes at or above its job's limit", () => {
    for (const [id, job] of Object.entries(jobs)) {
      for (const st of job.steps ?? []) {
        const own = st["timeout-minutes"];
        if (own !== undefined) expect(Number(own), `${id}: ${String(st.name)}`).toBeLessThan(job["timeout-minutes"] as number);
      }
    }
  });
});

describe("verify-components --installed is blocking (YL-081b)", () => {
  const componentsStep = stepsOf(workJob).find((st) => st.id === "components");
  const collectStep = stepsOf(workJob).find((st) => st.id === "collect");
  const requiredOf = (run: string): string[] =>
    JSON.parse((run.match(/required = (\[.*?\])\n/)?.[1] ?? "[]").replace(/'/g, '"'));

  it("the step is in production-mode's `required` list and mobile-e2e no longer calls it", () => {
    expect(componentsStep).toBeDefined();
    expect(String(componentsStep?.run)).toContain("node scripts/verify-components.mjs --installed");
    expect(requiredOf(String(collectStep?.run))).toContain("components");
    expect(String(componentsStep?.run)).not.toMatch(/\|\|\s*(true|echo)/);
    const mobile = stepsOf(jobs["mobile-e2e"]).map((st) => String(st.run ?? "")).join("\n");
    expect(mobile).not.toContain("verify-components");
    const calls = Object.values(jobs).flatMap((j) => stepsOf(j)).filter((st) => String(st.run ?? "").includes("verify-components"));
    expect(calls.length).toBe(1);
  });

  it("a failing check ends the step with its exit code", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "components-"));
    mkdirSync(path.join(dir, "temp", "verification-evidence"), { recursive: true });
    mkdirSync(path.join(dir, "scripts"), { recursive: true });
    const run = (exit: number) => {
      writeFileSync(path.join(dir, "scripts", "verify-components.mjs"), `console.log("stub"); process.exit(${exit});\n`);
      return spawnSync("bash", ["-c", String(componentsStep?.run)], {
        cwd: dir, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: path.join(dir, "temp"), GITHUB_STEP_SUMMARY: path.join(dir, "summary.md") },
      });
    };
    expect(run(0).status).toBe(0);
    expect(run(1).status).toBe(1);
    expect(readFileSync(path.join(dir, "summary.md"), "utf8")).toContain("FAILED");
    rmSync(dir, { recursive: true, force: true });
  }, 30000);

  it("the collect step turns the job red when `components` fails, and only then", () => {
    const script = String(collectStep?.run).match(/^python3 -I - <<'PY_RESULTS'\n([\s\S]*)\nPY_RESULTS\n?$/)?.[1] ?? "";
    expect(script).not.toBe("");
    const names = requiredOf(String(collectStep?.run));
    const run = (components: string) => {
      const dir = mkdtempSync(path.join(tmpdir(), "collect-"));
      const steps = Object.fromEntries(names.map((n) => [n, { outcome: n === "components" ? components : "success", conclusion: "success" }]));
      const r = spawnSync("python3", ["-I", "-"], {
        input: script, encoding: "utf8", cwd: path.resolve(import.meta.dirname, ".."),
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: path.join(dir, "summary.md"), STEP_RESULTS: JSON.stringify(steps) },
      });
      const report = JSON.parse(readFileSync(path.join(dir, "verification-evidence", "verification-results.json"), "utf8")) as { technical_checks: string; blocking_issues: string[] };
      rmSync(dir, { recursive: true, force: true });
      expect(r.status).toBe(0);
      return report;
    };
    const red = run("failure");
    expect(red.technical_checks).toBe("FAIL_OR_UNRUN");
    expect(run("success").technical_checks).toBe("PASS");
    expect(red.blocking_issues).toContain("components:failure");
    expect(run("success").blocking_issues.filter((i) => i.startsWith("components"))).toEqual([]);
  });
});

describe("the unit tests have their own job (YL-081)", () => {
  // YL-081e: three shards do the work (two until 2026-12-27), the job `unit` judges them together.
  const shardJob = jobs["unit-shard"];
  const shardRuns = stepsOf(shardJob).map((st) => String(st.run ?? ""));
  const unitJob = jobs.unit;
  const unitRuns = stepsOf(unitJob).map((st) => String(st.run ?? ""));
  const collectRun = String(stepsOf(workJob).find((st) => st.id === "collect")?.run ?? "");

  it("production-mode no longer runs the unit tests, has no database service and does not list them as required", () => {
    expect(stepsOf(workJob).filter((st) => st.id === "unit" || st.id === "unit_reports")).toEqual([]);
    expect(stepsOf(workJob).map((st) => String(st.run ?? "")).filter((r) => /\bpnpm test\b/.test(r))).toEqual([]);
    expect(Object.keys(workJob)).not.toContain("services");
    expect(collectRun).not.toMatch(/'unit'|unit-results|unit_reports/);
  });

  it("unit-shard is a plain job in three shards: no needs, no job-level if, no continue-on-error anywhere, PostgreSQL 17 started before the tests", () => {
    expect(shardJob.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2, 3] } });
    expect(Object.keys(shardJob)).not.toContain("needs");
    expect(Object.keys(shardJob)).not.toContain("if");
    expect(shardJob.name).not.toBe(REQUIRED_NAME);
    for (const id of ["unit-shard", "unit"]) expect(jobBlock(id)).not.toMatch(/continue-on-error/);
    expect(Object.keys(shardJob)).not.toContain("services");
    const started = stepsOf(shardJob).findIndex((st) => st.run === "bash .github/ci/start-postgres.sh");
    expect(started).toBeGreaterThan(-1);
    expect(Object.keys(stepsOf(shardJob)[started])).not.toContain("if");
    expect(started).toBeLessThan(stepsOf(shardJob).findIndex((st) => st.id === "unit"));
    expect(shardRuns.join("\n")).toContain("assert.match(result.rows[0].server_version_num, /^17[0-9]{4}$/)");
  });

  it("same command as before with the four flag-on exclusions; only the shard, its report and the floor of zero for a part of the tests are added", () => {
    const test = shardRuns.flatMap((r) => testCommandsOf(r));
    expect(test.map((t) => t.trim())).toEqual([
      "pnpm test --exclude tests/home-page-claim-gate.test.tsx --exclude tests/content-locale-wiring.test.tsx --exclude tests/experience-locale-content.test.tsx --exclude tests/page-revalidate.test.tsx --shard=${{ matrix.shard }}/3 --coverage --coverage.thresholds.lines=0 --coverage.thresholds.branches=0 --reporter=default --reporter=blob --outputFile.blob=\"$RUNNER_TEMP/verification-evidence/unit-blob-${{ matrix.shard }}.json\"",
    ]);
    const unitStep = stepsOf(shardJob).find((st) => st.id === "unit");
    expect(unitStep?.env).toEqual({ USER: "postgres", ATTRIBUTION_TEST_DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/yula_attribution_test" });
    expect(shardRuns.join("\n")).toContain('verify-published-source.py');
    expect(shardRuns.join("\n")).toContain("git -C ../links diff --exit-code");
    expect(shardRuns.join("\n")).toContain("git -C ../links checkout --detach FETCH_HEAD");
    const up = stepsOf(shardJob).filter((st) => String(st.uses ?? "").startsWith("actions/upload-artifact@"));
    expect(up.map((st) => [st.if, st.with])).toEqual([["always()", {
      name: "unit-shard-${{ matrix.shard }}", path: "${{ runner.temp }}/verification-evidence/unit-blob-${{ matrix.shard }}.json",
      "if-no-files-found": "error", "retention-days": 3, overwrite: true,
    }]]);
  });

  it("the gate `unit` always runs, needs all shards green, exactly three reports, and keeps the real coverage floor and the report checks", () => {
    expect(unitJob.needs).toEqual(["unit-shard"]);
    expect(unitJob.if).toBe("${{ always() }}");
    expect(unitJob.name).not.toBe(REQUIRED_NAME);
    expect(unitJob.env).toMatchObject({ SHARDS_RESULT: "${{ needs.unit-shard.result }}" });
    expect(unitRuns[0]).toBe('echo "unit-shard result=$SHARDS_RESULT"\ntest "$SHARDS_RESULT" = "success"\n');
    const merge = unitRuns.flatMap((r) => testCommandsOf(r));
    // Whole and exact: nothing may be hung behind it, because the floor speaks only through the exit code.
    expect(merge).toEqual([
      'pnpm test --merge-reports="$RUNNER_TEMP/unit-shards" --coverage --reporter=default --reporter=json --outputFile="$RUNNER_TEMP/verification-evidence/unit-results.json" 2>&1 | tee "$RUNNER_TEMP/verification-evidence/unit.log"',
    ]);
    const gateSteps = stepsOf(unitJob);
    const mergeStep = gateSteps.find((st) => st.id === "unit");
    expect(String(mergeStep?.run)).toMatch(/^set -euo pipefail\n/);
    expect(mergeStep).not.toHaveProperty("if");
    expect(gateSteps[0]).not.toHaveProperty("if");
    for (const st of gateSteps) expect([undefined, "${{ !cancelled() }}"], String(st.name)).toContain(st.if);
    expect(unitRuns.join("\n")).toContain('= "unit-blob-1.json unit-blob-2.json unit-blob-3.json "');
    const dl = stepsOf(unitJob).filter((st) => String(st.uses ?? "").startsWith("actions/download-artifact@"));
    expect(dl.map((st) => st.with)).toEqual([{ pattern: "unit-shard-*", path: "${{ runner.temp }}/unit-shards", "merge-multiple": true }]);
    expect(unitRuns.join("\n")).toContain('check-reports.py unit --label "production-mode unit"');
    expect(unitRuns.join("\n")).toContain("coverage/coverage-summary.json");
    const first = (result: string) => spawnSync("bash", ["-e", "-c", unitRuns[0]], { env: { ...process.env, SHARDS_RESULT: result } }).status;
    expect([first("success"), first("failure"), first("cancelled"), first("skipped"), first("")]).toEqual([0, 1, 1, 1, 1]);
  });

  it("the report check is red with a missing third report, with any other one missing and with one too many", () => {
    const line = unitRuns.flatMap((r) => r.split("\n")).find((l) => l.startsWith('test "$(ls "$RUNNER_TEMP/unit-shards"'));
    expect(line).toBeDefined();
    const run = (names: string[]) => {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "unit-reports-")));
      mkdirSync(path.join(dir, "unit-shards"));
      for (const n of names) writeFileSync(path.join(dir, "unit-shards", n), "");
      const r = spawnSync("bash", ["-euo", "pipefail", "-c", String(line)], { env: { ...process.env, RUNNER_TEMP: dir } });
      rmSync(dir, { recursive: true, force: true });
      return r.status;
    };
    const all = [1, 2, 3].map((n) => `unit-blob-${n}.json`);
    expect(run(all)).toBe(0);
    for (const gone of all) expect(run(all.filter((n) => n !== gone)), `without ${gone}`).toBe(1);
    expect(run([])).toBe(1);
    expect(run([...all, "unit-blob-4.json"])).toBe(1);
  });

  it("the file step turns the gate red when a test file ran in no shard, in both, or is unknown", () => {
    const script = unitRuns.map((r) => r.match(/^python3 -I - <<'PY_UNIT_FILES'\n([\s\S]*)\nPY_UNIT_FILES\n?$/)?.[1]).find((r) => r !== undefined) ?? "";
    expect(script).not.toBe("");
    const elsewhere = ["home-page-claim-gate", "content-locale-wiring", "experience-locale-content", "page-revalidate"].map((f) => `${f}.test.tsx`);
    const run = (ran: string[], leaveOut?: string) => {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "unit-files-")));
      mkdirSync(path.join(dir, "verification-evidence"));
      mkdirSync(path.join(dir, "tests", "deep"), { recursive: true });
      for (const f of ["a.test.ts", "b.test.tsx", "deep/c.test.ts", "helper.ts", ...elsewhere]) if (f !== leaveOut) writeFileSync(path.join(dir, "tests", f), "");
      writeFileSync(path.join(dir, "verification-evidence", "unit-results.json"), JSON.stringify({ testResults: ran.map((f) => ({ name: path.join(dir, "tests", f) })) }));
      const r = spawnSync("python3", ["-I", "-"], { input: script, encoding: "utf8", cwd: dir, env: { ...process.env, RUNNER_TEMP: dir } });
      rmSync(dir, { recursive: true, force: true });
      return `${r.status} ${r.stderr.trim()}`;
    };
    const all = ["b.test.tsx", "a.test.ts", "deep/c.test.ts"];
    expect(run(all)).toBe("0 ");
    expect(run(all.slice(1))).toContain("did not run: ['tests/b.test.tsx']");
    expect(run([...all, "a.test.ts"])).toContain("more than once: ['tests/a.test.ts']");
    expect(run([...all, "gone.test.ts"])).toContain("unknown: ['tests/gone.test.ts']");
    expect(run([...all, elsewhere[0]])).toContain("unknown:"); // A flag-on file has its own job.
    expect(run(all, elsewhere[0])).toContain("not in the tree");
  });

  it("the zero-skip step turns the job red for a failed, skipped or empty report", () => {
    const step = stepsOf(unitJob).find((st) => String(st.run ?? "").includes("PY_UNIT"));
    const script = String(step?.run).match(/^python3 -I - <<'PY_UNIT'\n([\s\S]*)\nPY_UNIT\n?$/)?.[1] ?? "";
    expect(script).not.toBe("");
    const run = (counts: Record<string, number> | null) => {
      const dir = mkdtempSync(path.join(tmpdir(), "unit-"));
      mkdirSync(path.join(dir, "verification-evidence"));
      if (counts) writeFileSync(path.join(dir, "verification-evidence", "unit-results.json"), JSON.stringify(counts));
      const r = spawnSync("python3", ["-I", "-"], { input: script, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: dir } });
      rmSync(dir, { recursive: true, force: true });
      return r.status;
    };
    const ok = { numTotalTests: 5, numPassedTests: 5, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0 };
    expect(run(ok)).toBe(0);
    expect(run(null)).not.toBe(0);
    expect(run({ ...ok, numTotalTests: 0, numPassedTests: 0 })).not.toBe(0);
    expect(run({ ...ok, numPassedTests: 4, numFailedTests: 1 })).not.toBe(0);
    expect(run({ ...ok, numPassedTests: 4, numPendingTests: 1 })).not.toBe(0);
    expect(run({ ...ok, numPassedTests: 4, numTodoTests: 1 })).not.toBe(0);
  });

  it("leads-open-e2e builds with the studio form open and runs the spec that checks it (asked by YL-066)", () => {
    const open = jobs["leads-open-e2e"];
    expect(open.env).toMatchObject({ LEADS_ENABLED: "1", STUDIO_ENABLED: "true" });
    expect(stepsOf(open).map((st) => String(st.run ?? "")).join("\n")).toContain("e2e/form-no-js.spec.ts");
  });

  it("measurement-e2e builds with both switches on and runs the choice in a browser; every other job leaves them off (YL-079)", () => {
    // engines-e2e (YL-088) has both switches on too and a test of its own below.
    const on = jobs["measurement-e2e"];
    const others = Object.entries(jobs).filter(([id]) => id !== "measurement-e2e" && id !== "engines-e2e");
    expect(on.env).toMatchObject({ NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1" });
    expect(String((on.env as Record<string, string>).YULA_BUILD_SHA)).toContain("github.sha"); // without it the build measures nothing
    expect(stepsOf(on).map((st) => String(st.run ?? "")).join("\n")).toContain("playwright test --project=measurement-on ");
    // YL-104: the new look is a third switch of the same build, with its own browser project and report.
    expect(on.env).toMatchObject({ NEXT_PUBLIC_JOURNEY_PAGES: "1", NEXT_PUBLIC_JOURNEY_SCENE: "1" });
    expect(stepsOf(on).map((st) => String(st.run ?? "")).join("\n")).toContain("playwright test --project=journey-on ");
    expect(stepsOf(on).map((st) => String(st.run ?? "")).join("\n")).toContain('--label "journey e2e" --expect 1 playwright-report journey-results.json');
    for (const key of ["needs", "if", "continue-on-error"]) expect(Object.keys(on)).not.toContain(key); // the required gate waits for it
    expect(jobBlock("measurement-e2e")).not.toMatch(/continue-on-error/);
    expect(JSON.stringify(others)).not.toMatch(/NEXT_PUBLIC_(?:(?:ATTRIBUTION|FIELD_SPEED)_ENABLED|JOURNEY_)/);
  });

  it("engines-e2e runs the visitor's paths in WebKit, phone and computer apart, and in Firefox, each with its own report (YL-088)", () => {
    const job = jobs["engines-e2e"];
    expect(job.strategy).toEqual({ "fail-fast": false, matrix: { project: ["webkit-phone", "webkit-desktop", "firefox-desktop"], include: [{ engine: "webkit" }, { project: "firefox-desktop", engine: "firefox" }] } });
    // No project of the set is left out.
    const set = readFileSync(path.resolve(import.meta.dirname, "../.github/ci/engines.playwright.config.ts"), "utf8");
    expect([...set.matchAll(/\{ name: "([a-z-]+)"/g)].map((m) => m[1])).toEqual(["webkit-phone", "webkit-desktop", "firefox-desktop"]);
    expect(job.env).toMatchObject({ LEADS_ENABLED: "1", STUDIO_ENABLED: "true", NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1" });
    expect(JSON.stringify(job)).not.toMatch(/NEXT_PUBLIC_JOURNEY_|continue-on-error|secrets\./);
    const runs = stepsOf(job).map((st) => String(st.run ?? ""));
    expect(runs).toContain("bash .github/ci/install-chromium.sh ${{ matrix.engine }}");
    expect(runs.filter((r) => r.startsWith("pnpm exec playwright test"))).toEqual([
      "pnpm exec playwright test --config .github/ci/engines.playwright.config.ts --project=${{ matrix.project }} --workers=1 --retries=0 --reporter=list,json --trace=retain-on-failure",
    ]);
    expect(runs.join("\n")).toContain("--expect 1 playwright-report engines-${{ matrix.project }}-results.json");
  });

  // By name, so that no case is lost without a word: one that is taken away, renamed, filtered out or tied to a switch the
  // job does not set is red here. A new case is written down here too.
  it("engines-e2e runs every case that is meant to run, and skips none", { timeout: 60_000 }, () => {
    const everywhere = [
      ...["tr", "en", "ar", "hi"].map((lang) => `${lang}: every kind of page is whole, in its direction, without a fault`),
      "letters twice as large: no page slides sideways",
      "a section of a product page opens on a phone, and its text appears",
      "menu, language and theme",
      ...["/projects", "/contact", "/delete-account/lifeos", "/studio"].map((page) => `loaded again, ${page} waits again before the scripts are there`),
      "a link to a section, and Back",
      "a change of language keeps the section of the page",
      "an address with a section name opens at the section at once",
      "a change of language settles, and Back and Forward too",
      "contact form: an empty field, an answer that fails, then stored",
      "deletion form with the keyboard",
      "confirmation page: the link leaves the address, one press confirms",
      "the choice about the count is asked, kept and can be changed",
      ...["mouse", "a slow mouse", "Enter"].map((way) => `pressed while the page wakes up, a link leads on (${way})`),
    ];
    const phoneOnly = ["pressed while the page wakes up, a link leads on (finger)"];
    const wideWindow = [
      ...["mouse", "keyboard", "touch"].map((way) => `${way}: no choice is taken before, one choice works afterwards`),
      "it looks the same before and after, nothing moves, and it is spoken as not usable yet",
      "the focus stays where it was, and the list is the next stop once it is usable",
      "loaded again, the list waits for the scripts again",
    ];
    const root = path.resolve(import.meta.dirname, "..");
    // The switches of the job and nothing of this computer's: a case behind a switch counts only when the job sets it.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", ...(jobs["engines-e2e"].env as Record<string, string>) } as NodeJS.ProcessEnv;
    const listed = spawnSync("pnpm", ["exec", "playwright", "test", "--config", ".github/ci/engines.playwright.config.ts", "--list", "--reporter=json"], { cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect(listed.status, listed.stderr).toBe(0);
    const runs: Record<string, string[]> = {};
    type Suite = { specs?: { title: string; tests: { projectName: string; expectedStatus: string }[] }[]; suites?: Suite[] };
    const visit = (suite: Suite): void => {
      for (const { title, tests } of suite.specs ?? []) for (const { projectName, expectedStatus } of tests) (runs[projectName] ??= []).push(expectedStatus === "passed" ? title : `${expectedStatus}: ${title}`);
      suite.suites?.forEach(visit);
    };
    visit(JSON.parse(listed.stdout) as Suite);
    const sorted = (titles: string[]) => [...titles].sort();
    expect(sorted(runs["webkit-phone"])).toEqual(sorted([...everywhere, ...phoneOnly]));
    expect(sorted(runs["webkit-desktop"])).toEqual(sorted([...everywhere, ...wideWindow]));
    expect(sorted(runs["firefox-desktop"])).toEqual(sorted([...everywhere, ...wideWindow]));
    // A case that skips itself while it runs is not seen in the list.
    for (const file of [".github/ci/engines.e2e.ts", "e2e/helpers/language-early-suite.ts"]) expect(readFileSync(path.join(root, file), "utf8"), file).not.toMatch(/\.(?:skip|fixme|fail|only)\(/);
  });

  it("mobile-e2e runs as two shards, each with its own report that is checked", () => {
    const mobile = jobs["mobile-e2e"];
    expect(mobile.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2] } });
    const runs = stepsOf(mobile).map((st) => String(st.run ?? ""));
    expect(runs.filter((r) => r.startsWith("pnpm exec playwright test"))).toEqual([
      "pnpm exec playwright test --project=mobile --grep-invert '@hardware-webgl' --workers=1 --retries=0 --reporter=list,json --trace=retain-on-failure --shard=${{ matrix.shard }}/2",
    ]);
    const weighted = stepsOf(mobile).find((st) => String(st.run ?? "").startsWith("pnpm exec playwright test"));
    expect(weighted?.env).toEqual({ PWTEST_SHARD_WEIGHTS: "26:242", PLAYWRIGHT_JSON_OUTPUT_FILE: "playwright-report/mobile-results-shard-${{ matrix.shard }}.json" });
    expect(runs.join("\n")).toContain('--label "mobile e2e shard ${{ matrix.shard }}/2" --expect 1 playwright-report mobile-results-shard-${{ matrix.shard }}.json');
  });
});

describe("a slow package server costs a bounded time (YL-081f)", () => {
  const INSTALL = "bash .github/ci/install-chromium.sh";
  const NORMAL = "pnpm exec playwright install --with-deps chromium";
  const script = path.resolve(import.meta.dirname, "../.github/ci/install-chromium.sh");
  const MIRRORS = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n";

  it("the six Chromium jobs call the script and none calls playwright install itself", () => {
    const browserJobs = Object.entries(jobs).filter(([, job]) => stepsOf(job).some((st) => st.run === INSTALL));
    expect(browserJobs.map(([id]) => id).sort()).toEqual(["candidate-e2e", "leads-open-e2e", "measurement-e2e", "mobile-e2e", "production-e2e", "w8-regression"]);
    expect(Object.values(jobs).flatMap(stepsOf).filter((st) => String(st.run ?? "").includes("playwright install"))).toEqual([]);
  });

  // Fake commands on the PATH; every call is logged.
  const fakes: Record<string, string> = {
    pnpm: `echo "pnpm $*" >> "$LOG"
case "$*" in
  *install-deps*) printf 'Missing system dependencies (2):\\n  fonts-a\\n  libb2.0\\n'; exit 1 ;;
  *--with-deps*) exit "\${FINAL_EXIT:-0}" ;;
esac`,
    sudo: `echo "sudo $*" >> "$LOG"
"$@"`,
    timeout: `[ -z "\${SLOW:-}" ] || exit 124
shift 3
"$@"`,
    "apt-get": `exit "\${APT_EXIT:-0}"`,
    pgrep: `exit 1`,
  };
  const run = (env: Record<string, string> = {}, mirrorList: string | null = MIRRORS, engine: string[] = []) => {
    const dir = mkdtempSync(path.join(tmpdir(), "chromium-"));
    mkdirSync(path.join(dir, "bin"));
    for (const [name, body] of Object.entries(fakes)) writeFileSync(path.join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    const mirrors = path.join(dir, "apt-mirrors.txt");
    if (mirrorList !== null) writeFileSync(mirrors, mirrorList);
    writeFileSync(path.join(dir, "log"), "");
    const r = spawnSync("bash", [script, ...engine], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, APT_MIRRORS: mirrors, LOG: path.join(dir, "log"), ...env },
    });
    const result = { status: r.status, out: r.stdout, calls: readFileSync(path.join(dir, "log"), "utf8"), mirrors: existsSync(mirrors) ? readFileSync(mirrors, "utf8") : null };
    rmSync(dir, { recursive: true, force: true });
    return result;
  };

  it("normal: the named packages are only downloaded, then the unchanged command; the mirror list stays", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/install-chromium: normal server, \d+ s/);
    expect(r.calls).toContain("apt-get install -y --no-install-recommends --download-only fonts-a libb2.0\n");
    expect(r.calls).toContain("pnpm exec playwright install chromium\n");
    expect(r.calls.trim().split("\n").at(-1)).toBe(NORMAL);
    expect(r.mirrors).toBe(MIRRORS);
  }, 30000);

  it("another engine by its name gets the same steps, an unknown name installs nothing (YL-088)", () => {
    const r = run({}, MIRRORS, ["webkit"]);
    expect(r.status).toBe(0);
    expect(r.calls).toContain("install-deps --dry-run webkit\n");
    expect(r.calls.trim().split("\n").at(-1)).toBe(NORMAL.replace("chromium", "webkit"));
    expect(r.calls).not.toContain("chromium");
    expect(run({}, MIRRORS, ["webkit; true"])).toMatchObject({ status: 2, calls: "" });
  }, 30000);

  it("a slow or failing first server: the azure line goes, then the unchanged command", () => {
    for (const env of [{ SLOW: "1" }, { APT_EXIT: "100" }] as Record<string, string>[]) {
      const r = run(env);
      expect(r.status).toBe(0);
      expect(r.out).toMatch(/install-chromium: other server, \d+ s/);
      expect(r.mirrors).toBe("https://archive.ubuntu.com/ubuntu/\tpriority:2\n");
      expect(r.calls).toContain(NORMAL);
    }
  }, 30000);

  it("no mirror file, or no other mirror in it: nothing is changed", () => {
    const only = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n";
    for (const list of [null, only]) {
      const r = run({ SLOW: "1" }, list);
      expect(r.status).toBe(0);
      expect(r.out).toContain("normal server");
      expect(r.mirrors).toBe(list);
      expect(r.calls).not.toContain("tee");
      expect(r.calls).toContain(NORMAL);
    }
  }, 30000);

  it("the unchanged command decides: red gives red", () => {
    expect(run({ FINAL_EXIT: "1" }).status).toBe(1);
    expect(run({ FINAL_EXIT: "1", SLOW: "1" }).status).toBe(1);
  }, 30000);
});

describe("start-postgres.sh (YL-081): two sources, one digest", () => {
  const script = path.resolve(import.meta.dirname, "../.github/ci/start-postgres.sh");
  const ECR = "public.ecr.aws/docker/library/postgres";
  const GCR = "mirror.gcr.io/library/postgres";
  /** `answers`: the sources that give the image; `ready`: whether the server answers. */
  const run = (answers: string[], ready = true) => {
    const dir = mkdtempSync(path.join(tmpdir(), "pg-"));
    const log = path.join(dir, "log");
    writeFileSync(path.join(dir, "timeout"), '#!/bin/bash\nshift 3\nexec "$@"\n', { mode: 0o755 });
    writeFileSync(
      path.join(dir, "docker"),
      `#!/bin/bash\necho "$*" >> "${log}"\ncase "$1" in\n  pull) for a in ${answers.join(" ")}; do [[ "$3" == "$a@"* ]] && exit 0; done; exit 1;;\n  exec) exit ${ready ? 0 : 1};;\nesac\n`,
      { mode: 0o755 },
    );
    const r = spawnSync("bash", [script], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, PULL_PAUSE: "0", READY_PAUSE: "0" } });
    const calls = readFileSync(log, "utf8").trim().split("\n");
    rmSync(dir, { recursive: true, force: true });
    return { status: r.status, out: r.stdout + r.stderr, pulls: calls.filter((c) => c.startsWith("pull")), started: calls.filter((c) => c.startsWith("run")) };
  };

  it("takes the first source when it answers", () => {
    const r = run([ECR, GCR]);
    expect(r.status).toBe(0);
    expect(r.pulls).toHaveLength(1);
    expect(r.started[0]).toContain(`${ECR}@sha256:`);
  });

  it("takes the other source when the first refuses, with the same digest", () => {
    const r = run([GCR]);
    expect(r.status).toBe(0);
    expect(r.pulls).toHaveLength(2);
    expect(new Set(r.pulls.map((c) => c.split("@")[1])).size).toBe(1);
    expect(r.pulls[0]).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(r.started[0]).toContain(`${GCR}@sha256:`);
  });

  it("is red when neither answers in three rounds, and starts nothing", () => {
    const r = run([]);
    expect(r.status).not.toBe(0);
    expect(r.pulls).toHaveLength(6);
    expect(r.started).toEqual([]);
  });

  it("is red when the server does not get ready", () => {
    const r = run([ECR], false);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("the server is not ready");
  });
});

// YL-099: the old release branch left the condition. Pull requests to main are judged as before.
describe("the title gate", () => {
  const gate = jobs["deploy-gate"];
  const asked = (event: string, base: string) => {
    const [, wantedEvent, wantedBase] = /^\$\{\{ github\.event_name == '([^']+)' && github\.base_ref == '([^']+)' \}\}$/.exec(String(gate.if)) ?? [];
    return event === wantedEvent && base === wantedBase;
  };

  it("is asked for every pull request to main and for nothing else", () => {
    expect(asked("pull_request", "main")).toBe(true);
    for (const [event, base] of [["push", "main"], ["push", ""], ["pull_request", "release/x"], ["pull_request", "claude/x"]]) expect(asked(event, base), `${event} ${base}`).toBe(false);
    expect(gate["continue-on-error"]).toBeUndefined();
    for (const step of gate.steps!) expect("if" in step || "continue-on-error" in step, String(step.name ?? step.uses)).toBe(false);
    expect(gate.env).toEqual({ PR_TITLE: "${{ github.event.pull_request.title }}" });
  });

  it.each([
    ["[skip netlify] YL-1: x", 0], ["x [Skip Netlify]", 0], ["release: x", 0], ["Release: x", 0],
    ["YL-1: x", 1], ["docs: how to release: later", 1], ["skip netlify x", 1], ["", 1],
  ])("title %j ends with %i, by the command of the job", (title, status) => {
    const run = String(gate.steps!.at(-1)!.run);
    expect(run).toBe("python3 -I .github/ci/deploy-title-gate.py");
    const [command, ...args] = run.split(" ");
    const r = spawnSync(command, args.map((a) => (a === "-I" ? "-IB" : a)), { cwd: path.resolve(import.meta.dirname, ".."), env: { PATH: process.env.PATH, PR_TITLE: title } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
    expect([r.status, r.stdout.slice(0, 4)]).toEqual([status, status ? "FAIL" : "PASS"]);
  });
});
