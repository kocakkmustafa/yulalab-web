import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareRuns, measureMachine, orderOf, type Run, type State, table, toolOf } from "../scripts/ops/load/compare";
import type { Check, RawReport } from "../scripts/ops/load/evaluate";

/** YL-092: the rule for "slower" and "not slower", held with made-up figures. It decides nothing about a machine or a commit by itself. */
const LIMITS = { readP95Ms: 500, writeP95Ms: 1_000 };
type Times = { page?: [number, number]; read?: [number, number]; write?: [number, number] };
type Setting = { stopped?: string | null; lag?: number; core?: number; disk?: number; load?: number; checks?: Check[] };
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((one) => rmSync(one, { recursive: true, force: true })));

function run(round: number, state: State, times: Times = {}, { stopped = null, lag = 10, core = 100, disk = 0.3, load = 1, checks = [] }: Setting = {}): Run {
  const figures = Object.fromEntries((["page", "read", "write"] as const).map((kind) => {
    const [p50Ms, p95Ms] = times[kind] ?? { page: [20, 200], read: [20, 200], write: [400, 700] }[kind];
    return [kind, { requests: 200, ok: 200, p50Ms, p95Ms, p99Ms: p95Ms, maxMs: p95Ms, errors: {} }];
  }));
  const raw = { scenario: "mixed", sender: "sendgrid", scale: 1, stopped, figures, machine: { before: { load: 1, freePercent: 90 }, after: { load: 1, freePercent: 90 }, lowestFreePercent: 90, clientLagP99Ms: lag } } as unknown as RawReport;
  return { round, state, reference: { oneCoreMs: core, allCoresMs: core, diskMs: disk }, load, raw, verdict: { verdict: "passed", checks, why: [] } };
}
/** `news`: what differs in the new state, round by round. */
const rounds = (news: Times[], olds: Times[] = []) => news.flatMap((times, i) => [run(i + 1, "old", olds[i]), run(i + 1, "new", times)]);
/** The same in each of `count` rounds. */
const always = (times: Times, count = 5) => Array.from({ length: count }, () => times);
const says = (runs: Run[], count = Math.max(...runs.map((one) => one.round))) => compareRuns(runs, LIMITS, count);
const writes = (p95s: number[]) => p95s.map((p95): Times => ({ write: [400, p95] }));

describe("new against old", () => {
  it("changes the order from round to round", () => {
    expect([1, 2, 3].map(orderOf)).toEqual([["old", "new"], ["new", "old"], ["old", "new"]]);
  });

  it("is not slower with the same figures, with better ones, and with a difference far below what counts, in five rounds", () => {
    expect(says(rounds(always({})))).toMatchObject({ outcome: "not slower", why: [] });
    expect(says(rounds(always({ write: [200, 400] }))).outcome).toBe("not slower");
    expect(says(rounds(always({ write: [430, 760] }))).outcome).toBe("not slower"); // 80 and 140 ms count, half of it is 40 and 70.
    expect(says(rounds(always({ page: [30, 220] }))).outcome).toBe("not slower"); // 25 and 50 ms count.
  });

  it("is slower when one figure is, in every round", () => {
    const result = says(rounds([{ write: [400, 860] }, { write: [400, 845] }, { write: [400, 900] }]));
    expect(result).toMatchObject({ outcome: "slower", why: ["write p95: 160 ms more, 140 would count"] });
    expect(result.rows.filter((row) => row.outcome === "slower").map((row) => row.name)).toEqual(["write p95"]);
    expect(says(rounds(always({ page: [46, 200] }, 3)))).toMatchObject({ outcome: "slower" });
    // One round of five may go the other way, one of three may not.
    const behind: Times = { write: [400, 900] };
    const ahead: Times = { write: [400, 650] };
    expect(says(rounds([behind, behind, ahead, behind, behind])).outcome).toBe("slower");
    expect(says(rounds([behind, ahead, behind])).outcome).toBe("not decided");
  });

  it("says slower although another figure is open", () => {
    const result = says(rounds([{ write: [600, 900] }, { write: [600, 900], read: [20, 900] }, { write: [600, 900] }]));
    expect(result).toMatchObject({ outcome: "slower", why: ["write p50: 200 ms more, 80 would count", "write p95: 200 ms more, 140 would count"] });
  });

  it("does not decide with fewer than five rounds, however good they look", () => {
    for (const count of [3, 4]) {
      const result = says(rounds(always({}, count)));
      expect(result.outcome).toBe("not decided");
      expect(result.why).toHaveLength(6);
      expect(result.why).toContain(`write p95: ${count} rounds are too few, "not slower" needs 5`);
    }
  });

  it("does not decide when the new state is behind in every round by a little less than what counts", () => {
    const less = "behind again and again, though by less than what counts";
    expect(says(rounds(always({ write: [475, 830] })))).toMatchObject({ outcome: "not decided", why: [`write p50: ${less}`, `write p95: ${less}`] }); // 19 % each time.
  });

  it("does not decide when the rounds of one state lie further apart than what counts", () => {
    const wide = writes([600, 760, 640, 700, 720]);
    expect(says(rounds(wide, wide))).toMatchObject({ outcome: "not decided", why: ["write p95: the rounds of one state lie 160 ms apart"] });
    const calm = writes([640, 760, 640, 700, 720]);
    expect(says(rounds(calm, calm)).outcome).toBe("not slower");
    // The submissions of a real comparison of three rounds that the first rule called "not slower".
    const real = says(rounds(writes([410, 549, 401]), writes([366, 543, 499])));
    expect(real.rows.at(-1)).toMatchObject({ name: "write p95", outcome: "not decided", open: "the rounds of one state lie 177 ms apart" });
  });

  it("gives no bad round to the machine: one is enough to leave it open", () => {
    expect(says(rounds(writes([700, 7_000, 700, 700, 700])))).toMatchObject({ outcome: "not decided", why: ["write p95: behind by more than what counts in 1 of 5 rounds"] });
    expect(says(rounds([{ read: [20, 900] }, { read: [20, 100] }, { read: [20, 700] }])).why).toContain("read p95: behind by more than what counts in 2 of 3 rounds");
  });

  it("does not decide on a machine too slow for the old state: over the limit no \"not slower\", over twice the limit nothing", () => {
    const late: Times = { page: [30, 600] };
    expect(says(rounds(always(late), always(late)))).toMatchObject({ outcome: "not decided", why: ["page p95: the machine is too slow, the old state alone misses the limit here"] });
    expect(says(rounds(always({ page: [30, 900] }), always(late))).outcome).toBe("slower");
    const heavy: Times = { page: [300, 1_100] };
    expect(says(rounds(always({ page: [300, 3_000] }), always(heavy)))).toMatchObject({ outcome: "not decided", why: ["page p95: the old state alone takes over twice the limit here"] });
  });

  it("does not decide when the machine was not the same for both, or not quiet, be it in one round", () => {
    const third = (setting: Setting) => says(rounds(always({})).map((one) => (one.round === 3 && one.state === "new" ? run(3, "new", {}, setting) : one)));
    const apart = "round 3: the empty machine was not the same for both states";
    expect(third({ core: 116 }).why).toEqual([`${apart} (oneCoreMs: 100.0 and 116.0)`, `${apart} (allCoresMs: 100.0 and 116.0)`]);
    expect(third({ core: 84 }).outcome).toBe("not decided");
    expect(third({ core: 114 }).outcome).toBe("not slower");
    expect(third({ disk: 2 }).why).toEqual([`${apart} (diskMs: 0.3 and 2.0)`]);
    expect(third({ disk: 0.6 }).outcome).toBe("not slower");
    expect(third({ load: 2 }).why).toEqual(["round 3, new: the computer was not quiet before it (load 2.0)"]);
    // A finding on such a machine is none either.
    expect(says(rounds(always({ write: [900, 1_900] })).map((one) => ({ ...one, load: 3 }))).outcome).toBe("not decided");
  });

  it("does not judge what is missing, stopped, late or too little", () => {
    const good = rounds(always({}));
    const last = (one: Run) => says([...good.slice(0, -1), one]);
    expect(says(good.slice(0, -1), 5)).toMatchObject({ outcome: "not decided", why: expect.arrayContaining(["the new state has not one run in each of 5 rounds"]) });
    expect(last({ ...good[9], raw: null, verdict: null }).why).toContain("round 5, new: no report");
    expect(last(run(5, "new", {}, { stopped: "free memory 40 %" })).why).toEqual(["round 5, new: stopped, free memory 40 %"]);
    expect(last(run(5, "new", {}, { lag: 51 })).why).toEqual(["round 5, new: the tool itself was late"]);
    const short = run(5, "new");
    short.raw!.scale = 0.2;
    expect(last(short)).toMatchObject({ outcome: "not decided", why: ["round 5, new: a rehearsal, not the whole scenario"] });
    expect(says(good.slice(0, 4)).why).toEqual(["a judgement needs three rounds"]);
    expect(compareRuns(good, {}, 5).why).toEqual(["the scenario has no limit for a time"]);
  });

  it("calls a new state that loses something wrong, also on a bad machine; a time over its limit alone is not", () => {
    const lost: Check = { name: "records found", limit: "110", measured: "109", ok: false };
    const late: Check = { name: "write p95 (ms)", limit: "<= 1000", measured: "1100", ok: false, time: true };
    const good = rounds(always({}));
    expect(says([...good.slice(0, -1), run(5, "new", {}, { checks: [lost], lag: 99 })])).toMatchObject({ outcome: "wrong" });
    expect(says([...good.slice(0, -1), run(5, "new", {}, { checks: [late] })]).outcome).toBe("not slower");
    expect(says([...good.slice(0, 8), run(5, "old", {}, { checks: [lost] }), run(5, "new")]).outcome).toBe("not decided");
  });

  it("shows the outcome, the machine, every round, the limits that were missed and the figures of the empty machine", () => {
    const runs = [...rounds(always({}, 4)), run(5, "old"), run(5, "new", {}, { checks: [{ name: "write p95 (ms)", limit: "<= 1000", measured: "1100", ok: false, time: true }] })];
    const text = table(says(runs), runs, "Made-up processor, 4 cores");
    expect(text).toMatch(/^NEW AGAINST OLD: NOT SLOWER\nmachine: Made-up processor, 4 cores\n/);
    expect(text).toContain("write p95 | 700 700 700 700 700 | 700 700 700 700 700 | 0 | 140 | not slower\n");
    expect(text).toContain("5 | new | passed | write p95 (ms) 1100 | 100 | 100 | 0.3 | 1.0");
    const few = rounds(always({}, 3));
    expect(table(says(few), few, "x")).toContain('write p95 | 700 700 700 | 700 700 700 | 0 | 140 | not decided: 3 rounds are too few, "not slower" needs 5\n');
  });

  it("judges the runs of an earlier comparison again, and is green only for not slower", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "yl-compare-again-"));
    folders.push(folder);
    const file = path.join(folder, "mixed-compared.json");
    const again = (scenario: string, runs: Run[], ...more: string[]) => {
      writeFileSync(file, JSON.stringify({ machine: "Made-up processor", outcome: "not slower", runs }));
      const done = spawnSync(process.execPath, ["--import", "tsx", "scripts/ops/load/compare.ts", scenario, "--again", file, ...more], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" });
      return { status: done.status, first: `${done.stdout}${done.stderr}`.split("\n")[0] };
    };
    expect(again("mixed", rounds(always({})))).toEqual({ status: 0, first: "NEW AGAINST OLD: NOT SLOWER" });
    expect(again("mixed", rounds(always({}, 3)))).toEqual({ status: 1, first: "NEW AGAINST OLD: NOT DECIDED" });
    expect(again("showcase", rounds(always({})))).toEqual({ status: 1, first: "these runs are of another scenario" });
    expect(again("mixed", rounds(always({})), "--old", folder)).toMatchObject({ status: 1, first: expect.stringMatching(/^usage:/) });
  }, 60_000);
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
