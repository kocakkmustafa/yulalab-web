import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ASK, codeSwitches, CONDITIONS, GATES, jobNames, readAcceptance, readExceptions, readGates, readItems, reasonsLeftBehind, verdict } from "../scripts/ops/last-reading.mjs";

/* YL-084: the reading list says "ok" only for what it was shown and found good. Not given is "NOT READ", everything else is open. */

const root = path.resolve(import.meta.dirname, "..");
const C = "c".repeat(40);
const states = (points: { state: string }[]) => points.map((p) => p.state);

describe("gates", () => {
  const expected = [{ workflow: "CI", name: "build", blocks: true }];
  const job = (more = {}) => ({ workflow: "CI", name: "build", run: 5, attempt: 1, commit: C, status: "completed", conclusion: "success", ...more });
  const read = (jobs: unknown[], more = {}) => readGates(expected, { commit: C, required: ["build"], jobs, ...more }, C);

  it("green, and in which attempt", () => {
    expect(read([job({ conclusion: "failure" }), job({ attempt: 2 })])[0]).toEqual({ state: "ok", text: "CI › build: success in attempt 2 of run 5, before: failure" });
  });

  it.each([
    ["the newest attempt is red", [job(), job({ attempt: 2, conclusion: "failure" })]],
    ["the newest run is red", [job(), job({ run: 6, conclusion: "failure" })]],
    ["it still runs", [job({ status: "in_progress", conclusion: null })]],
    ["it was skipped", [job({ conclusion: "skipped" })]],
    ["it was cancelled", [job({ conclusion: "cancelled" })]],
  ])("open when %s", (_name, jobs) => {
    expect(states(read(jobs))[0]).toBe("OPEN");
  });

  it("not read without a file, without a run of this commit, or from another workflow of that name", () => {
    expect(states(readGates(expected, null, C))).toEqual(["NOT READ"]);
    for (const jobs of [[], [job({ commit: "d".repeat(40) })], [job({ workflow: "Other" })]]) expect(states(read(jobs))[0]).toBe("NOT READ");
  });

  it("a file about another commit counts for nothing", () => {
    expect(states(read([job()], { commit: "d".repeat(40) }))).toEqual(["OPEN"]);
    expect(states(readGates(expected, { commit: C }, C))).toEqual(["OPEN"]);
  });

  it("a required check that no job makes is open, and unknown required checks are not read", () => {
    expect(states(read([job()], { required: ["build", "gone"] }))).toEqual(["ok", "ok", "OPEN"]);
    for (const required of [undefined, []]) expect(states(read([job()], { required }))).toEqual(["ok", "NOT READ"]);
  });

  it("knows every job and shard of the two workflows, and leaves out what only a pull request starts", () => {
    const names = GATES.flatMap((f) => jobNames(readFileSync(path.join(root, ".github/workflows", f), "utf8"))).map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(["lint, typecheck, unit, Next build, localhost e2e, raw audit", "Production-mode localhost e2e shard 4/4", "Clean output first", "Clean output second", "The two outputs are the same"]));
    expect(names.join("\n")).not.toContain("${{");
    const made = jobNames(`name: W\njobs:\n  a:\n    strategy: { matrix: { n: [1, 2] } }\n  b:\n    name: B \${{ matrix.x }}\n    strategy: { matrix: { include: [{ x: p }, { x: q }] } }\n  c:\n    if: github.event_name == 'pull_request'\n  d:\n    continue-on-error: true\n`);
    expect(made.map((j) => [j.name, j.blocks])).toEqual([["a (1)", true], ["a (2)", true], ["B p", true], ["B q", true], ["d", false]]);
  });
});

describe("conditions", () => {
  it("a task is closed only with an empty open column", () => {
    const table = "| Item | Repo | Open | Blocked | Remaining | Updated |\n|---|---|---|---|---|---|\n| YL-001 | s | - | - | - | 2026-12-22 |\n| YL-002 | s | CODE | - | x | 2026-12-23 |";
    expect(states(readItems(table, ["YL-001", "YL-002", "YL-003"]))).toEqual(["ok", "OPEN", "NOT READ"]);
    expect(states(readItems(null))).toEqual(["NOT READ"]);
    expect(states(readItems(`${table}\n| YL-002 | s | - | - | - | 2026-12-23 |`, ["YL-002"]))).toEqual(["OPEN"]);
    expect(CONDITIONS).toHaveLength(10);
  });

  const table = (...rows: string[]) => `State of this table: written 2026-12-16 against \`main\` \`ccccccc\` (x)\n## How\n| Row | Threshold | Status |\n| a | b | open |\n## 1. Scope\n| Row | Threshold | Status |\n|---|---|---|\n${rows.map((r) => `| r | t | ${r} |`).join("\n")}`;

  const at = (hash: string) => C.startsWith(hash);
  it.each([
    ["met (job `x`)", null], ["not applicable", null], ["after switch: WEB-007", "later"], ["after signature: YL-084", "later"],
    ["after switch; open: P0", "OPEN"], ["met; gap left: WEB-1", "OPEN"], ["met (not verified here)", "OPEN"], ["`x|y` | open", "OPEN"],
    ["met, except one thing", "OPEN"], ["met for A; B: open: WEB-1", "OPEN"], ["met; live run waits for founder: data", "OPEN"], ["met, not verified here", "OPEN"],
    ["in the code", "OPEN"], ["not verified", "OPEN"], ["", "OPEN"], ["metal", "OPEN"],
  ])("acceptance row %j: %s", (status, state) => {
    expect(states(readAcceptance(table(status), at))).toEqual(["ok", ...(state ? [state] : [])]);
  });

  it("met rows that were read at another commit are open, and so is a table that cannot be read", () => {
    expect(states(readAcceptance(table("met"), () => false))).toEqual(["OPEN"]);
    expect(states(readAcceptance("nothing", at))).toEqual(["OPEN"]);
    const real = readAcceptance(readFileSync(path.join(root, "docs/operations/acceptance-2.0.md"), "utf8"), at);
    expect(real.length).toBeGreaterThan(10);
    expect(states(readAcceptance("## 1. A\n| a | t | met |\n| b | t | open", at))).toEqual(["OPEN", "OPEN"]);
    expect(real.filter((p) => p.text.includes("could not be read"))).toEqual([]);
  });
});

it("an exception ends after its last day, and one without a date is open", () => {
  const list = ["2026-12-22", "2026-12-23", undefined, "soon"].map((reviewBy, i) => ({ id: `E${i}`, subject: "s", reviewBy }));
  expect(states(readExceptions(list, "2026-12-23"))).toEqual(["OPEN", "ok", "OPEN", "OPEN"]);
  expect(states(readExceptions([], "2026-12-23"))).toEqual(["OPEN"]);
});

it("a receipt whose hash was renewed after its reason is found; the newest change of the hash counts", () => {
  const part = (file: string, ...lines: string[]) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, ...lines];
  const [hash, reason] = ['+  "candidateSha256": "x",', '+  "reason": "y"'];
  const log = ["commit:new", ...part("a", hash), ...part("b", hash, reason), ...part("c", reason), "commit:old", ...part("a", hash, reason), ...part("b", hash), ...part("c", hash)].join("\n");
  expect([...reasonsLeftBehind(log)]).toEqual([["a", "new"]]);
});

it("reads the switches that lie in the code", () => {
  expect(codeSwitches({ "a.ts": "export const A_LIVE = false;\nexport const B_ON: boolean = true;\nexport const n = true;\nconst C_X = true;" })).toEqual(["A_LIVE = false (a.ts:1)", "B_ON = true (a.ts:2)"]);
});

describe("the answer", () => {
  const parts = (...s: string[]) => [{ title: "t", points: s.map((state) => ({ state, text: "x" })) }];
  it("is good only when nothing is open and nothing unread, and names a rehearsal", () => {
    expect(verdict(parts("ok", "later"), true)).toEqual({ green: true, line: "CANDIDATE · NOTHING OPEN, ALL READ · 1 only later, after the signature or the move" });
    expect(verdict(parts("ok", "NOT READ"), true).green).toBe(false);
    expect(verdict(parts("ok", "OPEN"), false)).toEqual({ green: false, line: "REHEARSAL, not the candidate · NOT READY · 1 open, 0 not read" });
  });

  it("the command asks GitHub nothing itself: it prints what to run, about one commit", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(root, "scripts/ops/last-reading.mjs"), ...args], { encoding: "utf8" });
    expect(run("ask", C)).toMatchObject({ status: 0, stdout: `${ASK(C)}\n` });
    expect(ASK(C)).not.toMatch(/--method|-X |POST|PUT|DELETE/);
    for (const args of [[], ["read"], ["read", "main"], ["ask", C, "x"], ["read", C, "--github", "/none"], ["read", C, "--green"]]) expect(run(...args).status, args.join(" ")).toBe(2);
    expect(readFileSync(path.join(root, "scripts/ops/last-reading.mjs"), "utf8")).not.toMatch(/fetch\(|https?:\/\/|execFileSync\("gh"/);
  }, 60_000);
});
