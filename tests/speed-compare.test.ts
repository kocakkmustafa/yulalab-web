import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compare, limitMet, loadReports, machineDifferences, machineOf, modelledBeside, NUMBERS, PAGES, readReport, summary, toMarkdown } from "../scripts/speed-compare.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TOOL = path.join(ROOT, "scripts/speed-compare.mjs");
const machine = { processor: "CPU A", cores: 4, memoryMiB: 15990, system: "linux x64", image: "ubuntu24", imageVersion: "1" };

type ReportOptions = { page?: string; shown?: string; device?: string; performance?: number; lcp?: number };
const report = ({ page = "/en", shown = page, device = "mobile", performance = 0.9, lcp = 2000 }: ReportOptions = {}) => ({
  requestedUrl: `http://localhost:4191${page}`,
  finalDisplayedUrl: `http://localhost:4191${shown}`,
  configSettings: { formFactor: device },
  categories: { performance: { score: performance }, accessibility: { score: 1 } },
  audits: {
    "largest-contentful-paint": { numericValue: lcp },
    "cumulative-layout-shift": { numericValue: 0.02 },
    "total-blocking-time": { numericValue: 50 },
    "network-requests": { details: { items: [
      { url: `http://localhost:4191${page}`, resourceType: "Document", statusCode: page === shown ? 200 : 307, transferSize: page === shown ? 30_720 : 512 },
      ...(page === shown ? [] : [{ url: `http://localhost:4191${shown}`, resourceType: "Document", statusCode: 200, transferSize: 30_720 }]),
      { url: "http://localhost:4191/a.woff2", resourceType: "Font", statusCode: 200, transferSize: 20_480 },
      { url: "http://localhost:4191/b.woff2", resourceType: "Font", statusCode: 200, transferSize: 10_240 },
      { url: "http://localhost:4191/c.js", resourceType: "Script", statusCode: 200, transferSize: 2048 },
    ] } },
  },
});
const runs = (state: string, values: number[], kind = "modelled") => values.map((lcp) => ({ state, kind, ...readReport(report({ lcp })) }));
const EN = { modelled: [{ preset: "mobile", asked: "/en" }], applied: [{ preset: "mobile", asked: "/en" }] };
const lcpOf = (result: ReturnType<typeof compare>) => result.rows[0].numbers.find((n) => n.key === "lcp")!;

describe("speed comparison", () => {
  it("reads the page, the device and the bytes from a report; a redirect is not counted as the page", () => {
    expect(readReport(report())).toEqual({ asked: "/en", shown: "/en", preset: "mobile", performance: 90, accessibility: 100, tbt: 50, lcp: 2000, cls: 0.02, htmlKb: 30, fontKb: 30, scriptKb: 2 });
    expect(readReport(report({ page: "/tr", shown: "/", device: "desktop" }))).toMatchObject({ asked: "/tr", shown: "/", preset: "desktop", htmlKb: 30 });
  });

  it("gives the median with the smallest and the largest value, and nothing for no numbers", () => {
    expect(summary([3, 1, 2])).toEqual({ median: 2, low: 1, high: 3, count: 3 });
    expect(summary([null, Number.NaN, 4])).toEqual({ median: 4, low: 4, high: 4, count: 1 });
    expect(summary([null])).toBeNull();
  });

  it("uses the limits of the roadmap, inclusive, on both sides", () => {
    const limit = (key: string, value: number) => limitMet(NUMBERS.find((n) => n.key === key)!, "mobile", value);
    expect([limit("performance", 80), limit("performance", 79)]).toEqual([true, false]);
    expect([limit("accessibility", 95), limit("accessibility", 94)]).toEqual([true, false]);
    expect([limit("lcp", 2500), limit("lcp", 2501)]).toEqual([true, false]);
    expect([limit("cls", 0.1), limit("cls", 0.101)]).toEqual([true, false]);
    expect([limit("htmlKb", 40), limit("htmlKb", 40.1)]).toEqual([true, false]);
    expect([limit("tbt", 9999), limit("fontKb", 9999)]).toEqual([null, null]);
  });

  it("judges the median of the new state and says whether the ranges touch, without a threshold of its own", () => {
    const apart = compare([...runs("old", [3000, 3100, 3200]), ...runs("new", [2400, 2500, 2900])], { old: machine, new: machine }, { modelled: 3 }, EN);
    expect(apart).toMatchObject({ comparable: true, missing: [] });
    expect(lcpOf(apart)).toMatchObject({ rangesTouch: false, met: true, limit: "<= 2500", old: { median: 3100 }, new: { median: 2500 } });
    const touching = compare([...runs("old", [2900, 3100, 3200]), ...runs("new", [2600, 2700, 2900])], { old: machine, new: machine }, { modelled: 3 }, EN);
    expect(lcpOf(touching)).toMatchObject({ rangesTouch: true, met: false });
    expect(toMarkdown(touching)).toContain("| modelled | mobile | /en | LCP ms | 3100 (2900 to 3200) | 2700 (2600 to 2900) | yes | <= 2500 | NOT MET |");
  });

  it("is not comparable when the machines differ, are not recorded or have no known processor", () => {
    expect(machineDifferences(machine, { ...machine })).toEqual([]);
    for (const [key, value] of Object.entries({ processor: "CPU B", cores: 2, memoryMiB: 7000, system: "darwin arm64", image: "x", imageVersion: "2" })) {
      expect(machineDifferences(machine, { ...machine, [key]: value }), key).toHaveLength(1);
    }
    expect(machineDifferences(machine, null)).toEqual(["machine record missing"]);
    expect(machineDifferences({ ...machine, processor: null }, { ...machine, processor: null })).toEqual(["processor unknown"]);
    const result = compare([...runs("old", [3000]), ...runs("new", [2000])], { old: machine, new: { ...machine, cores: 2 } }, { modelled: 1 }, EN);
    expect(result.comparable).toBe(false);
    const text = toMarkdown(result);
    expect(text).toContain("**NOT COMPARABLE**: cores: 4 / 2");
    expect(text).toContain("| LCP ms | 3000 (3000 to 3000) | 2000 (2000 to 2000) | - | <= 2500 | met |");
  });

  it("names every missing run: too few, only in one state, never measured in either, a run without a score", () => {
    const result = compare(runs("new", [1, 2]), { old: machine, new: machine }, { modelled: 3, applied: 3 }, EN);
    expect(result.missing).toEqual(["modelled mobile /en old: 0 of 3 runs", "modelled mobile /en new: 2 of 3 runs", "applied mobile /en old: 0 of 3 runs", "applied mobile /en new: 0 of 3 runs"]);
    const noScore = { state: "new", kind: "modelled", ...readReport(report()), performance: null };
    expect(compare([...runs("old", [1]), noScore], { old: machine, new: machine }, { modelled: 1 }, EN).missing).toEqual(["modelled mobile /en new: 0 of 1 runs"]);
  });

  it("expects exactly the pages the two tools measure, and refuses any other", () => {
    const own = readFileSync(path.join(ROOT, "scripts/lighthouse.mjs"), "utf8");
    const list = (name: string) => new RegExp(`arg\\("${name}", "([^"]+)"\\)`).exec(own)![1].split(",");
    // "/" on the phone comes from this script; everything else is the list of lighthouse.mjs.
    expect(PAGES.modelled).toEqual([{ preset: "mobile", asked: "/" }, ...["mobile", "desktop"].flatMap((preset) => list("routes").map((asked) => ({ preset, asked })))]);
    expect(modelledBeside("/tmp/speed/new/applied-2")).toBe("/tmp/speed/new/modelled-2");
    expect(modelledBeside("/tmp/speed/new/other")).toBeNull();
    expect(list("presets")).toEqual(["mobile", "desktop"]);
    expect(PAGES.applied.map((p: { asked: string }) => p.asked)).toEqual(["/", "/tr", "/en", "/en/lab"]);
    expect(() => compare(runs("new", [1]).map((r) => ({ ...r, asked: "/de" })), { old: machine, new: machine }, { modelled: 1 })).toThrow("page not on the list");
  });

  it("says on the table of the opening that the scene was not measured", () => {
    const result = compare([], { old: machine, new: machine }, { modelled: 1 }, EN);
    expect(toMarkdown(result, "on")).toContain("nothing about the speed of the 3D scene");
    expect(toMarkdown(result, "off")).not.toContain("3D scene");
  });

  it("records the machine with the name of the image", () => {
    expect(machineOf({ cpus: [{ model: " CPU A " }, {}] as never, total: 8 * 1024 ** 3, env: { ImageOS: "ubuntu24", ImageVersion: "20261201.1" } as never, system: "linux x64" }))
      .toEqual({ processor: "CPU A", cores: 2, memoryMiB: 8192, system: "linux x64", image: "ubuntu24", imageVersion: "20261201.1" });
  });

  describe("on files", () => {
    let dir = "";
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    const write = (file: string, value: unknown) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), JSON.stringify(value));
    };
    const run = () => spawnSync(process.execPath, [TOOL, "compare", "--root", dir, "--runs", "2", "--applied-runs", "1"], { encoding: "utf8" });

    it("reads the folders of the workflow, leaves failed runs and the warm-up out, ends 0 when complete and 1 when a run is missing", () => {
      dir = mkdtempSync(path.join(tmpdir(), "speed-compare-"));
      for (const state of ["old", "new"]) {
        write(`${state}/machine.json`, machine);
        for (const { preset, asked } of PAGES.modelled) {
          for (const set of ["modelled-1", "modelled-2"]) write(`${state}/${set}/raw/${asked.replaceAll("/", "")}-${preset}-1.json`, report({ page: asked, device: preset }));
        }
        for (const { asked } of PAGES.applied) write(`${state}/applied-1/raw/${asked.replaceAll("/", "") || "root"}-mobile-1.json`, report({ page: asked }));
        write(`${state}/modelled-2/raw/en-mobile-2-failed.json`, { runtimeError: { code: "NO_NAVSTART" } });
        write(`${state}/modelled-1/raw/en-mobile-warmup.json`, report({ page: "/en" }));
        write(`${state}/modelled-2/results.json`, {});
      }
      expect(loadReports(dir)).toHaveLength(36);
      expect(run().status).toBe(0);
      expect(readFileSync(path.join(dir, "comparison.md"), "utf8")).toContain("| applied | mobile | / | LCP ms |");
      for (const state of ["old", "new"]) rmSync(path.join(dir, state, "applied-1/raw/enlab-mobile-1.json"));
      const short = run();
      expect(short.status).toBe(1);
      expect(short.stdout).toContain("**INCOMPLETE**: applied mobile /en/lab old: 0 of 1 runs; applied mobile /en/lab new: 0 of 1 runs");
      expect(JSON.parse(readFileSync(path.join(dir, "comparison.json"), "utf8")).missing).toHaveLength(2);
    });
  });
});

describe("speed-compare.yml", () => {
  const text = readFileSync(path.join(ROOT, ".github/workflows/speed-compare.yml"), "utf8");
  const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (t: string) => never };
  type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
  const flow: { on: object; permissions: object; jobs: { measure: { strategy: { matrix: object }; steps: Step[]; permissions?: object } } } = parse(text);
  const steps = flow.jobs.measure.steps;

  it("starts by hand only, may only read, and uses no secret", () => {
    expect(Object.keys(flow.on)).toEqual(["workflow_dispatch"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    expect(Object.keys(flow.jobs)).toEqual(["measure"]);
    expect(flow.jobs.measure.permissions).toBeUndefined();
    expect(text).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN/);
  });

  it("uses the same pinned actions as ci.yml and keeps no credentials", () => {
    const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const used = steps.flatMap((s) => s.uses ?? []);
    expect(used.length).toBeGreaterThan(4);
    for (const action of used) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
      expect(ci, action).toContain(`uses: ${action}`);
    }
    for (const s of steps.filter((x) => x.uses?.startsWith("actions/checkout"))) expect(s.with).toMatchObject({ "persist-credentials": false });
  });

  it("puts no input into a shell line and checks both commits before anything is fetched", () => {
    for (const s of steps) expect(s.run ?? "").not.toContain("${{");
    expect(steps[0].run).toContain('"$NEW_COMMIT" =~ ^[0-9a-f]{40}$ && "$OLD_COMMIT" =~ ^[0-9a-f]{40}$');
  });

  it("measures both modes, three times per state in turns, with the unchanged script of the new state for both", () => {
    expect(flow.jobs.measure.strategy.matrix).toEqual({ opening: ["on", "off"] });
    const measure = steps.find((s) => s.run?.includes("lighthouse.mjs\" --out"))!.run!;
    expect(measure).toMatch(/for run in 1 2 3; do\s+for state in old new; do/);
    expect(measure).toContain('tools="$GITHUB_WORKSPACE/new/scripts"');
    expect(measure).toContain('(cd "$state" && node "$tools/lighthouse.mjs" --out "$out/$state/modelled-$run")');
    expect(measure).toContain('(cd "$state" && node "$tools/speed-compare.mjs" applied --out "$out/$state/applied-$run")');
  });
});
