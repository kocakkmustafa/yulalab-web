import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

// YL-081d: Playwright cuts `--shard=N/M` by test COUNT. The e2e jobs set PWTEST_SHARD_WEIGHTS so the slices follow measured
// time instead. This guard keeps that true: every test is in exactly one shard, and the shards stay even in measured seconds.
// Weights: .github/workflows/ci.yml. Measured seconds: .github/ci/shard-durations.json. Explanation: .github/ci/README.md.
const root = path.resolve(import.meta.dirname, "..");
const { parse: parseYaml } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
type Step = { env?: Record<string, string>; run?: string };
type Job = { steps?: Step[]; strategy?: { matrix?: { shard?: number[] } } };
const jobs = (parseYaml(readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
/** `heavy`: single tests, by title, that take far longer than the others of their file. They are part of `tests` and `seconds`. */
type Measured = { tests: number; seconds: number; heavy?: Record<string, number> };
const durations = JSON.parse(readFileSync(path.join(root, ".github/ci/shard-durations.json"), "utf8")) as {
  projects: Record<string, { mean_seconds_per_test: number; files: Record<string, Measured> }>;
};

const PROJECTS = [
  { job: "production-e2e", project: "production" },
  { job: "w8-regression", project: "w8-regression" },
  { job: "mobile-e2e", project: "mobile" },
];
const MAX_OVER_MEAN = 1.25; // slowest shard may be at most 25 percent above the mean shard (measured seconds)

/** `file`: where the test is written, maybe a helper. `spec`: the spec file that runs it; only given where the two can differ. */
type TestId = { id: string; file: string; spec?: string };

const weightsOf = (jobId: string): number[] => {
  const step = (jobs[jobId].steps ?? []).find((st) => st.env?.PWTEST_SHARD_WEIGHTS !== undefined);
  expect(step, `${jobId} sets PWTEST_SHARD_WEIGHTS on its playwright step`).toBeDefined();
  return String(step?.env?.PWTEST_SHARD_WEIGHTS).split(":").map(Number);
};

// Same arithmetic as Playwright 1.62.1 filterForShard: floor(weight * total / sum), remainder round robin from shard 1.
export const sliceSizes = (weights: number[], total: number): number[] => {
  const sum = weights.reduce((a, b) => a + b, 0);
  const sizes = weights.map((w) => Math.floor((w * total) / sum));
  const rest = total - sizes.reduce((a, b) => a + b, 0);
  for (let i = 0; i < rest; i++) sizes[i % sizes.length]++;
  return sizes;
};
const slices = (all: TestId[], weights: number[]): TestId[][] => {
  let from = 0;
  return sliceSizes(weights, all.length).map((n) => all.slice(from, (from += n)));
};

// Counts per id, not a set: a loop in a spec can make several tests with the same file, line and title.
export const partitionProblems = (all: TestId[], shards: TestId[][]): string[] => {
  const count = (list: TestId[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const t of list) m.set(t.id, (m.get(t.id) ?? 0) + 1);
    return m;
  };
  const want = count(all);
  const got = count(shards.flat());
  const problems: string[] = [];
  for (const [id, n] of want) {
    const g = got.get(id) ?? 0;
    if (g < n) problems.push(`missing from every shard (${g} of ${n}): ${id}`);
    if (g > n) problems.push(`in more than one shard (${g} of ${n}): ${id}`);
  }
  for (const id of got.keys()) if (!want.has(id)) problems.push(`not in the full list: ${id}`);
  return problems;
};

const secondsOf = (project: string, t: TestId): number => {
  const p = durations.projects[project];
  const f = p.files[t.file];
  if (!f) return p.mean_seconds_per_test;
  const heavy = Object.entries(f.heavy ?? {});
  const own = heavy.find(([title]) => t.id.endsWith(`:${title}`));
  if (own) return own[1];
  return (f.seconds - heavy.reduce((sum, [, seconds]) => sum + seconds, 0)) / (f.tests - heavy.length);
};
export const balanceProblems = (times: number[], maxOverMean = MAX_OVER_MEAN): string[] => {
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const worst = Math.max(...times);
  return worst > mean * maxOverMean ? [`slowest shard ${worst.toFixed(0)} s is more than ${((maxOverMean - 1) * 100).toFixed(0)} percent above the mean ${mean.toFixed(0)} s`] : [];
};
// Weights (tests per shard) that cut the ordered list at equal measured seconds; printed when the balance fails.
export const suggestWeights = (project: string, all: TestId[], n: number): number[] => {
  const times = all.map((t) => secondsOf(project, t));
  const target = times.reduce((a, b) => a + b, 0) / n;
  const sizes: number[] = [];
  let acc = 0;
  let count = 0;
  for (const t of times) {
    acc += t;
    count++;
    if (sizes.length < n - 1 && acc >= target * (sizes.length + 1) - t / 2) {
      sizes.push(count);
      count = 0;
    }
  }
  sizes.push(count);
  return sizes;
};

const run = promisify(execFile);

// Playwright keeps the compiled spec files and their line maps in one cache folder and writes them without a lock. Lists that
// fill it side by side can read a file whose map is just being written, and then name the line of the compiled file (45 for 40).
// So each project has a folder of its own, its full list runs once and fills it, and only then the shard lists read it.
const cacheRoot = mkdtempSync(path.join(tmpdir(), "ci-shard-balance-"));
afterAll(() => rmSync(cacheRoot, { recursive: true, force: true }));
const fullLists = new Map<string, Promise<TestId[]>>();
const listAll = (project: string): Promise<TestId[]> => {
  const list = fullLists.get(project) ?? listTests(project);
  fullLists.set(project, list);
  return list;
};
const listShards = async (project: string, weights: number[]): Promise<TestId[][]> => {
  await listAll(project);
  return Promise.all(weights.map((_, i) => listTests(project, { current: i + 1, weights })));
};

const listTests = async (project: string, shard?: { current: number; weights: number[] }): Promise<TestId[]> => {
  const env: NodeJS.ProcessEnv = { ...process.env, PWTEST_CACHE_DIR: path.join(cacheRoot, project) };
  delete env.CI;
  delete env.PWTEST_SHARD_WEIGHTS;
  delete env.NEXT_PUBLIC_W8_EXPERIENCE; // the w8-unit job sets it; each project is listed with its own CI value
  if (project === "w8-regression") env.NEXT_PUBLIC_W8_EXPERIENCE = "1";
  const args = ["exec", "playwright", "test", "--list", `--project=${project}`, "--grep-invert", "@hardware-webgl", "--reporter=json"];
  if (shard) {
    args.push(`--shard=${shard.current}/${shard.weights.length}`);
    env.PWTEST_SHARD_WEIGHTS = shard.weights.join(":");
  }
  const { stdout } = await run("pnpm", args, { cwd: root, env, maxBuffer: 256 * 1024 * 1024 });
  const out: TestId[] = [];
  const visit = (suite: { specs?: { file: string; line: number; title: string; tests: unknown[] }[]; suites?: unknown[] }, spec: string): void => {
    for (const s of suite.specs ?? []) out.push({ id: `${s.file}:${s.line}:${s.title}`, file: s.file, spec });
    for (const child of suite.suites ?? []) visit(child as typeof suite, spec);
  };
  // The outermost suite is the spec file itself.
  for (const s of (JSON.parse(stdout) as { suites: { file: string }[] }).suites) visit(s as Parameters<typeof visit>[0], s.file);
  return out;
};

/**
 * The shards follow the full list. Inside one file the list names the tests of the file before those of its describe blocks,
 * which is not the order they are cut in, so where a cut falls inside a file only this much can be read from the lists: the
 * spec files come in the same order over all shards, and every shard keeps the order of the full list. A test that a spec file
 * takes from a helper belongs to the spec file.
 */
function orderProblems(all: TestId[], shards: TestId[][]): string[] {
  const problems: string[] = [];
  const specOf = (t: TestId): string => t.spec ?? t.file;
  const files = shards.flat().map(specOf);
  const at = all.findIndex((t, i) => specOf(t) !== files[i]);
  if (at >= 0 || files.length !== all.length) problems.push(`the files are in another order from place ${at} on`);
  shards.forEach((shard, i) => {
    let next = 0;
    for (const { id } of all) if (next < shard.length && shard[next].id === id) next += 1;
    if (next < shard.length) problems.push(`shard ${i + 1}: ${shard[next].id} is out of order`);
  });
  return problems;
}

const fake = (n: number, file = "a.spec.ts", from = 0): TestId[] => Array.from({ length: n }, (_, i) => ({ id: `${file}:${from + i}:t`, file }));

describe("the shard checks go red both ways (YL-081d)", () => {
  const all = fake(10);
  const exact = [all.slice(0, 3), all.slice(3, 7), all.slice(7)];

  it("an exact partition is clean", () => {
    expect(partitionProblems(all, exact)).toEqual([]);
  });

  it("a test in two shards is red", () => {
    const twice = [exact[0], [...exact[1], all[0]], exact[2]];
    expect(partitionProblems(all, twice).join("\n")).toContain("in more than one shard");
  });

  it("a test in no shard is red", () => {
    const lost = [exact[0], exact[1].slice(1), exact[2]];
    expect(partitionProblems(all, lost).join("\n")).toContain("missing from every shard");
  });

  it("the order: a cut inside a file is clean, a changed order is red", () => {
    const list = [...fake(4), ...fake(4, "b.spec.ts"), ...fake(4, "c.spec.ts")];
    expect(orderProblems(list, [list.slice(0, 5), list.slice(5)])).toEqual([]);
    // b.spec.ts runs its third test first: the cut takes that one, the lists still name it third.
    expect(orderProblems(list, [[...list.slice(0, 4), list[6]], [list[4], list[5], ...list.slice(7)]])).toEqual([]);
    expect(orderProblems(list, [list.slice(5), list.slice(0, 5)]).join("\n")).toContain("files are in another order");
    expect(orderProblems(list, [[list[1], list[0], ...list.slice(2, 5)], list.slice(5)]).join("\n")).toContain("shard 1: a.spec.ts:0:t is out of order");
    expect(orderProblems(list, [list.slice(0, 5), list.slice(6)])).not.toEqual([]);
  });

  it("the order: a cut inside a spec file that takes tests from a helper is clean, another order of spec files is red", () => {
    const of = (spec: string, list: TestId[]): TestId[] => list.map((t) => ({ ...t, spec }));
    const own = of("b.spec.ts", fake(3, "b.spec.ts"));
    const helped = of("b.spec.ts", fake(3, "helper.ts"));
    const [a, c] = [of("a.spec.ts", fake(2, "a.spec.ts")), of("c.spec.ts", fake(2, "c.spec.ts"))];
    // The list names the first test of b.spec.ts before the ones of the helper; it is cut after them.
    const list = [...a, ...own, ...helped, ...c];
    expect(orderProblems(list, [[...a, own[1], ...helped], [own[0], own[2], ...c]])).toEqual([]);
    expect(orderProblems(list, [[...a, ...c], [...own, ...helped]]).join("\n")).toContain("files are in another order");
    expect(orderProblems(list, [[...a, ...helped, own[1]], [own[0], own[2], ...c]]).join("\n")).toContain("shard 1");
  });

  it("a new spec file lands in exactly one shard, whichever weights are used", () => {
    for (const weights of [[3, 4, 3], [1, 1, 1], [26, 242, 5], [0, 5, 5]]) {
      const grown = [...all, ...fake(7, "new-file.spec.ts")];
      expect(partitionProblems(grown, slices(grown, weights))).toEqual([]);
      expect(sliceSizes(weights, grown.length).reduce((a, b) => a + b, 0)).toBe(grown.length);
    }
  });

  it("uneven measured time is red, even time is clean", () => {
    expect(balanceProblems([100, 100, 100, 100])).toEqual([]);
    expect(balanceProblems([330, 100, 100, 100]).join("\n")).toContain("above the mean");
    expect(balanceProblems([120, 100, 100, 80])).toEqual([]);
  });

  it("the suggested weights cut a lopsided list evenly", () => {
    durations.projects.__probe = { mean_seconds_per_test: 1, files: { "heavy.spec.ts": { tests: 3, seconds: 90 } } };
    try {
      const list = [...fake(30, "light.spec.ts"), ...fake(3, "heavy.spec.ts"), ...fake(30, "light2.spec.ts")];
      const weights = suggestWeights("__probe", list, 3);
      const times = slices(list, weights).map((s) => s.reduce((a, t) => a + secondsOf("__probe", t), 0));
      expect(balanceProblems(times, 1.3)).toEqual([]);
      const equalCount = slices(list, [1, 1, 1]).map((s) => s.reduce((a, t) => a + secondsOf("__probe", t), 0));
      expect(balanceProblems(equalCount, 1.3)).not.toEqual([]);
    } finally {
      delete durations.projects.__probe;
    }
  });
});

describe("single heavy tests (YL-081)", () => {
  it("count with their own time, the rest of the file with what is left", () => {
    durations.projects.__heavy = { mean_seconds_per_test: 9, files: { "a.spec.ts": { tests: 4, seconds: 66, heavy: { "slow one": 60 } } } };
    try {
      expect(["a.spec.ts:1:slow one", "a.spec.ts:2:quick", "b.spec.ts:1:new"].map((id) => secondsOf("__heavy", { id, file: id.split(":")[0] }))).toEqual([60, 2, 9]);
    } finally {
      delete durations.projects.__heavy;
    }
  });

  it("every heavy test exists in its spec file, and leaves time for the others", () => {
    for (const [project, { files }] of Object.entries(durations.projects)) {
      for (const [file, { tests, seconds, heavy = {} }] of Object.entries(files)) {
        const sum = Object.values(heavy).reduce((a, b) => a + b, 0);
        if (sum > 0) expect(seconds - sum, `${project} ${file}`).toBeGreaterThan(0);
        expect(Object.keys(heavy).length, `${project} ${file}`).toBeLessThan(tests);
      }
    }
  });

  it.concurrent("w8-regression: each named heavy test is in the real list, once", async () => {
    const all = await listAll("w8-regression");
    for (const [file, { heavy = {} }] of Object.entries(durations.projects["w8-regression"].files)) {
      for (const title of Object.keys(heavy)) expect(all.filter((t) => t.file === file && t.id.endsWith(`:${title}`)), title).toHaveLength(1);
    }
  }, 600_000);
});

describe("ci.yml weights match the shard count and the shard flag", () => {
  for (const { job } of PROJECTS) {
    it(`${job}: one weight per shard, all positive, same shard total in --shard`, () => {
      const weights = weightsOf(job);
      const matrix = jobs[job].strategy?.matrix?.shard ?? [];
      expect(weights.length).toBe(matrix.length);
      expect(matrix).toEqual(weights.map((_, i) => i + 1));
      expect(weights.every((w) => Number.isInteger(w) && w > 0)).toBe(true);
      const command = (jobs[job].steps ?? []).map((st) => st.run ?? "").find((r) => r.includes("playwright test")) ?? "";
      expect(command).toContain(`--shard=\${{ matrix.shard }}/${weights.length}`);
    });
  }
});

describe("the real Playwright shards (listed, nothing is run)", () => {
  for (const { job, project } of PROJECTS) {
    it.concurrent(
      `${project}: every test is in exactly one shard and the shards are even in measured time`,
      async () => {
        const weights = weightsOf(job);
        const all = await listAll(project);
        expect(all.length).toBeGreaterThan(0);
        const shards = await listShards(project, weights);
        expect(partitionProblems(all, shards)).toEqual([]);
        // The slices are exactly what the arithmetic above says (a Playwright upgrade that changes sharding turns this red).
        // A `serial` spec file is one group and moves whole, so a slice may differ from the arithmetic by a few tests.
        const want = sliceSizes(weights, all.length);
        shards.forEach((s, i) => expect(Math.abs(s.length - want[i]), `shard ${i + 1} size ${s.length}, arithmetic ${want[i]}`).toBeLessThanOrEqual(5));
        expect(orderProblems(all, shards)).toEqual([]);
        const times = shards.map((s) => s.reduce((a, t) => a + secondsOf(project, t), 0));
        const suggestion = suggestWeights(project, all, weights.length).join(":");
        expect(
          balanceProblems(times),
          `${project} shard seconds ${times.map((t) => t.toFixed(0)).join(", ")}; weights in ci.yml ${weights.join(":")}; suggested ${suggestion}`,
        ).toEqual([]);
      },
      600_000,
    );
  }
});
