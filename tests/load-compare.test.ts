import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareRuns, measureMachine, orderOf, type Run, type State, table, toolOf } from "../scripts/ops/load/compare";
import type { Check, RawReport } from "../scripts/ops/load/evaluate";

/** YL-092: the rule for "slower", held with made-up figures. It decides nothing about a machine or a commit by itself. */
const LIMITS = { readP95Ms: 500, writeP95Ms: 1_000 };
type Times = { page?: [number, number]; read?: [number, number]; write?: [number, number] };
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((one) => rmSync(one, { recursive: true, force: true })));

function run(round: number, state: State, times: Times = {}, { stopped = null, lag = 10, core = 100, checks = [] }: { stopped?: string | null; lag?: number; core?: number; checks?: Check[] } = {}): Run {
  const figures = Object.fromEntries((["page", "read", "write"] as const).map((kind) => {
    const [p50Ms, p95Ms] = times[kind] ?? { page: [20, 200], read: [20, 200], write: [400, 700] }[kind];
    return [kind, { requests: 200, ok: 200, p50Ms, p95Ms, p99Ms: p95Ms, maxMs: p95Ms, errors: {} }];
  }));
  const raw = { scenario: "mixed", sender: "sendgrid", scale: 1, stopped, figures, machine: { before: { load: 1, freePercent: 90 }, after: { load: 1, freePercent: 90 }, lowestFreePercent: 90, clientLagP99Ms: lag } } as unknown as RawReport;
  return { round, state, reference: { oneCoreMs: core, allCoresMs: core, diskMs: 1 }, load: 1, raw, verdict: { verdict: "passed", checks, why: [] } };
}
/** `news`: what differs in the new state, round by round. */
const rounds = (news: Times[], olds: Times[] = []) => news.flatMap((times, i) => [run(i + 1, "old", olds[i]), run(i + 1, "new", times)]);
const says = (runs: Run[], count = 3) => compareRuns(runs, LIMITS, count);

describe("new against old", () => {
  it("changes the order from round to round", () => {
    expect([1, 2, 3].map(orderOf)).toEqual([["old", "new"], ["new", "old"], ["old", "new"]]);
  });

  it("is not slower with the same figures, with better ones, and with a difference that does not count", () => {
    expect(says(rounds([{}, {}, {}]))).toMatchObject({ outcome: "not slower", why: [] });
    expect(says(rounds([{ write: [200, 400] }, { write: [200, 400] }, { write: [200, 400] }])).outcome).toBe("not slower");
    expect(says(rounds([{ write: [470, 830] }, { write: [470, 830] }, { write: [470, 830] }])).outcome).toBe("not slower"); // 20 % are 80 and 140 ms.
    expect(says(rounds([{ page: [44, 240] }, { page: [44, 240] }, { page: [44, 240] }])).outcome).toBe("not slower"); // Below 25 and 50 ms.
  });

  it("is slower when one figure is, in every round", () => {
    const result = says(rounds([{ write: [400, 860] }, { write: [400, 845] }, { write: [400, 900] }]));
    expect(result).toMatchObject({ outcome: "slower", why: ["write p95: 160 ms more, 140 would count"] });
    expect(result.rows.filter((row) => row.outcome === "slower").map((row) => row.name)).toEqual(["write p95"]);
    expect(says(rounds([{ page: [46, 200] }, { page: [46, 200] }, { page: [46, 200] }]))).toMatchObject({ outcome: "slower" });
    // One round of five may go the other way, one of three may not.
    const behind: Times = { write: [400, 900] };
    const ahead: Times = { write: [400, 650] };
    expect(says(rounds([behind, behind, ahead, behind, behind]), 5).outcome).toBe("slower");
    expect(says(rounds([behind, ahead, behind])).outcome).toBe("machine too slow to judge");
  });

  it("gives one bad moment to the machine, two of three to nobody", () => {
    expect(says(rounds([{}, { write: [400, 1_500] }, {}])).outcome).toBe("not slower");
    const wild = says(rounds([{ read: [20, 900] }, { read: [20, 100] }, { read: [20, 700] }]));
    expect(wild).toMatchObject({ outcome: "machine too slow to judge", why: ["read p95: the rounds do not agree"] });
  });

  it("does not judge on a machine that cannot carry the old state, or that was not the same for both", () => {
    const heavy: Times = { page: [300, 1_100] };
    expect(says(rounds([heavy, heavy, heavy], [heavy, heavy, heavy]))).toMatchObject({ outcome: "machine too slow to judge", why: ["page p95: the old state alone takes over twice the limit here"] });
    const uneven = [1, 2, 3].flatMap((round) => [run(round, "old", {}, { core: 100 }), run(round, "new", {}, { core: 120 })]);
    expect(says(uneven).why).toEqual(["the empty machine was not the same for both states (oneCoreMs: 100 and 120)", "the empty machine was not the same for both states (allCoresMs: 100 and 120)"]);
    // A finding on such a machine is none either.
    expect(says(uneven.map((one) => (one.state === "new" ? run(one.round, "new", { write: [900, 1_900] }, { core: 120 }) : one))).outcome).toBe("machine too slow to judge");
  });

  it("does not judge what is missing, stopped, late or too little", () => {
    const good = rounds([{}, {}, {}]);
    expect(says(good.slice(0, -1)).outcome).toBe("machine too slow to judge");
    expect(says([...good.slice(0, -1), { ...good[5], raw: null, verdict: null }]).why).toContain("round 3, new: no report");
    expect(says([...good.slice(0, -1), run(3, "new", {}, { stopped: "free memory 40 %" })]).why).toContain("round 3, new: stopped, free memory 40 %");
    expect(says([...good.slice(0, -1), run(3, "new", {}, { lag: 51 })]).why).toContain("round 3, new: the tool itself was late");
    const short = run(3, "new");
    short.raw!.scale = 0.2;
    expect(says([...good.slice(0, -1), short])).toMatchObject({ outcome: "machine too slow to judge", why: ["round 3, new: a rehearsal, not the whole scenario"] });
    expect(says(good.slice(0, 4), 2).why).toEqual(["a judgement needs three rounds"]);
    expect(compareRuns(good, {}, 3).why).toEqual(["the scenario has no limit for a time"]);
  });

  it("calls a new state that loses something wrong, also on a bad machine; a time over its limit alone is not", () => {
    const lost: Check = { name: "records found", limit: "110", measured: "109", ok: false };
    const late: Check = { name: "write p95 (ms)", limit: "<= 1000", measured: "1100", ok: false, time: true };
    const [a, b, c, d, e] = rounds([{}, {}, {}]);
    expect(says([a, b, c, d, e, run(3, "new", {}, { checks: [lost], lag: 99 })])).toMatchObject({ outcome: "wrong" });
    expect(says([a, b, c, d, e, run(3, "new", {}, { checks: [late] })]).outcome).toBe("not slower");
    expect(says([a, b, c, d, run(3, "old", {}, { checks: [lost] }), run(3, "new")]).outcome).toBe("machine too slow to judge");
  });

  it("shows the outcome, the machine, every round, the limits that were missed and the figures of the empty machine", () => {
    const runs = [...rounds([{}, {}]), run(3, "old"), run(3, "new", {}, { checks: [{ name: "write p95 (ms)", limit: "<= 1000", measured: "1100", ok: false, time: true }] })];
    const text = table(says(runs), runs, "Made-up processor, 4 cores");
    expect(text).toMatch(/^NEW AGAINST OLD: NOT SLOWER\nmachine: Made-up processor, 4 cores\n/);
    expect(text).toContain("write p95 | 700 700 700 | 700 700 700 | 0 | 140 | not slower");
    expect(text).toContain("3 | new | passed | write p95 (ms) 1100 | 100 | 100 | 1.0 | 1.0");
  });
});

describe("the two checkouts and the machine", () => {
  it("must have the same tool", () => {
    const [a, b] = ["a", "b"].map((name) => {
      const root = mkdtempSync(path.join(tmpdir(), `yl-compare-${name}-`));
      folders.push(root);
      mkdirSync(path.join(root, "scripts/ops"), { recursive: true });
      cpSync(path.resolve(import.meta.dirname, "../scripts/ops/load"), path.join(root, "scripts/ops/load"), { recursive: true });
      return root;
    });
    expect(toolOf(a)).toBe(toolOf(b));
    writeFileSync(path.join(b, "scripts/ops/load/scenarios.ts"), "// another one");
    expect(toolOf(a)).not.toBe(toolOf(b));
  });

  it("gives three figures of the empty machine and leaves no file behind", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "yl-compare-machine-"));
    folders.push(folder);
    const reference = await measureMachine(folder);
    for (const value of Object.values(reference)) expect(value).toBeGreaterThan(0);
    expect(() => rmSync(path.join(folder, "disk-probe"))).toThrow(/ENOENT/);
  }, 60_000);
});
