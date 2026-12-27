import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asExpected, builtWith, compare, decides, failures, limitMet, loadReports, machineDifferences, machineOf, medianRange, modelledBeside, NUMBERS, PAGES, pagesOf, readReport, summary, toMarkdown, verdict } from "../scripts/speed-compare.mjs";
import http from "node:http";
import http2 from "node:http2";
import { http2Front, passedOn } from "../scripts/speed-http2.mjs";
import { interactionCounter, interactionsIn, partsOf, readVisit, rowOf, SCENARIOS, SETS, slowestInteraction } from "../scripts/speed-taps.mjs";
import { getProjectSlugs } from "@/data/projects";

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
    const apart = compare([...runs("old", [3000, 3100, 3200], "applied"), ...runs("new", [2400, 2500, 2900], "applied")], { old: machine, new: machine }, { applied: 3 }, EN);
    expect(apart).toMatchObject({ comparable: true, missing: [] });
    expect(lcpOf(apart)).toMatchObject({ rangesTouch: false, met: true, limit: "<= 2500", old: { median: 3100 }, new: { median: 2500 } });
    const touching = compare([...runs("old", [2900, 3100, 3200], "applied"), ...runs("new", [2600, 2700, 2900], "applied")], { old: machine, new: machine }, { applied: 3 }, EN);
    expect(lcpOf(touching)).toMatchObject({ rangesTouch: true, met: false });
    expect(toMarkdown(touching)).toContain("| applied | mobile | /en | LCP ms | 3100 (2900 to 3200) | 2700 (2600 to 2900) | yes | <= 2500 | NOT MET | 0 of 3 | too few runs |");
  });

  it("is not comparable when the machines differ, are not recorded or have no known processor", () => {
    expect(machineDifferences(machine, { ...machine })).toEqual([]);
    for (const [key, value] of Object.entries({ processor: "CPU B", cores: 2, memoryMiB: 7000, system: "darwin arm64", image: "x", imageVersion: "2" })) {
      expect(machineDifferences(machine, { ...machine, [key]: value }), key).toHaveLength(1);
    }
    expect(machineDifferences(machine, null)).toEqual(["machine record missing"]);
    expect(machineDifferences({ ...machine, processor: null }, { ...machine, processor: null })).toEqual(["processor unknown"]);
    const result = compare([...runs("old", [3000], "applied"), ...runs("new", [2000], "applied")], { old: machine, new: { ...machine, cores: 2 } }, { applied: 1 }, EN);
    expect(result.comparable).toBe(false);
    const text = toMarkdown(result);
    expect(text).toContain("**NOT COMPARABLE**: cores: 4 / 2");
    expect(text).toContain("| LCP ms | 3000 (3000 to 3000) | 2000 (2000 to 2000) | - | <= 2500 | met | 1 of 1 | too few runs |");
  });

  it("knows between which values the median lies with 95 % certainty, and says nothing with too few values", () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    // The printed table of the sign test: 6 values 1st to 6th, 9 values 2nd to 8th, 11 values 2nd to 10th, 33 values 11th to 23rd.
    expect(medianRange(upTo(5))).toBeNull();
    expect(medianRange(upTo(6))).toEqual({ from: 1, to: 6 });
    expect(medianRange([9, 1, 8, 2, 7, 3, 6, 4, 5])).toEqual({ from: 2, to: 8 });
    expect(medianRange(upTo(11))).toEqual({ from: 2, to: 10 });
    expect(medianRange(upTo(33))).toEqual({ from: 11, to: 23 });
    expect(medianRange([...upTo(8), null, Number.NaN])).toEqual({ from: 1, to: 8 });
  });

  it("calls a result sure only when that whole range lies on one side of the limit", () => {
    const lcp = NUMBERS.find((n) => n.key === "lcp")!;
    const values = (fast: number, slow: number) => [...Array<number>(fast).fill(2300), ...Array<number>(slow).fill(2800)];
    expect(verdict(lcp, "mobile", values(33, 0))).toBe("sure");
    expect(verdict(lcp, "mobile", values(23, 10))).toBe("sure");
    expect(verdict(lcp, "mobile", values(22, 11))).toBe("not sure");
    expect(verdict(lcp, "mobile", values(17, 16))).toBe("not sure");
    expect(verdict(lcp, "mobile", values(10, 23))).toBe("sure");
    expect(verdict(lcp, "mobile", values(3, 0))).toBe("too few runs");
    const score = NUMBERS.find((n) => n.key === "performance")!;
    expect(verdict(score, "mobile", Array(9).fill(80))).toBe("sure");
    expect(verdict(score, "mobile", [79, 79, 90, 90, 90, 90, 90, 90, 90])).toBe("not sure");
    expect(verdict(NUMBERS.find((n) => n.key === "tbt")!, "mobile", Array(9).fill(1))).toBe("-");
    const result = compare([...runs("old", Array(9).fill(3000), "applied"), ...runs("new", values(6, 3), "applied")], { old: machine, new: machine }, { applied: 9 }, EN);
    expect(toMarkdown(result)).toContain("| LCP ms | 3000 (3000 to 3000) | 2300 (2300 to 2800) | no | <= 2500 | met | 6 of 9 | not sure |");
  });

  it("takes the taps as rows of their own: only the delay, limit 200 ms, and a visit that failed is missing", () => {
    const taps = (state: string, values: Array<number | null>) => values.map((inp) => ({ state, kind: "taps", preset: "mobile", asked: "/contact", shown: "/contact", inp }));
    const wanted = { taps: [{ preset: "mobile", asked: "/contact" }] };
    const result = compare([...taps("old", [240, 248, 256]), ...taps("new", [96, null, 200])], { old: machine, new: machine }, { taps: 3 }, wanted);
    expect(result.missing).toEqual(["taps mobile /contact new: 2 of 3 runs"]);
    expect(result.rows[0].numbers.map((n) => n.key)).toEqual(["inp"]);
    expect(result.rows[0].numbers[0]).toMatchObject({ limit: "<= 200", met: true, old: { median: 248 }, new: { median: 148 } });
    expect(compare([], { old: machine, new: machine }, { modelled: 1 }, EN).rows[0].numbers.map((n) => n.key)).not.toContain("inp");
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
    expect(PAGES.modelled).toEqual(["mobile", "desktop"].flatMap((preset) => list("routes").map((asked) => ({ preset, asked }))));
    expect(modelledBeside("/tmp/speed/new/applied-2")).toBe("/tmp/speed/new/modelled-2");
    expect(modelledBeside("/tmp/speed/new/other")).toBeNull();
    expect(list("presets")).toEqual(["mobile", "desktop"]);
    expect(PAGES.applied.map((p: { asked: string }) => p.asked)).toEqual(["/", "/tr", "/lab"]);
    expect(PAGES.http2).toEqual(PAGES.applied);
    expect(PAGES.taps).toEqual(["/", "/lab", "/contact", "/projects", "/ first link during loading", "/ menu during loading"].map((asked) => ({ preset: "mobile", asked })));
    expect(() => compare(runs("new", [1]).map((r) => ({ ...r, asked: "/de" })), { old: machine, new: machine }, { modelled: 1 })).toThrow("page not on the list");
  });

  it("says on the table of the opening that the scene was not measured", () => {
    const result = compare([], { old: machine, new: machine }, { modelled: 1 }, EN);
    expect(toMarkdown(result, "on")).toContain("nothing about the speed of the 3D scene");
    expect(toMarkdown(result, "off")).not.toContain("3D scene");
  });

  describe("the first view on the phone", () => {
    const wanted = Object.fromEntries(["modelled", "applied", "http2"].map((kind) => [kind, [{ preset: "mobile", asked: "/en" }]]));
    const same = { old: machine, new: machine };
    const judged = (values: { modelled?: number[]; applied?: number[]; http2?: number[] }) => {
      const reports = Object.entries(values).flatMap(([kind, list]) => [...runs("old", list.map(() => 4000), kind), ...runs("new", list, kind)]);
      return compare(reports, same, { modelled: values.modelled?.length ?? 11, applied: values.applied?.length ?? 11, http2: values.http2?.length ?? 11 }, wanted);
    };
    const eleven = (ms: number) => Array<number>(11).fill(ms);
    const state = (result: ReturnType<typeof compare>) => result.firstViews.map((v: { asked: string; state: string }) => `${v.asked} ${v.state}`);

    it("is judged by the slowed line and by HTTP/2; the figure over HTTP/1.1 stays with its limit, for comparison, and fails nothing", () => {
      const result = judged({ modelled: eleven(2800), applied: eleven(1900), http2: eleven(2400) });
      expect(state(result)).toEqual(["/en met"]);
      expect(failures(result)).toEqual([]);
      expect(lcpOf(result)).toMatchObject({ limit: "<= 2500", met: null, forComparison: false, kept: 0, new: { median: 2800 } });
      const text = toMarkdown(result);
      expect(text).toContain("| /en | met | 1900 ms | 2400 ms |");
      expect(text).toContain("| modelled | mobile | /en | LCP ms | 4000 (4000 to 4000) | 2800 (2800 to 2800) | no | <= 2500 | for comparison: over | 0 of 11 | sure |");
      expect(text).not.toContain("NOT MET");
      expect(toMarkdown(judged({ modelled: eleven(2300), applied: eleven(1900), http2: eleven(2400) }))).toMatch(/\| for comparison: within \|/);
    });

    it("is not met when either of the two is over the limit, however good the old figure is", () => {
      for (const over of ["applied", "http2"]) {
        const result = judged({ modelled: eleven(1500), applied: eleven(1900), http2: eleven(2400), [over]: eleven(2501) });
        expect(state(result), over).toEqual(["/en NOT MET"]);
        expect(failures(result), over).toEqual([`${over} mobile /en: LCP ms <= 2500`]);
        expect(toMarkdown(result), over).toContain(`**NOT MET OR NOT DECIDED** (new state): ${over} mobile /en: LCP ms <= 2500`);
      }
      expect(failures(judged({ applied: eleven(2500), http2: eleven(2500), modelled: eleven(2500) }))).toEqual([]);
    });

    it("is not decided without HTTP/2 or without the slowed line: the old figure never stands in", () => {
      for (const absent of ["applied", "http2"] as const) {
        const values = { modelled: eleven(1500), applied: eleven(1900), http2: eleven(2400) };
        delete (values as Partial<typeof values>)[absent];
        const result = judged(values);
        expect(state(result), absent).toEqual(["/en not decided"]);
        expect(failures(result), absent).toEqual(["/en: first view not decided"]);
        expect(toMarkdown(result), absent).toContain("not measured");
      }
      // The same when nobody asked for that kind at all: then no run is missing, and still nothing is decided.
      const old = compare([...runs("old", [1500]), ...runs("new", [1500])], same, { modelled: 1 }, wanted);
      expect(old.missing).toEqual([]);
      expect(failures(old)).toEqual(["/en: first view not decided"]);
      // Over the limit in one of them is an answer already.
      expect(state(judged({ applied: eleven(2600) }))).toEqual(["/en NOT MET"]);
    });

    it("shows met but not sure as such, and does not fail for it", () => {
      const result = judged({ modelled: eleven(2800), applied: eleven(2471), http2: [...Array<number>(9).fill(2409), 2620, 2635] });
      expect(state(result)).toEqual(["/en met, not sure"]);
      expect(failures(result)).toEqual([]);
      expect(toMarkdown(result)).toMatch(/\| http2 \| mobile \| \/en \| LCP ms \|[^\n]*\| met \| 9 of 11 \| not sure \|/);
      expect(state(judged({ applied: [1900], http2: [2400] }))).toEqual(["/en met, not sure"]);
      expect(state(judged({ applied: [...Array<number>(9).fill(2471), 2620, 2635], http2: eleven(2100) }))).toEqual(["/en met, not sure"]);
    });

    it("changes nothing else: every other number, also of the modelled runs, and the desktop keep their limits and fail", () => {
      const open = ["modelled", "applied", "http2", "taps"].flatMap((kind) => ["mobile", "desktop"].flatMap((preset) => NUMBERS.filter((n) => !decides(kind, preset, n.key)).map((n) => [kind, preset, n.key])));
      expect(open).toEqual([["modelled", "mobile", "lcp"]]);
      const page = (kind: string, preset: string, change: object) => ["old", "new"].map((s) => ({ state: s, kind, ...readReport(report({ device: preset })), ...change }));
      const failed = (kind: string, preset: string, change: object) => failures(compare(page(kind, preset, change), same, { [kind]: 1 }, { [kind]: [{ preset, asked: "/en" }] })).filter((f) => !f.includes("first view"));
      expect(failed("modelled", "mobile", { lcp: 9999 })).toEqual([]);
      expect(failed("modelled", "desktop", { lcp: 2501 })).toEqual(["modelled desktop /en: LCP ms <= 2500"]);
      expect(failed("modelled", "mobile", { performance: 79, accessibility: 94, cls: 0.11, htmlKb: 40.1 })).toEqual([
        "modelled mobile /en: Performance >= 80", "modelled mobile /en: Accessibility >= 95", "modelled mobile /en: CLS <= 0.1", "modelled mobile /en: HTML KB <= 40"]);
      const taps = (inp: number) => ["old", "new"].map((s) => ({ state: s, kind: "taps", preset: "mobile", asked: "/en", shown: "/en", inp }));
      const tapped = (inp: number) => failures(compare(taps(inp), same, { taps: 1 }, { taps: [{ preset: "mobile", asked: "/en" }] }));
      expect([tapped(200), tapped(208)]).toEqual([[], ["taps mobile /en: Slowest tap or key ms <= 200"]]);
    });

    it("does not count a run without one of the numbers that have a limit: it is missing, and the run is red", () => {
      for (const key of ["lcp", "cls", "htmlKb"]) {
        const reports = ["old", "new"].map((s) => ({ state: s, kind: "applied", ...readReport(report({})), lcp: 2000, ...(s === "new" ? { [key]: null } : {}) }));
        expect(compare(reports, same, { applied: 1 }, { applied: [{ preset: "mobile", asked: "/en" }] }).missing, key).toEqual(["applied mobile /en new: 0 of 1 runs"]);
      }
    });

    it("judges the new state only: the old one may be over", () => {
      expect(failures(judged({ modelled: eleven(2000), applied: eleven(2000), http2: eleven(2000) }))).toEqual([]);
    });
  });

  it("shows the switches of both sides, and judges the product list like every other page (YL-104)", () => {
    const result = compare([...runs("old", [2000], "applied"), ...runs("new", [2000], "applied")], { old: machine, new: machine }, { applied: 1 }, EN);
    const built = { old: { NEXT_PUBLIC_JOURNEY_PAGES: "0", NEXT_PUBLIC_JOURNEY_SCENE: "0" }, new: { NEXT_PUBLIC_JOURNEY_PAGES: "1", NEXT_PUBLIC_JOURNEY_SCENE: "0" } };
    const text = toMarkdown(result, "off", { set: "projects", built });
    expect(text).toContain("## Speed, product list with the new look off (old) and on (new), 3D opening off");
    expect(text).toContain("Built with (old): NEXT_PUBLIC_JOURNEY_PAGES=0, NEXT_PUBLIC_JOURNEY_SCENE=0");
    expect(text).toContain("Built with (new): NEXT_PUBLIC_JOURNEY_PAGES=1, NEXT_PUBLIC_JOURNEY_SCENE=0");
    for (const title of ["LCP ms", "Performance", "CLS"]) expect(text).toMatch(new RegExp(`\\| ${title} \\|[^\\n]*\\| met \\|`));
  });

  it("reads from a build which look it has, and does not trust the setting alone (YL-104)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "speed-built-"));
    const build = (env: object, html: string) => {
      mkdirSync(path.join(dir, ".next/server/app/en"), { recursive: true });
      writeFileSync(path.join(dir, ".next/required-server-files.json"), JSON.stringify({ config: { env } }));
      writeFileSync(path.join(dir, ".next/server/app/en/projects.html"), html);
      return builtWith(dir);
    };
    const NEW = '<div data-journey="projects">';
    try {
      expect(asExpected(build({ NEXT_PUBLIC_JOURNEY_PAGES: "1", NEXT_PUBLIC_JOURNEY_SCENE: "0" }, NEW), "1")).toBe(true);
      expect(asExpected(build({ NEXT_PUBLIC_JOURNEY_PAGES: "1", NEXT_PUBLIC_JOURNEY_SCENE: "1" }, NEW), "1")).toBe(false);
      for (const expected of ["0", "1"]) expect(asExpected(build({ NEXT_PUBLIC_JOURNEY_PAGES: "1" }, "<main>"), expected)).toBe(false);
      expect(asExpected(build({}, "<main>"), "0")).toBe(true); // a state from before the switch
      expect(asExpected(null, "0")).toBe(false);
      const command = (expect: string) => spawnSync(process.execPath, [TOOL, "built", "--expect", expect, "--out", path.join(dir, "built.json")], { cwd: dir, encoding: "utf8" }).status;
      expect([command("0"), command("1")]).toEqual([0, 1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
    const run = (set = "", http2 = "1") => spawnSync(process.execPath, [TOOL, "compare", "--root", dir, "--runs", "2", "--applied-runs", "1", "--taps-runs", "1", "--http2-runs", http2], { encoding: "utf8", env: { ...process.env, SPEED_SET: set } });

    it("compares the product list with the new look off and on, and is red when a build was the wrong one or is not recorded (YL-104)", () => {
      dir = mkdtempSync(path.join(tmpdir(), "speed-compare-"));
      const wanted = pagesOf("projects");
      const switches = (look: string) => ({ NEXT_PUBLIC_JOURNEY_PAGES: look, NEXT_PUBLIC_JOURNEY_SCENE: "0" });
      for (const state of ["old", "new"]) {
        write(`${state}/machine.json`, machine);
        write(`${state}/built.json`, switches(state === "new" ? "1" : "0"));
        const file = (asked: string) => asked.replaceAll("/", "");
        for (const { asked } of wanted.modelled) for (const set of ["modelled-1", "modelled-2", "applied-1", "http2-1"]) write(`${state}/${set}/raw/${file(asked)}-mobile-1.json`, report({ page: asked, lcp: set.startsWith("modelled") ? 2600 : 2400 }));
        for (const { asked } of wanted.taps) write(`${state}/taps-1/raw/${file(asked)}.json`, { asked, shown: asked, inp: 40, actions: [] });
      }
      const good = run("projects");
      expect([good.status, good.stderr]).toEqual([0, ""]);
      expect(good.stdout.match(/\| LCP ms \|[^\n]*\| for comparison: over \|/g)).toHaveLength(3);
      expect(good.stdout.match(/^\| \S+ \| met, not sure \| 2400 ms \| 2400 ms \|$/gm)).toHaveLength(3);
      // One page over the limit over HTTP/2: red, although every run is there.
      write("new/http2-1/raw/trprojects-mobile-1.json", report({ page: "/tr/projects", lcp: 2501 }));
      const over = run("projects");
      expect(over.status).toBe(1);
      expect(over.stdout).toContain("**NOT MET OR NOT DECIDED** (new state): http2 mobile /tr/projects: LCP ms <= 2500");
      expect(over.stdout).not.toMatch(/INCOMPLETE|NOT COMPARABLE/);
      write("new/http2-1/raw/trprojects-mobile-1.json", report({ page: "/tr/projects", lcp: 2400 }));
      // Nobody asked for HTTP/2: no run is missing, and still the run is red.
      for (const side of ["old", "new"]) renameSync(path.join(dir, side, "http2-1"), path.join(dir, side, "aside"));
      const undecided = run("projects", "0");
      for (const side of ["old", "new"]) renameSync(path.join(dir, side, "aside"), path.join(dir, side, "http2-1"));
      expect(undecided.status).toBe(1);
      expect(undecided.stdout).toContain("/tr/projects: first view not decided");
      expect(undecided.stdout).not.toMatch(/INCOMPLETE|NOT COMPARABLE/);
      expect(run("projects").status).toBe(0);
      expect(JSON.parse(readFileSync(path.join(dir, "comparison.json"), "utf8")).firstViews).toHaveLength(3);
      write("new/built.json", switches("0"));
      const wrong = run("projects");
      expect(wrong.status).toBe(1);
      expect(wrong.stdout).toContain("**NOT COMPARABLE**: the two states were not built with the new look off (old) and on (new)");
      rmSync(path.join(dir, "new/built.json"));
      expect(run("projects").status).toBe(1);
    }, 30_000); // six processes of their own

    it("reads the folders of the workflow, leaves failed runs and the warm-up out, ends 0 when complete and 1 when a run is missing", () => {
      dir = mkdtempSync(path.join(tmpdir(), "speed-compare-"));
      for (const state of ["old", "new"]) {
        write(`${state}/machine.json`, machine);
        for (const { preset, asked } of PAGES.modelled) {
          for (const set of ["modelled-1", "modelled-2"]) write(`${state}/${set}/raw/${asked.replaceAll("/", "") || "root"}-${preset}-1.json`, report({ page: asked, device: preset }));
        }
        for (const { asked } of PAGES.applied) write(`${state}/applied-1/raw/${asked.replaceAll("/", "") || "root"}-mobile-1.json`, report({ page: asked }));
        for (const { asked } of PAGES.http2) write(`${state}/http2-1/raw/${asked.replaceAll("/", "") || "root"}-mobile-1.json`, report({ page: asked, lcp: 1500 }));
        for (const { asked } of PAGES.taps) write(`${state}/taps-1/raw/${asked.replaceAll("/", "") || "root"}.json`, { asked, shown: asked, inp: 40, actions: [] });
        write(`${state}/traced-1/raw/tr-mobile-1.json`, report({ page: "/tr", lcp: 9999 }));
        write(`${state}/modelled-2/raw/tr-mobile-2-failed.json`, { runtimeError: { code: "NO_NAVSTART" } });
        write(`${state}/modelled-1/raw/tr-mobile-warmup.json`, report({ page: "/tr" }));
        write(`${state}/modelled-2/results.json`, {});
      }
      expect(loadReports(dir)).toHaveLength(36 + 2 * PAGES.taps.length);
      expect(run().status).toBe(0);
      expect(readFileSync(path.join(dir, "comparison.md"), "utf8")).toContain("| applied | mobile | / | LCP ms |");
      // The rows over HTTP/2 stand beside the modelled ones and change none of them.
      expect(readFileSync(path.join(dir, "comparison.md"), "utf8")).toMatch(/\| modelled \| mobile \| \/tr \| LCP ms \| 2000 [^\n]*\n(?:[^\n]*\n)*\| http2 \| mobile \| \/tr \| LCP ms \| 1500 /);
      for (const state of ["old", "new"]) rmSync(path.join(dir, state, "applied-1/raw/lab-mobile-1.json"));
      const short = run();
      expect(short.status).toBe(1);
      expect(short.stdout).toContain("**INCOMPLETE**: applied mobile /lab old: 0 of 1 runs; applied mobile /lab new: 0 of 1 runs");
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

  /** What the workflow makes of its inputs. Its expressions read the same in JavaScript, but for the two functions. */
  const chosen = (inputs: Record<string, string>, matrix = { opening: "on", part: "-" }) => {
    const value = (expression: unknown) => new Function("inputs", "matrix", "fromJSON", "format", `return ${/^\$\{\{ (.+) \}\}$/.exec(String(expression))![1]}`)(
      inputs, matrix, JSON.parse, (text: string, first: string) => text.replace("{0}", first));
    const job = flow.jobs.measure as unknown as { name: string; env: Record<string, string>; strategy: { matrix: Record<string, string> } };
    return {
      opening: value(job.strategy.matrix.opening), part: value(job.strategy.matrix.part), name: value(job.name), set: value(job.env.SPEED_SET),
      artifact: value(steps.find((s) => s.uses?.startsWith("actions/upload-artifact"))!.with!.name),
    };
  };

  it("keeps the usual pages and the product list as they were, and takes the product pages in four jobs (YL-085)", () => {
    const { inputs } = (flow.on as { workflow_dispatch: { inputs: Record<string, object> } }).workflow_dispatch;
    expect(inputs.page_set).toMatchObject({ type: "choice", options: ["site", "products"], default: "site" });
    expect(chosen({ journey_pages: "0", page_set: "site" })).toEqual({ opening: ["on", "off"], part: ["-"], name: "Old and new state, 3D opening on", set: "site", artifact: "speed-3d-on" });
    expect(chosen({ journey_pages: "1", page_set: "site" }, { opening: "off", part: "-" })).toEqual({ opening: ["off"], part: ["-"], name: "Product list, new look off and on", set: "projects", artifact: "speed-product-list" });
    const all = chosen({ journey_pages: "0", page_set: "products" }, { opening: "on", part: "3" });
    expect(all).toEqual({ opening: ["on"], part: ["1", "2", "3", "4"], name: "Product pages and contact, part 3", set: "products-3", artifact: "speed-products-3" });
    expect(all.part.map((n: string) => `products-${n}`)).toEqual(Object.keys(SETS).filter((name) => name.startsWith("products-")));
    // The look of the list and the product pages are two runs: both together are refused before anything is fetched.
    const check = (look: string, set: string, old = "b") =>
      spawnSync("bash", ["-c", steps[0].run!], { env: { ...process.env, LOOK: look, PAGE_SET: set, ROUNDS: "11", NEW_COMMIT: "a".repeat(40), OLD_COMMIT: old.repeat(40) }, encoding: "utf8" }).status;
    expect([check("0", "site"), check("0", "products"), check("1", "site", "a")]).toEqual([0, 0, 0]);
    expect([check("1", "products"), check("0", "products", "a")]).toEqual([1, 1]);
    const measure = steps.find((s) => s.run?.includes("listed=()"))!.run!;
    expect(measure).toMatch(/if \[ "\$PAGE_SET" = products \]; then\n\s*routes="\$\(node "\$tools\/speed-compare\.mjs" routes\)"\n\s*listed=\(--routes "\$routes" --presets mobile\)\n\s*fi/);
  });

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

  it("measures both modes in turns, up to eleven rounds, with the unchanged script of the new state for both", () => {
    // Both openings, but only the one without the 3D opening when the look of the product list is compared.
    expect(chosen({ journey_pages: "0", page_set: "site" })).toMatchObject({ opening: ["on", "off"], part: ["-"] });
    expect(chosen({ journey_pages: "1", page_set: "site" })).toMatchObject({ opening: ["off"], part: ["-"] });
    const measure = steps.find((s) => s.run?.includes("lighthouse.mjs\" \"${listed[@]}\" --out"))!.run!;
    expect(measure).toMatch(/for run in \$\(seq 1 "\$ROUNDS"\); do\n[^\n]*\|\| break\n\s*for state in old new; do/);
    // Eleven unless somebody asks for fewer, never more.
    expect((flow.on as { workflow_dispatch: { inputs: Record<string, { default: string }> } }).workflow_dispatch.inputs.rounds.default).toBe("11");
    expect(steps[0].run).toContain('"$ROUNDS" =~ ^([1-9]|1[01])$ ]] ||');
    expect(measure).toContain('tools="$GITHUB_WORKSPACE/new/scripts"');
    for (const [tool, folder] of [['lighthouse.mjs" "${listed[@]}"', "modelled"], ['speed-compare.mjs" applied', "applied"], ['speed-compare.mjs" http2', "http2"], ['speed-taps.mjs"', "taps"], ['speed-compare.mjs" traced', "traced"]]) {
      expect(measure).toContain(`(cd "$state" && node "$tools/${tool} --out "$out/$state/${folder}-$run")`);
    }
  });

  it("compares the look of the product list only when asked, with fixed values, and is red when a build did not take the switch (YL-104)", () => {
    const { inputs } = (flow.on as { workflow_dispatch: { inputs: Record<string, object> } }).workflow_dispatch;
    expect(inputs.journey_pages).toMatchObject({ type: "choice", options: ["0", "1"], default: "0" });
    const env = (flow.jobs.measure as unknown as { env: Record<string, string> }).env;
    expect(env.OLD_COMMIT).toBe("${{ inputs.journey_pages == '1' && (inputs.new_commit || github.sha) || inputs.old_commit }}");
    expect(chosen({ journey_pages: "1", page_set: "site" }).set).toBe("projects");
    expect(steps[0].run).toContain('[[ "$LOOK" =~ ^[01]$ ]] ||');
    expect(steps[0].run).toContain('[ "$LOOK" = 1 ] || [ "$NEW_COMMIT" != "$OLD_COMMIT" ] ||');
    const build = steps.find((s) => s.run?.includes("pnpm build"))!.run!;
    expect(build).toMatch(/for state in old new; do\n\s*look=0\n\s*if \[ "\$state" = new \]; then look="\$LOOK"; fi\n/);
    expect(build).toContain('NEXT_PUBLIC_JOURNEY_PAGES="$look" NEXT_PUBLIC_JOURNEY_SCENE=0 pnpm build)');
    expect(build).toMatch(/speed-compare\.mjs" built --expect "\$look" --out "\$RUNNER_TEMP\/speed\/\$state\/built\.json"\) \|\| \{ echo "::error::[^\n]*exit 1; \}/);
    // Without the comparison of the look nothing is added to the run.
    expect(build).toMatch(/\[ "\$LOOK" = 1 \] \|\| continue\n[^\n]*speed-compare\.mjs" built/);
    const listed = /listed=\(--routes (\S+) --presets mobile\)/.exec(steps.find((s) => s.run?.includes("listed=()"))!.run!)![1];
    expect(listed.split(",")).toEqual(SETS.projects.listed);
  });

  it("builds both states with the contact form in the page, or its field could not be tapped", () => {
    expect((flow.jobs.measure as unknown as { env: Record<string, string> }).env.LEADS_ENABLED).toBe("1");
    expect(readFileSync(path.join(ROOT, "src/app/[locale]/contact/page.tsx"), "utf8")).toMatch(/leadsEnabled\(\)/);
  });

  it("starts no round that cannot end in time, and counts exactly the rounds that ended", () => {
    const limit = (flow.jobs.measure as unknown as { "timeout-minutes": number })["timeout-minutes"];
    const measure = steps.find((s) => s.run?.includes('seq 1 "$ROUNDS"'))!.run!;
    const last = Number(/\[ "\$SECONDS" -lt (\d+) \] \|\| break/.exec(measure)![1]) / 60;
    // Building both states and one round of both take about a quarter of an hour each (run of 2026-12-23).
    expect(last + 15 + 25).toBeLessThanOrEqual(limit);
    expect(measure).toMatch(/done\n\s*echo "\$run" > "\$out\/rounds\.txt"\n\s*done/);
    const compared = steps.find((s) => s.run?.includes("speed-compare.mjs compare"))!.run!;
    expect(compared).toContain('/speed/rounds.txt")"');
    expect(compared).toContain('--runs "$((rounds * 3))" --applied-runs "$rounds" --taps-runs "$rounds" --http2-runs "$rounds"');
  });
});

describe("speed-http2.mjs", () => {
  it("passes a page on over HTTP/2 unchanged, with a redirect and its packing, and leaves the headers of the old connection out", async () => {
    expect(passedOn({ ":path": "/", connection: "close", "keep-alive": "x", "Transfer-Encoding": "chunked", host: "a", accept: "b" })).toEqual({ accept: "b" });
    const site = http.createServer((request, response) => {
      if (request.url === "/tr") response.writeHead(307, { location: "/" });
      else response.writeHead(200, { "content-encoding": "gzip", "x-language": request.headers["accept-language"] ?? "" });
      response.end(Buffer.from([1, 2, 255]));
    });
    await new Promise<void>((ready) => site.listen(0, "localhost", ready));
    const front = await http2Front(0, (site.address() as { port: number }).port);
    const visitor = http2.connect(`https://localhost:${(front.address() as { port: number }).port}`, { rejectUnauthorized: false });
    try {
      const ask = (target: string) => new Promise<{ headers: http2.IncomingHttpHeaders; body: Buffer }>((done, failed) => {
        const stream = visitor.request({ ":path": target, "accept-language": "tr" });
        let headers = {};
        const parts: Buffer[] = [];
        stream.on("response", (h) => { headers = h; }).on("data", (d) => parts.push(d)).on("end", () => done({ headers, body: Buffer.concat(parts) })).on("error", failed).end();
      });
      const page = await ask("/en");
      expect(page.headers).toMatchObject({ ":status": 200, "content-encoding": "gzip", "x-language": "tr" });
      expect([...page.body]).toEqual([1, 2, 255]);
      expect((await ask("/tr")).headers).toMatchObject({ ":status": 307, location: "/" });
      expect(visitor.alpnProtocol).toBe("h2");
    } finally {
      visitor.close();
      front.close();
      site.close();
    }
  });
});

describe("the HTTP/2 rows", () => {
  it("come through a front in a process of its own: the tool stands still while Lighthouse runs", () => {
    const own = readFileSync(TOOL, "utf8");
    expect(own).toContain("spawnSync(\"npx\"");
    expect(own).not.toMatch(/import \{[^}]*http2Front/);
    expect(own).toMatch(/spawn\(process\.execPath, \[fileURLToPath\(new URL\("\.\/speed-http2\.mjs"/);
  });

  it("stop nothing that counts when they fail; the comparison then calls them missing", () => {
    const flow = readFileSync(path.join(ROOT, ".github/workflows/speed-compare.yml"), "utf8");
    expect(flow).toMatch(/speed-compare\.mjs" http2 --out [^\n]*\|\| echo "::warning::/);
  });
});

describe("speed-taps.mjs", () => {
  const entry = (interactionId: number, duration: number, name = "pointerup") => ({ interactionId, duration, name });

  it("takes the slowest event that belongs to an interaction", () => {
    expect(slowestInteraction([entry(7, 40, "pointerdown"), entry(7, 120), entry(7, 96, "click"), entry(9, 64, "keydown")])).toBe(120);
    // Hovering and scrolling carry no interaction number.
    expect(slowestInteraction([entry(0, 900, "pointermove"), entry(3, 24)])).toBe(24);
    // The browser reports nothing under 16 ms.
    expect(slowestInteraction([])).toBe(16);
  });

  it("counts a visit only when every action happened and the browser counted the interactions", () => {
    const actions = [{ name: "open the menu", entries: [entry(1, 88)] }, { name: "close the menu", entries: [entry(2, 48)] }];
    expect(readVisit("/", { actions, planned: 2, counted: [1, 1], shown: "/" })).toEqual({ asked: "/", shown: "/", inp: 88, actions: [{ name: "open the menu", ms: 88 }, { name: "close the menu", ms: 48 }] });
    expect(readVisit("/", { actions, planned: 3, counted: [1, 1, 1], shown: "/" }).inp).toBeNull();
    expect(readVisit("/", { actions, planned: 2, counted: [1], shown: "/" }).inp).toBeNull();
    // Two keys in one step do not stand in for the touch that never arrived in the other.
    expect(readVisit("/", { actions, planned: 2, counted: [2, 0], shown: "/" }).inp).toBeNull();
  });

  it("adds the counts of all documents of a visit: a step may load a new one, which counts from nought", () => {
    const counter = interactionCounter();
    counter.read(100, 0);
    counter.read(100, 1);
    expect([counter.step(), counter.documents()]).toEqual([1, 1]);
    counter.read(100, 3); // the last word of the old document
    counter.read(200, 0);
    expect([counter.step(), counter.documents()]).toEqual([2, 2]);
    expect(counter.step()).toBe(0);
    counter.read(200, 1);
    expect(counter.step()).toBe(1);
    // One touch is several reports; the same number in another document is another touch; hovering is none.
    expect(interactionsIn([{ page: 100, interactionId: 7 }, { page: 100, interactionId: 7 }, { page: 200, interactionId: 7 }, { page: 200, interactionId: 0 }])).toBe(2);
    expect(interactionsIn([])).toBe(0);
  });

  it("says where the time of the slowest tap went, and which long frames it met", () => {
    const event = (name: string, startTime: number, processingStart: number, processingEnd: number, duration: number) => ({ name, interactionId: 5, startTime, processingStart, processingEnd, duration });
    const frame = (startTime: number, duration: number, page?: number) => ({ page, startTime, duration, renderStart: startTime, styleAndLayoutStart: startTime, scripts: [] });
    const entries = [event("pointerdown", 1000, 1150, 1151, 200), event("click", 1040, 1200.4, 1290, 320), { ...event("pointermove", 1000, 1500, 1600, 900), interactionId: 0 }];
    // Before the tap, begun before it, inside, after its frame, of another page: the second and third count, in order of time.
    const parts = partsOf(entries, [frame(1100, 150), frame(700, 200), frame(980, 90), frame(1400, 80), frame(1100, 99, 77)]);
    expect(parts).toEqual({ events: [{ name: "click", at: 1040, from: 1200, to: 1290, ms: 320 }], at: 1040, waiting: 160, own: 90, drawing: 70, frames: [frame(980, 90), frame(1100, 150)] });
    expect(partsOf([entry(1, 40)])).toBeUndefined();
    expect(partsOf(entries, null)!.frames).toBeNull();
    // Both answered by the same frame: the work of the click is work, not drawing.
    const same = [event("pointerup", 1000, 1050, 1051, 320), event("click", 1000, 1052, 1250, 320), event("pointerdown", 900, 910, 911, 40)];
    expect(partsOf(same, [])).toMatchObject({ waiting: 50, own: 200, drawing: 70, events: [{ name: "pointerup" }, { name: "click" }] });
    const visit = readVisit("/", { actions: [{ name: "tap", entries, frames: [] }], planned: 1, counted: [1], shown: "/" });
    expect(visit).toMatchObject({ inp: 320, actions: [{ ms: 320, parts: { waiting: 160, own: 90, drawing: 70 } }] });
  });

  it("records the home page only in a run of its own, outside the folders that count", () => {
    const own = readFileSync(path.join(ROOT, "scripts/speed-taps.mjs"), "utf8");
    expect(SCENARIOS[0].asked).toBe("/");
    expect(own.match(/startTracing\(/g)).toHaveLength(1);
    expect(own).toMatch(/if \(recording\) return await recordHome\(/);
    expect(own).toContain("path.join(out, `${SETS[SET].recorded}.trace.json`)");
    expect([SETS.site.recorded, SETS.site.scenarios]).toEqual(["home", SCENARIOS]);
    const flow = readFileSync(path.join(ROOT, ".github/workflows/speed-compare.yml"), "utf8");
    expect(flow).toMatch(/-le 3 \][^]*?timeout 300 node "\$tools\/speed-taps\.mjs" --recording --out "\$out\/\$state\/recording-\$run"\) \|\| echo "::warning::/);
    const root = mkdtempSync(path.join(tmpdir(), "speed-"));
    try {
      const dir = path.join(root, "new/taps-1"), beside = path.join(root, "new/recording-1/raw");
      for (const d of [path.join(dir, "raw"), beside]) mkdirSync(d, { recursive: true });
      const home = { asked: "/", shown: "/", inp: 100, actions: [] };
      writeFileSync(path.join(dir, "raw/root.json"), JSON.stringify(home));
      writeFileSync(path.join(beside, "root.json"), JSON.stringify({ ...home, inp: 900 }));
      expect(loadReports(root).map((r) => (r as unknown as { inp: number }).inp)).toEqual([100]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("covers the menu, the language switch and a form field, and sends no form", () => {
    const names = SCENARIOS.flatMap((s) => s.steps.map((step) => step.name));
    for (const name of ["tap during loading", "open the menu", "close the menu", "change the language", "tap the name field", "type in the name field"]) expect(names).toContain(name);
    // The one Enter stands on the language list, on the page without a form; the step runs nowhere else.
    const [before, language, press, after, ...more] = readFileSync(path.join(ROOT, "scripts/speed-taps.mjs"), "utf8").split(/(?=const changeLanguage = )|(?=const pressEarly = )|(?=export const SCENARIOS)/);
    expect(more).toEqual([]);
    expect(language.match(/"Enter"/g)).toHaveLength(1);
    for (const part of [before, press, after]) expect(part).not.toMatch(/"Enter"/i);
    expect([before, language, press, after].join("")).not.toMatch(/submit/i);
    expect(SCENARIOS.filter((s) => s.steps.some((step) => step.name === "change the language")).map((s) => s.asked)).toEqual(["/projects"]);
  });

  it("presses the first link and the menu of the home page while it loads, each in a visit and a row of its own (YL-085)", () => {
    const [title, ...controls] = SCENARIOS.filter((s) => s.asked === "/");
    // The step that was there stays as it was.
    expect([rowOf(title), title.steps.map((s) => [s.name, "early" in s])]).toEqual(["/", [["tap during loading", true], ["open the menu", false], ["close the menu", false]]]);
    expect(controls.map((s) => [rowOf(s), s.steps.map((step) => [step.name, "early" in step && step.early])])).toEqual([
      ["/ first link during loading", [["first link during loading", true]]],
      ["/ menu during loading", [["menu during loading", true]]],
    ]);
    expect(new Set(SCENARIOS.map((s) => rowOf(s).replace(/\W+/g, ""))).size, "a file for each").toBe(SCENARIOS.length);
    // Same limit; the row over it is red although the title is well under it.
    const rows = SCENARIOS.flatMap((s) => ["old", "new"].map((state) => ({ state, kind: "taps", preset: "mobile", asked: rowOf(s), shown: rowOf(s), inp: state === "new" && s === controls[1] ? 208 : 90 })));
    const result = compare(rows as never, { old: machine, new: machine }, { taps: 1 }, { taps: PAGES.taps });
    expect(result.rows.flatMap((r) => r.numbers.filter((n) => n.met === false).map(() => r.asked))).toEqual(["/ menu during loading"]);
    // A press the browser never counted is missing, not quick.
    expect(compare(rows.map((r) => (r.asked === "/ menu during loading" ? { ...r, inp: null } : r)) as never, { old: machine, new: machine }, { taps: 1 }, { taps: PAGES.taps }).missing).not.toEqual([]);
  });

  it("measures the product list in three languages, and touches the list itself, not only the header (YL-104)", () => {
    const wanted = ["/projects", "/tr/projects", "/hi/projects"];
    const { modelled, applied, http2: over, taps } = pagesOf("projects");
    for (const rows of [modelled, applied, over, taps]) expect(rows).toEqual(wanted.map((asked) => ({ preset: "mobile", asked })));
    expect([...SETS.projects.own, ...SETS.projects.listed]).toEqual(wanted);
    for (const { steps } of SETS.projects.scenarios) expect(steps.map((s) => s.name)).toEqual(["tap during loading", "open the menu", "change the language", "open a product"]);
    expect(pagesOf("site")).toEqual(PAGES);
  });

  it("measures the page of every product and the contact page, in Turkish and English, each once (YL-085)", () => {
    const parts = Object.entries(SETS).filter(([name]) => name.startsWith("products-"));
    const wanted = [...getProjectSlugs().map((slug) => `/projects/${slug}`), "/contact"].flatMap((page) => [page, `/tr${page}`]);
    expect(parts.flatMap(([, set]) => set.routes).sort()).toEqual(wanted.sort());
    for (const [name, set] of parts) {
      // Some 92 seconds per page, state and round (run of 2026-12-24): eleven rounds have to end within the 195 minutes of a job.
      expect((set.routes.length * 2 * 11 * 92) / 60).toBeLessThan(195);
      // lighthouse.mjs gets the pages with a language in their address, speed-compare.mjs asks for the others: each once.
      expect(set.listed.every((page: string) => page.startsWith("/tr/"))).toBe(true);
      expect([...set.own, ...set.listed]).toEqual(set.routes);
      for (const rows of Object.values(pagesOf(name))) expect(rows).toEqual(set.routes.map((asked: string) => ({ preset: "mobile", asked })));
      expect(spawnSync(process.execPath, [TOOL, "routes"], { encoding: "utf8", env: { ...process.env, SPEED_SET: name } }).stdout.trim()).toBe(set.listed.join(","));
      for (const { asked, steps } of set.scenarios) {
        expect(steps.map((s) => s.name)).toEqual(asked.endsWith("/contact") ? ["tap the name field", "type in the name field"] : ["tap during loading", "open the menu", "close the menu", "open a section"]);
      }
    }
    const result = compare([...runs("old", [2000], "applied"), ...runs("new", [2000], "applied")], { old: machine, new: machine }, { applied: 1 }, EN);
    expect(toMarkdown(result, "on", { set: "products-2" })).toContain("## Speed, product pages and contact (part 2 of 4), old and new state, 3D opening on");
    expect(toMarkdown(result, "on")).toContain("## Speed, old and new state, 3D opening on");
  });

  /** The language step against a page that answers like the site: `opensAt` is the key that changes the language of the page. */
  const languageStep = async (opensAt: "ArrowDown" | "Enter") => {
    const step = SCENARIOS.flatMap((s) => s.steps).find((s) => s.name === "change the language")!;
    const doc = { lang: "tr", list: "tr" };
    const keys: string[] = [];
    vi.stubGlobal("document", { documentElement: doc });
    const list = { focus: async () => {}, evaluate: async (read: (el: { value: string }) => unknown) => read({ value: doc.list }) };
    try {
      await step.run({
        evaluate: async (read: () => unknown) => read(),
        locator: () => list,
        keyboard: { press: async (key: string) => { keys.push(key); if (key === "ArrowDown" && opensAt === "Enter") doc.list = "en"; } },
        waitForTimeout: async () => {},
        // The new page comes after the key that opens it; until then the older list falls back to the language of the page.
        waitForFunction: async (ready: (lang: unknown) => boolean, lang: unknown) => { if (keys.includes(opensAt)) doc.lang = "en"; if (!ready(lang)) throw new Error("the language did not change"); },
      } as never);
    } finally {
      vi.unstubAllGlobals();
    }
    return keys;
  };

  it("changes the language in both states: with Enter where an arrow only looks (YL-043), without it in an older one", async () => {
    expect(await languageStep("Enter")).toEqual(["ArrowDown", "Enter"]);
    expect(await languageStep("ArrowDown")).toEqual(["ArrowDown"]);
  });
});
