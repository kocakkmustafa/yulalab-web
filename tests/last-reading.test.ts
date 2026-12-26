import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkCandidate } from "../scripts/ops/cut-over-check.mjs";
import { FIRST_MOVE_NOT_ASKED } from "../scripts/ops/cut-over-list.mjs";
import { ASK, codeSwitches, CONDITIONS, FIRST_MOVE_PARTS, FIRST_MOVE_ROWS, GATES, jobNames, mergedHead, NAMED_OPEN, onlyTableSince, readAcceptance, readExceptions, readGates, readItems, readKey, readNamed, readReceipts, readSwitches, reasonsLeftBehind, ROWS, verdict } from "../scripts/ops/last-reading.mjs";

/* YL-084: the reading list says "ok" only for what it was shown and found good. Not given is "NOT READ", everything else is open. */

const root = path.resolve(import.meta.dirname, "..");
const C = "c".repeat(40);
const states = (points: { state: string }[]) => points.map((p) => p.state);

describe("gates", () => {
  const expected = [{ workflow: "CI", name: "build", blocks: true }];
  const job = (more = {}) => ({ workflow: "CI", name: "build", run: 5, attempt: 1, commit: C, status: "completed", conclusion: "success", ...more });
  type Job = ReturnType<typeof job>;
  const read = (jobs: Job[], more = {}) => readGates(expected, { commit: C, required: ["build"], runs: jobs.map((j) => ({ id: j.run, workflow: j.workflow, commit: j.commit, status: "completed" })), jobs, ...more }, C);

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

  it("an older green run does not cover a newer one that has not this job, or no job at all", () => {
    expect(read([job(), job({ run: 6, name: "other" })])[0]).toEqual({ state: "OPEN", text: "CI › build: not in the newest run (6)" });
    expect(states(read([job()], { runs: [5, 7].map((id) => ({ id, workflow: "CI", commit: C, status: "completed" })) }))[0]).toBe("OPEN");
    // Run again and not yet under way: the green jobs of the attempt before do not answer for it.
    for (const status of ["queued", "in_progress", undefined]) expect(read([job()], { runs: [{ id: 5, workflow: "CI", commit: C, status }] })[0]).toEqual({ state: "OPEN", text: `CI › build: the newest run (5) is ${status}` });
    expect(states(read([job()], { runs: undefined }))).toEqual(["OPEN"]);
  });

  it("a file about another commit counts for nothing", () => {
    expect(states(read([job()], { commit: "d".repeat(40) }))).toEqual(["OPEN"]);
    expect(states(readGates(expected, { commit: C }, C))).toEqual(["OPEN"]);
  });

  it("a required check that no job makes is open, and unknown required checks are not read", () => {
    expect(states(read([job()], { required: ["build", "gone"] }))).toEqual(["ok", "ok", "OPEN"]);
    for (const required of [undefined, []]) expect(states(read([job()], { required }))).toEqual(["ok", "NOT READ"]);
  });

  const LONG = "Production mode work: lint, typecheck, Next build, raw audit (unit tests run in the job `unit`, e2e in production-e2e shards)";
  const CUT = "Production mode work: lint, typecheck, Next build, raw audit (unit tests run in the job `unit`, e..."; // GitHub's answer, 2026-12-23
  it("a name GitHub cut counts for the one job of the workflow that begins that way", () => {
    const at = (names: string[], got: string, workflow = "CI") => states(readGates(names.map((name) => ({ workflow, name, blocks: true })), { commit: C, required: ["x"], runs: [{ id: 5, workflow, commit: C, status: "completed" }], jobs: [job({ workflow, name: got })] }, C)).slice(0, names.length);
    expect(jobNames(readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8")).map((j) => j.name)).toContain(LONG);
    expect(at([LONG, "other"], CUT)).toEqual(["ok", "OPEN"]);
    expect(at([LONG, `${LONG} two`], CUT)).toEqual(["OPEN", "OPEN"]); // two begin that way
    expect(at([LONG], CUT.slice(0, -3))).toEqual(["OPEN"]); // cut, but does not say so
    expect(at([LONG], CUT.replace("raw", "new"))).toEqual(["OPEN"]);
    expect(at([LONG], "Production...")).toEqual(["OPEN"]); // GitHub cuts at 100, not here
    expect(at(["build"], "...")).toEqual(["OPEN"]);
  });

  it("the check of the pull request is read at the head that was merged, never left out", () => {
    const [H, name] = ["d".repeat(40), "Deploy kapısı ([skip netlify] ya da release:)"];
    const gate = jobNames(readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8")).filter((j) => j.onPullRequest);
    expect(gate.map((j) => j.name)).toEqual([name]);
    const runs = [{ id: 5, workflow: "CI", commit: C, status: "completed" }, { id: 4, workflow: "CI", commit: H, status: "completed" }];
    const onMain = job({ name, conclusion: "skipped" });
    const at = (jobs: unknown[], merged: string | null = H, more = {}) => readGates(gate, { commit: C, required: [name], runs, jobs, ...more }, C, merged);
    const good = at([onMain, job({ name, run: 4, commit: H })]);
    expect(states(good)).toEqual(["ok", "ok"]);
    expect(good[0].text).toBe(`CI › ${name} (runs only on a pull request; read at the merged head dddddddd): success in attempt 1 of run 4`);
    expect(states(at([onMain, job({ name, run: 4, commit: H, conclusion: "failure" })]))[0]).toBe("OPEN");
    expect(states(at([onMain]))[0]).toBe("OPEN");
    expect(states(at([onMain], H, { runs: runs.slice(0, 1) }))[0]).toBe("NOT READ");
    // On main without a merge nobody showed it; at the head of a pull request its own run does.
    expect(states(at([onMain], null))[0]).toBe("OPEN");
    expect(states(at([job({ name })], null))[0]).toBe("ok");
    // A green run at the merged head answers for nothing but this check.
    expect(states(readGates(expected, { commit: C, required: ["build"], runs, jobs: [job({ run: 4, commit: H })] }, C, H))[0]).toBe("OPEN");
  });

  it("the merged head is the second parent of a merge on main, and nothing else", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "yula-merged-"));
    try {
      const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" }).stdout.trim();
      const commit = (m: string) => (git("commit", "-q", "--allow-empty", "-m", m), git("rev-parse", "HEAD"));
      git("init", "-q", "-b", "main");
      const first = commit("one");
      git("switch", "-q", "-c", "work");
      const head = commit("work");
      git("switch", "-q", "main");
      commit("two");
      git("merge", "-q", "--no-ff", "-m", "merge", "work");
      const merge = git("rev-parse", "HEAD");
      expect(mergedHead(dir, merge)).toBe(null); // not known as main
      git("update-ref", "refs/remotes/origin/main", merge);
      expect([merge, first, head, C].map((c) => mergedHead(dir, c))).toEqual([head, null, null, null]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("knows every job and shard of the two workflows, and which of them only a pull request starts", () => {
    const names = GATES.flatMap((f) => jobNames(readFileSync(path.join(root, ".github/workflows", f), "utf8"))).map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(["lint, typecheck, unit, Next build, localhost e2e, raw audit", "Production-mode localhost e2e shard 4/4", "Clean output first", "Clean output second", "The two outputs are the same"]));
    expect(names.join("\n")).not.toContain("${{");
    // Every job of ci.yml runs on both events but the one that reads the title of a pull request. One step reads GITHUB_EVENT_NAME, only to compare the commit on a push.
    for (const f of GATES) expect(readFileSync(path.join(root, ".github/workflows", f), "utf8").match(/github\.event_name|github\.ref\b/g) ?? []).toHaveLength(f === "ci.yml" ? 1 : 0);
    const only = (text: string) => jobNames(`name: W\njobs:\n  a:\n    if: ${text}\n`).filter((j) => !j.onPullRequest).length;
    expect(only("github.event_name == 'pull_request' || github.event_name == 'push'")).toBe(1);
    expect(only("${{ github.event_name == 'pull_request' }}")).toBe(0);
    expect(only("github.event_name == 'pull_request' && x || y")).toBe(1);
    const ci = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
    const ids = [...ci.slice(ci.indexOf("\njobs:")).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);
    const found = (pr: boolean) => ids.filter((id) => jobNames(ci).some((j) => j.id === id && j.onPullRequest === pr));
    expect(ids.length).toBeGreaterThan(10);
    expect(found(true)).toEqual(["deploy-gate"]);
    expect(found(false)).toEqual(ids.filter((id) => id !== "deploy-gate"));
    const made = jobNames(`name: W\njobs:\n  a:\n    strategy: { matrix: { n: [1, 2] } }\n  b:\n    name: B \${{ matrix.x }}\n    strategy: { matrix: { include: [{ x: p }, { x: q }] } }\n  c:\n    if: github.event_name == 'pull_request'\n  d:\n    continue-on-error: true\n`);
    const matrix = (text: string) => jobNames(`name: W\njobs:\n  a:\n    strategy: { matrix: ${text} }\n`).length;
    expect(matrix("{ n: [1, 2], include: [{ n: 1, x: y }, { z: 1 }] }")).toBe(2);
    for (const text of ["{ n: [1], include: [{ n: 2 }] }", "{ n: [1, 2], exclude: [{ n: 2 }] }"]) expect(() => matrix(text), text).toThrow(/not known here/);
    expect(made.map((j) => [j.name, j.blocks])).toEqual([["a (1)", true], ["a (2)", true], ["B p", true], ["B q", true], ["c", true], ["d", false]]);
  });
});

describe("conditions", () => {
  it("a task is closed only with an empty open column", () => {
    const table = "| Item | Repo | Open | Blocked by | Remaining | Updated |\n|---|---|---|---|---|---|\n| YL-001 | s | - | - | - | 2026-12-22 |\n| YL-002 | s | CODE | - | x | 2026-12-23 |";
    expect(states(readItems(table, ["YL-001", "YL-002", "YL-003"]))).toEqual(["ok", "OPEN", "NOT READ"]);
    expect(states(readItems(null))).toEqual(["NOT READ"]);
    expect(states(readItems(`${table}\n| YL-002 | s | - | - | - | 2026-12-23 |`, ["YL-002"]))).toEqual(["OPEN"]);
    expect(states(readItems(table.replace("| Open | Blocked by |", "| Blocked by | Open |"), ["YL-001"]))).toEqual(["OPEN"]);
    expect(CONDITIONS).toHaveLength(10);
  });

  it("the tasks named on the last page are always shown, each by its name, and only they may be open there", () => {
    const row = (id: string, open: string) => `| ${id} | s | ${open} | - | x | 2026-12-24 |`;
    const items = (...rows: string[]) => ["| Item | Repo | Open | Blocked by | Remaining | Updated |", "|---|---|---|---|---|---|", ...rows].join("\n");
    expect(NAMED_OPEN).toEqual(["YL-095", "YL-096", "YL-097", "YL-103", "YL-109"]);
    // None of them is a condition of the candidate as well: one word would then cover the other.
    expect(NAMED_OPEN.filter((id) => CONDITIONS.includes(id))).toEqual([]);
    const all = readNamed(items(...NAMED_OPEN.map((id) => row(id, "LIVE")), row("YL-050", "LIVE")));
    expect(all.map((p) => [p.state, p.text.slice(0, 6)])).toEqual(NAMED_OPEN.map((id) => ["later", id]));
    expect(all.every((p) => p.text.endsWith("NAMED ON THE LAST PAGE AS OPEN"))).toBe(true);
    // Closed, gone, twice, not given, another form of the table: said, never passed over.
    const mixed = readNamed(items(row("YL-095", "-"), row("YL-097", "LIVE"), row("YL-097", "-"), row("YL-103", "LIVE"), row("YL-109", "LIVE")));
    expect(states(mixed)).toEqual(["ok", "NOT READ", "OPEN", "later", "later"]);
    expect(mixed[0].text).toContain("closed, so it leaves the last page");
    expect(readNamed(null).map((p) => [p.state, p.text.slice(0, 6)])).toEqual(NAMED_OPEN.map((id) => ["NOT READ", id]));
    expect(states(readNamed("| other | table |"))).toEqual(["OPEN"]);
  });

  const table = (...rows: string[]) => `State of this table: written 2026-12-16 against \`main\` \`ccccccc\` (x)\n## How\nA row is \`met | open\`.\n## 1. Scope\n| Row | Threshold | Status |\n|---|---|---|\n${rows.map((r) => `| r | t | ${r} |`).join("\n")}`;

  const at = (hash: string) => C.startsWith(hash);
  it.each([
    ["met", "ok"], ["met (job `x`)", "ok"], ["not applicable", "ok"], ["not required", "ok"], ["met (job \"Zero failed, flaky or skipped\", merged #331)", "ok"], ["after switch: WEB-007", "later"], ["after signature: YL-084", "later"],
    ["after switch; open: P0", "OPEN"], ["met; gap left: WEB-1", "OPEN"], ["met (A); one form fails (WEB-1)", "OPEN"], ["met (`src/app/(site)/x`)", "ok"], ["met (not verified here)", "OPEN"], ["`x|y` | open", "OPEN"],
    ["met, except one thing", "OPEN"], ["met for A; B: open: WEB-1", "OPEN"], ["met; live run waits for founder: data", "OPEN"], ["met, not verified here", "OPEN"],
    ["met (Open: P0 WEB-1)", "OPEN"], ["met (still fails on iOS)", "OPEN"], ["met (not met on iOS)", "OPEN"], ["after switch (H1)", "later"], ["after switch; not met today: P0", "OPEN"], ["after switch, one part today", "OPEN"], ["after switch: Open: P0", "OPEN"],
    ...["fails on iOS", "partly", "pending", "waits for the founder", "blocked by WEB-1", "unverified", "unmet on iOS", "2 of 3", "one missing"].map((t): [string, string] => [`met (${t})`, "OPEN"]),
    ["not applicable (yet)", "OPEN"], ["after switch: fails today", "OPEN"], ["after signature: P0 blocked", "OPEN"],
    ["met ()", "OPEN"], ["met (never ran)", "OPEN"], ["met (skipped in CI)", "OPEN"], ["met (evidence: none)", "OPEN"],
    ["in the code", "OPEN"], ["not verified", "OPEN"], ["", "OPEN"], ["metal", "OPEN"],
  ])("acceptance row %j: %s", (status, state) => {
    expect(states(readAcceptance(table(status), at))).toEqual(["ok", state]);
    // A row that counts as met is shown with all its evidence.
    if (state === "ok") expect(readAcceptance(table(status), at)[1].text).toBe(`1. Scope › r: ${status}`);
  });

  it("met rows that were read at another commit are open, and so is a table that cannot be read", () => {
    expect(states(readAcceptance(table("met"), () => false))).toEqual(["OPEN", "ok"]);
    expect(states(readAcceptance("nothing", at))).toEqual(["OPEN"]);
    const real = readAcceptance(readFileSync(path.join(root, "docs/operations/acceptance-2.0.md"), "utf8"), at);
    expect(real).toHaveLength(ROWS + 1);
    // A row that was taken out shows.
    expect(readAcceptance(table("met"), at, 2)[1]).toEqual({ state: "OPEN", text: "acceptance table: 1 rows, 2 expected" });
    expect(states(readAcceptance(table("met", "met"), at, 2))).toEqual(["ok", "ok", "ok"]);
    expect(states(readAcceptance("## 1. A\n| a | t | met |\n| b | t | open", at))).toEqual(["OPEN", "ok", "OPEN"]);
    expect(real.filter((p) => /could not be read|outside the numbered/.test(p.text))).toEqual([]);
    // A row that is no row of a numbered part, or lacks its first bar, is never passed over.
    expect(states(readAcceptance("## 1. A\n| a | t | met |\nb | t | open", at))).toEqual(["OPEN", "ok", "OPEN"]);
    expect(states(readAcceptance("## 1. A\n| a | t | met |\n## 2 Code\n| b | t | open |", at))).toEqual(["OPEN", "ok", "OPEN"]);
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

describe("in a made-up repository", () => {
  const made: string[] = [];
  afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const repo = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "yl084-read-"));
    made.push(dir);
    const git = (...args: string[]) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) as NodeJS.ProcessEnv;
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=always", ...args], { cwd: dir, env, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const commit = (files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); }
      git("add", "-A");
      git("commit", "-q", "-m", "x");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    return { dir, git, commit };
  };
  const receipt = (file: string, text: string, reason: string) => ({ [`.github/ci/reviewed/p-${file}.json`]: `${JSON.stringify({ path: file, candidateSha256: createHash("sha256").update(text).digest("hex"), reason }, null, 2)}\n` });

  it("finds a receipt older than its file and one with an old reason; without history that second question is not read", () => {
    const { dir, git, commit } = repo();
    commit({ a: "1", b: "1", c: "1", ...receipt("a", "1", "ra"), ...receipt("b", "1", "rb"), ...receipt("c", "1", "rc") });
    expect(states(readReceipts(dir))).toEqual(["ok"]);
    commit({ a: "2", b: "2", c: "2", ...receipt("b", "2", "rb"), ...receipt("c", "2", "rc, new") });
    expect(readReceipts(dir).map((p) => [p.state, p.text.split(":")[0]])).toEqual([["ok", "1 of 3 receipts are as new as their file"], ["OPEN", "a"], ["OPEN", "b"]]);
    commit({ ...receipt("b", "2", "rb, now about the change") });
    expect(states(readReceipts(dir))).toEqual(["ok", "OPEN"]);
    git("clone", "-q", "--depth", "1", `file://${dir}`, "shallow");
    expect(states(readReceipts(path.join(dir, "shallow")))).toEqual(["ok", "OPEN", "NOT READ"]);
  });

  it("the table speaks for a later commit only when nothing but the table, receipts and the pin changed, and only forward", () => {
    const { dir, commit } = repo();
    const first = commit({ a: "1" });
    const table = commit({ "docs/operations/acceptance-2.0.md": "x", ".github/ci/tree-pin.txt": "x", ...receipt("t", "x", "r") });
    expect(onlyTableSince(dir, first.slice(0, 8), table)).toBe(true);
    expect(onlyTableSince(dir, table, first)).toBe(false);
    expect(onlyTableSince(dir, "0".repeat(40), table)).toBe(false);
    expect(onlyTableSince(dir, first, commit({ a: "2" }))).toBe(false);
  });
});

it("shows everything that is red in the check of the day, with or without a sheet, and says when the panels were not read", () => {
  for (const sheet of [null, "{}"]) {
    const { red } = checkCandidate(root, sheet, { build: false, commit: C });
    const points = readSwitches(root, sheet, C);
    const open = points.filter((p) => p.state === "OPEN" && !p.text.startsWith("signing key"));
    expect(open).toHaveLength(red.length);
    expect(points.some((p) => p.state === "later" && p.text.includes("panels were not read"))).toBe(sheet === null);
    expect(points.some((p) => /^code PRIVACY_NOTICE_LIVE = (true|false) \(/.test(p.text))).toBe(true);
    expect(points.filter((p) => p.text.startsWith("signing key"))).toHaveLength(1);
  }
}, 60_000);

it("the signing key is open until exactly one is named in the known form", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yula-key-"));
  try {
    const file = path.join(dir, "signers.txt");
    const line = 'yula-lab-release namespaces="yulalab-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + "A".repeat(43);
    for (const [text, state] of [["# no key\n", "OPEN"], ["a key\n", "OPEN"], [`${line}\n`, "ok"], [`${line}\n${line}\n`, "OPEN"]]) {
      writeFileSync(file, text);
      expect(readKey(file).state, text).toBe(state);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("reads the switches that lie in the code", () => {
  expect(codeSwitches({ "a.ts": "export const A_LIVE = false;\nexport const B_ON: boolean = true;\nexport const n = true;\nconst C_X = true;" })).toEqual(["A_LIVE = false (a.ts:1)", "B_ON = true (a.ts:2)"]);
});

describe("the first move", () => {
  const C40 = "c".repeat(40);
  const doc = readFileSync(path.join(root, "docs/operations/acceptance-2.0.md"), "utf8");
  const titles = (points: { text: string }[]) => points.map((p) => p.text.split(" › ")[1]?.split(": ")[0]).filter(Boolean);

  it("leaves out only the named rows, each with its reason, and asks every other one as before", () => {
    const [full, first] = [readAcceptance(doc, () => true, ROWS), readAcceptance(doc, () => true, ROWS, FIRST_MOVE_ROWS)];
    expect(first).toHaveLength(full.length);
    const changed = first.filter((p, i) => p.text !== full[i].text || p.state !== full[i].state);
    expect(changed.every((p) => p.state === "not asked")).toBe(true);
    expect(titles(changed).every((t) => Object.keys(FIRST_MOVE_ROWS).some((name) => name.startsWith(t)))).toBe(true);
    for (const [name, reason] of Object.entries(FIRST_MOVE_ROWS)) {
      expect(reason.length, name).toBeGreaterThan(20);
      expect(first.some((p) => p.text.includes(` › ${name}: ${p.state === "not asked" ? reason : "met"}`)), name).toBe(true);
    }
    // What this version needs like the other one is not on the list.
    for (const kept of ["3D opening (W8)", "Browser e2e, production mode", "Real-device checks (iOS Safari, Android Chrome, text zoom)", "Known vulnerabilities in the lockfile", "Response headers (CSP, HSTS, etc.)", "Rollback", "Cloudflare static preview", "14 languages, no missing keys, RTL", "1,000 concurrent users, API p95 500 ms read / 1 s write"]) {
      expect(Object.keys(FIRST_MOVE_ROWS), kept).not.toContain(kept);
      expect(doc).toContain(`| ${kept} |`);
    }
  });

  it("a row with only a closed part left is left out by its own words alone", () => {
    const [[name, { words, why }], ...others] = Object.entries(FIRST_MOVE_PARTS);
    expect([name, others]).toEqual(["1,000 concurrent users, API p95 500 ms read / 1 s write", []]);
    const table = (status: string, title = name) => `State of this table: written 2026-12-16 against \`main\` \`ccccccc\` (x)\n## 6. Scale\n| ${title} | t | ${status} |`;
    const read = (status: string, title = name) => readAcceptance(table(status, title), () => true, 1, {}, FIRST_MOVE_PARTS);
    expect(read(`${words}x)`)[1]).toEqual({ state: "not asked", text: `6. Scale › ${name}: ${why}. In the table: ${words}x)` });
    for (const other of ["open: YL-039", "open: YL-039 (open for the forms and the mail run only)", `also ${words}x)`, "open for the forms only: YL-039 (x)", `${words}a P1: pages fail)`]) expect(read(other)[1].state, other).toBe("OPEN");
    expect(read("met (x)")[1].state).toBe("ok");
    // The full version asks for all of it, and a row that lost its name is missed.
    expect(readAcceptance(table(`${words}x)`), () => true, 1)[1].state).toBe("OPEN");
    expect(states(read(`${words}x)`, "another"))).toEqual(["ok", "OPEN", "OPEN"]);
    // The table of today says what is not proven, too.
    const row = doc.split("\n").find((l) => l.startsWith(`| ${name} |`))!;
    expect(row).toMatch(/Not proven: .*many visitors at once/);
  });

  it("a left out row that is met stays met; one the table does not have, or has twice, is open", () => {
    const table = (...rows: [string, string][]) => `State of this table: written 2026-12-16 against \`main\` \`ccccccc\` (x)\n## 1. Scope\n${rows.map(([t, s]) => `| ${t} | t | ${s} |`).join("\n")}`;
    const at = () => true;
    expect(states(readAcceptance(table(["a", "met"], ["b", "open: x"]), at, 2, { a: "no a" }))).toEqual(["ok", "ok", "OPEN"]);
    expect(readAcceptance(table(["a", "open: x"], ["b", "met"]), at, 2, { a: "no a" })[1]).toEqual({ state: "not asked", text: "1. Scope › a: no a. In the table: open: x" });
    expect(states(readAcceptance(table(["b", "met"]), at, 1, { a: "no a" }))).toEqual(["ok", "ok", "OPEN"]);
    expect(states(readAcceptance(table(["a", "open: x"], ["a", "open: y"]), at, 2, { a: "no a" }))).toEqual(["ok", "not asked", "not asked", "OPEN"]);
    expect(states(readAcceptance(table(["b", "met"]), at, 1, { constructor: "x" }))).toContain("OPEN");
    // Its words are shown whole, and a fault that stops a release is never left out.
    const long = `open: ${"x ".repeat(80)}and the end`;
    expect(readAcceptance(table(["a", long]), at, 1, { a: "no a" })[1].text).toContain("and the end");
    expect(states(readAcceptance(table(["a", "open: P0, nobody answers"]), at, 1, { a: "no a" }))).toEqual(["ok", "OPEN"]);
  });

  it("asks the check of the day about this version, and shows what that does not ask", () => {
    const { red } = checkCandidate(root, null, { build: false, commit: C40, kind: "first move" });
    const points = readSwitches(root, null, C40, undefined, "first move");
    expect(points.filter((p) => p.state === "OPEN" && !p.text.startsWith("signing key"))).toHaveLength(red.length);
    expect(points.filter((p) => p.state === "not asked")).toHaveLength(FIRST_MOVE_NOT_ASKED.length);
    expect(readSwitches(root, null, C40).some((p) => p.state === "not asked")).toBe(false);
  }, 60_000);

  it("its answer has a name of its own and never the words of the full version", () => {
    const parts = (...s: string[]) => [{ title: "t", points: s.map((state) => ({ state, text: "x" })) }];
    const good = verdict(parts("ok", "not asked"), true, "first move");
    expect(good).toEqual({ green: true, line: "FIRST MOVE · NOTHING OPEN · 1 not asked in this version, each with its reason; this says nothing about the full version" });
    expect(verdict(parts("ok", "OPEN", "not asked"), true, "first move")).toMatchObject({ green: false, line: expect.stringMatching(/^FIRST MOVE · NOT READY · 1 open, 0 not read/) });
    expect(verdict(parts("ok"), false, "first move").line).toMatch(/^REHEARSAL of the first move, not the candidate · /);
    // The full version has no such state: one that turns up there is not good.
    expect(verdict(parts("ok", "not asked"), true).green).toBe(false);
  });
});

describe("the answer", () => {
  const parts = (...s: string[]) => [{ title: "t", points: s.map((state) => ({ state, text: "x" })) }];
  it("is good only when nothing is open and nothing unread, and names a rehearsal", () => {
    expect(verdict(parts("ok", "later"), true)).toEqual({ green: true, line: "CANDIDATE · NOTHING OPEN · 1 for later: after the signature, on the day or after the move" });
    expect(verdict(parts("ok", "NOT READ"), true).green).toBe(false);
    expect(verdict(parts("ok", "OPEN"), false)).toEqual({ green: false, line: "REHEARSAL, not the candidate · NOT READY · 1 open, 0 not read" });
  });

  it("the command asks GitHub nothing itself: it prints what to run, about one commit", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(root, "scripts/ops/last-reading.mjs"), ...args], { encoding: "utf8" });
    expect(run("ask", C)).toMatchObject({ status: 0, stdout: `${ASK(C)}\n` });
    // A merge is asked for together with the head it merged.
    expect(ASK(C, "d".repeat(40))).toContain(`for sha in ${C} ${"d".repeat(40)}; do`);
    expect(ASK(C, "d".repeat(40))).not.toMatch(/--method|-X |POST|PUT|DELETE/);
    for (const args of [[], ["read"], ["read", "main"], ["ask", C, "x"], ["read", C, "--github", "/none"], ["read", C, "--green"], ["ask", C, "--first-move"], ["read", C, "--first-move", "--first-move"]]) expect(run(...args).status, args.join(" ")).toBe(2);
    expect(readFileSync(path.join(root, "scripts/ops/last-reading.mjs"), "utf8")).not.toMatch(/fetch\(|https?:\/\/|execFileSync\("gh"/);
  }, 60_000);
});
