import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
  "w8 = os.environ['W8_RESULT']",
  "print('production-mode result=' + production)",
  "print('w8-regression result=' + w8)",
  "if w8 != 'success':",
  "    raise SystemExit('W8_REGRESSION_MODE_NOT_GREEN: job w8-regression result=' + w8)",
  "if production != 'success':",
  "    raise SystemExit('PRODUCTION_MODE_NOT_GREEN: job production-mode result=' + production)",
  "print('Both jobs are success.')",
  "",
].join("\n");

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

  it("if always(), needs iki işi tutar, continue-on-error yok, atlanamaz", () => {
    expect(jobKey(gate, "if")).toBe("${{ always() }}");
    expect(jobKey(gate, "needs")).toBe("[production-mode, w8-regression]");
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
    expect(gateJob.needs).toEqual(["production-mode", "w8-regression"]);
    expect(gateJob.if).toBe("${{ always() }}");
  });

  it("iş işi: needs yok, iş düzeyinde if yok, ad zorunlu adla çakışmaz", () => {
    expect(jobKey(work, "needs")).toBeUndefined();
    expect(jobKey(work, "if")).toBeUndefined();
    expect(jobKey(work, "name")).not.toBe(REQUIRED_NAME);
    expect(jobKey(work, "timeout-minutes")).toBe("45");
    expect(work).not.toMatch(/needs\./);
    // Ayrıştırılmış YAML: aynı anahtarın başka yazımı da yakalanır.
    expect(Object.keys(workJob)).not.toContain("needs");
    expect(Object.keys(workJob)).not.toContain("if");
    expect(Object.keys(workJob)).not.toContain("continue-on-error");
    expect(workJob.name).not.toBe(REQUIRED_NAME);
  });

  it("iş işinin unit adımı vitest'i --coverage ile koşar ve vitest.config.mts sayısal lines/branches eşiği bildirir", () => {
    const unitSteps = stepsOf(workJob).filter((s) => s.id === "unit");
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
    // Ayrıştırılmış YAML: `"ne\x65ds"` gibi başka yazımlar da yakalanır.
    expect(Object.keys(jobs["w8-regression"])).not.toContain("needs");
  });

  it("iki iş işinde iş düzeyinde continue-on-error yok (kırmızı iş success görünmez)", () => {
    expect(jobKey(work, "continue-on-error")).toBeUndefined();
    expect(jobKey(jobBlock("w8-regression"), "continue-on-error")).toBeUndefined();
    expect(Object.keys(jobs["w8-regression"])).not.toContain("continue-on-error");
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
    expect(gate).toMatch(/^ {8}W8_RESULT: \$\{\{ needs\.w8-regression\.result \}\}$/m);
    const envBlock = gate.match(/^ {6}env:\n((?: {8}.*\n)+)/m)?.[1] ?? "";
    expect(envBlock.match(/^ {8}PRODUCTION_RESULT:/gm)).toHaveLength(1);
    expect(envBlock.match(/^ {8}W8_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}PRODUCTION_RESULT:/gm)).toHaveLength(1);
    expect(gate.match(/^ {8}W8_RESULT:/gm)).toHaveLength(1);
    // env bloğunda (yorum satırları hariç) tam iki anahtar vardır.
    expect(envBlock.trimEnd().split("\n").filter((l) => !/^\s*#/.test(l))).toHaveLength(2);
    // Ayrıştırılmış YAML: env tam bu iki anahtardır (başka anahtar ya da değer yok); iş düzeyinde env de yok.
    expect(stepsOf(gateJob)[0].env).toEqual({
      PRODUCTION_RESULT: "${{ needs.production-mode.result }}",
      W8_RESULT: "${{ needs.w8-regression.result }}",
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
  const cases = results.flatMap((production) => results.map((w8) => ({ production, w8 })));

  it("kapı betiği beklenen satırlarla birebir aynı", () => {
    expect(script).toBe(EXPECTED_SCRIPT);
    expect(`${parsedScript}\n`).toBe(EXPECTED_SCRIPT);
  });

  it.each(cases)("production=$production w8=$w8", ({ production, w8 }) => {
    // Every state runs exactly the pinned script text (a changed script turns all 16 states red).
    expect(script).toBe(EXPECTED_SCRIPT);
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
