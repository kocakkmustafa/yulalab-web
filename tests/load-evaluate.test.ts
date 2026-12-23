import { describe, expect, it } from "vitest";
import { type ClassFigures, evaluate, figuresOf, percentile, type RawReport, reconcile, type Records } from "../scripts/ops/load/evaluate";
import { freeOnLinux, freeOnMac } from "../scripts/ops/load/run";
import { SCENARIOS } from "../scripts/ops/load/scenarios";

/** YL-076: the verdict on a raw report. A figure just over a limit is red, and so is every part that is missing. */
const scenario = (id: string) => SCENARIOS.find((one) => one.id === id)!;
const figures = (over: Partial<ClassFigures> = {}): ClassFigures => ({ requests: 1_000, ok: 1_000, p50Ms: 10, p95Ms: 20, p99Ms: 30, maxMs: 40, errors: {}, ...over });
const records = (over: Partial<Records> = {}): Records => ({
  offered: 0, expected: 0, found: 0, accepted: 0, refused: 0, falseReceipts: 0, wrongReceipts: 0, duplicates: 0,
  incomplete: 0, storedAlthoughRefused: 0, unanswered: 0, foreign: 0, ...over,
});
/** A report of the mixed load that meets every limit exactly. */
const mixed = (): RawReport => ({
  scenario: "mixed", scale: 1, stopped: null,
  sessions: { peak: 1_100, heldSeconds: 300, quietSeconds: 0, perSecond: 100, locales: 14 },
  figures: { page: figures({ p95Ms: 500 }), file: figures(), read: figures({ p95Ms: 500 }), write: figures({ requests: 110, ok: 110, p95Ms: 1_000 }) },
  legal: { answers: 200, wrong: 0 }, pages: { answers: 900, rendered: 0, firstVisit: 0 },
  records: records({ offered: 110, expected: 110, accepted: 110, found: 110 }),
  mails: { accepted: 80, twice: 0, waiting: 0, unknown: 0, summary: 30, lost: 0 },
  separate: { queryMs: figures(), waitMs: figures(), queue: { longest: 9, oldestSeconds: 12 } },
  machine: { before: { load: 3, freePercent: 70 }, after: { load: 9, freePercent: 60 }, lowestFreePercent: 58, clientLagP99Ms: 12 },
});
const showcase = (): RawReport => ({
  ...mixed(), scenario: "showcase", sessions: { peak: 1_100, heldSeconds: 900, quietSeconds: 300, perSecond: 100, locales: 14 },
  figures: { page: figures(), file: figures() }, memory: { warmMb: 100, peakMb: 400, afterMb: 120, rssWarmMb: 200, rssAfterMb: 500 }, records: records(),
});
const red = (id: string, raw: RawReport) => evaluate(scenario(id), raw).checks.filter((check) => !check.ok).map((check) => check.name);

describe("limits of roadmap 6.2", () => {
  it("are the roadmap's numbers", () => {
    expect(scenario("showcase").limits).toMatchObject({ serverErrorShareBelow: 0.005 });
    expect(scenario("showcase").visitors?.stages.map((s) => s.sessions)).toEqual([50, 250, 1_000, 1_100]);
    expect(scenario("showcase").visitors).toMatchObject({ quietSeconds: 300 });
    expect(scenario("showcase").visitors?.stages.at(-1)?.holdSeconds).toBe(900);
    expect(scenario("mixed").limits).toMatchObject({ readP95Ms: 500, writeP95Ms: 1_000 });
    expect(scenario("mixed").visitors?.shares).toEqual({ page: 990, read: 88, write: 22 });
    expect(scenario("capacity").readsAtOnce?.count).toBe(1_000);
  });

  it("pass when every limit is met exactly", () => {
    expect(evaluate(scenario("mixed"), mixed())).toMatchObject({ verdict: "passed", why: [] });
    expect(evaluate(scenario("showcase"), showcase())).toMatchObject({ verdict: "passed", why: [] });
  });

  it.each<[string, string, (raw: RawReport) => void]>([
    ["mixed", "page p95 (ms)", (r) => { r.figures!.page!.p95Ms = 500.1; }],
    ["mixed", "ready pages rendered on demand", (r) => { r.pages!.rendered = 1; }],
    ["mixed", "ready pages rendered at the first visit", (r) => { r.pages!.firstVisit = 1; }],
    ["mixed", "mails marked delivered that never arrived", (r) => { r.mails!.lost = 1; }],
    ["mixed", "read p95 (ms)", (r) => { r.figures!.read!.p95Ms = 500.1; }],
    ["mixed", "write p95 (ms)", (r) => { r.figures!.write!.p95Ms = 1_000.1; }],
    ["mixed", "write successes measured", (r) => { r.figures!.write!.ok = 99; }],
    ["mixed", "records found", (r) => { r.records!.found = 111; }],
    ["mixed", "submissions accepted", (r) => { r.records!.accepted = 109; }],
    ["mixed", "submissions stored twice", (r) => { r.records!.duplicates = 1; }],
    ["mixed", "receipts without a record", (r) => { r.records!.falseReceipts = 1; }],
    ["mixed", "mails sent twice", (r) => { r.mails!.twice = 1; }],
    ["mixed", "mails still waiting", (r) => { r.mails!.waiting = 1; }],
    ["mixed", "statements timed", (r) => { r.separate!.queryMs = figures({ ok: 0 }); }],
    ["mixed", "visitors at the same time", (r) => { r.sessions!.peak = 1_099; }],
    ["showcase", "seconds held", (r) => { r.sessions!.heldSeconds = 899; }],
    ["showcase", "quiet seconds", (r) => { r.sessions!.quietSeconds = 299; }],
    ["showcase", "languages", (r) => { r.sessions!.locales = 13; }],
    ["showcase", "legal and support answers that were wrong", (r) => { r.legal!.wrong = 1; }],
    ["showcase", "legal and support answers", (r) => { r.legal!.answers = 0; }],
    ["showcase", "memory after the quiet time, share of warm", (r) => { r.memory!.afterMb = 121; }],
    ["showcase", "records found", (r) => { r.records!.found = 1; }],
  ])("%s: just over the limit is red in %j", (id, name, change) => {
    const raw = structuredClone(id === "mixed" ? mixed() : showcase());
    change(raw);
    expect(red(id, raw)).toEqual([name]);
    expect(evaluate(scenario(id), raw).verdict).toBe("failed");
  });

  it("counts unwanted errors in every class: 0.5 % is already too much, a mail run is not among them", () => {
    const raw = mixed();
    raw.figures!.page = figures({ requests: 1_000, errors: { "server 500": 3, timeout: 1, "wrong 404": 1 } });
    expect(red("mixed", raw)).toEqual(["unwanted errors, share of page"]);
    raw.figures!.page = figures({ requests: 1_000, errors: { "server 500": 4 } });
    raw.figures!["mail-run"] = figures({ requests: 10, errors: { "server 503": 10 } });
    expect(red("mixed", raw)).toEqual([]);
  });

  it("a 429 is wanted only for submissions of a scenario that goes over a ceiling", () => {
    for (const kind of ["page", "read", "write"] as const) {
      const raw = mixed();
      raw.figures![kind]!.errors = { "refused 429": 500 };
      expect(red("mixed", raw)).toEqual(["unwanted errors, share", `unwanted errors, share of ${kind}`]);
    }
    const over = { ...mixed(), scenario: "one-address", records: records({ offered: 40, accepted: 3, refused: 37, found: 3 }) };
    over.figures!.write!.errors = { "refused 429": 37 };
    expect(red("one-address", over)).toEqual([]);
    over.figures!.read!.errors = { "refused 429": 37 };
    expect(red("one-address", over)).toEqual(["unwanted errors, share", "unwanted errors, share of read"]);
  });

  it("a fault that was not there, or that the forms did not respect, is red", () => {
    const report = (id: string, during: RawReport["during"]) => red(id, { ...mixed(), scenario: id, records: records({ offered: 30, accepted: 30, found: 30 }), during });
    const seen = { accepted: 0, lostContact: 1, lostRequest: 1, queryP50Ms: 60, mailsAsked: 1, mailsSent: 0, mailsOpen: 0, attemptsSpent: 0 };
    for (const id of ["db-slow", "db-away", "submit-timeout", "counter-away"]) expect([id, report(id, seen)]).toEqual([id, []]);
    for (const id of ["mail-slow", "mail-503", "mail-limit"]) expect([id, report(id, { ...seen, accepted: 30 })]).toEqual([id, []]);
    expect(report("db-slow", { ...seen, queryP50Ms: 59 })).toEqual(["median statement during the fault (ms)"]);
    for (const id of ["db-away", "submit-timeout", "counter-away"]) expect(report(id, { ...seen, accepted: 1 })).toEqual(["receipts given during the fault"]);
    expect(report("submit-timeout", { ...seen, lostContact: 0, lostRequest: 0 })).toHaveLength(2);
    expect(report("mail-503", { ...seen, accepted: 29, mailsAsked: 0 })).toEqual(["receipts given during the fault", "mails tried during the fault"]);
    expect(report("mail-limit", { ...seen, accepted: 30, mailsSent: 1 })).toEqual(["mails accepted by the provider during the fault"]);
    expect(report("mail-limit", { ...seen, accepted: 30, attemptsSpent: 1 })).toEqual(["attempts spent during the fault"]);
    const google = (mailsOpen: number) => red("mail-503", { ...mixed(), scenario: "mail-503", sender: "google", records: records({ offered: 30, accepted: 30, found: 30 }), during: { ...seen, accepted: 30, mailsOpen } });
    expect([google(1), google(0)]).toEqual([[], ["mails left open during the fault"]]);
    for (const one of SCENARIOS.filter((s) => s.fault)) expect([one.id, report(one.id, undefined).length > 0]).toEqual([one.id, true]);
  });

  it("our own quota of the day: not one mail over it, its places used, the rest still waiting, no red mail run", () => {
    const report = (mails: Partial<RawReport["mails"]> = {}, runs = figures({ requests: 9, ok: 9 }), mailKinds: RawReport["mailKinds"] = { notes: 7, summaries: 1, others: 12 }) => red("quota-day", {
      ...mixed(), scenario: "quota-day", records: records({ offered: 50, accepted: 50, found: 50 }),
      figures: { ...mixed().figures, "mail-run": runs }, mails: { accepted: 20, twice: 0, waiting: 11, unknown: 0, summary: 10, lost: 0, ...mails }, mailKinds,
    });
    expect(report()).toEqual([]);
    expect(report({}, undefined, { notes: 8, summaries: 0, others: 12 })).toEqual(["summaries among them", "single notes among them"]);
    for (const accepted of [19, 21]) expect(report({ accepted })).toEqual(["mails accepted on a day with a quota"]);
    expect(report({ waiting: 0 })).toEqual(["mails that wait for a place"]);
    expect(report({ lost: 1 })).toEqual(["mails marked delivered that never arrived"]);
    expect(report({}, figures({ requests: 9, ok: 8 }))).toEqual(["mail runs that failed"]);
  });

  it.each(["sessions", "pages", "figures", "legal", "records", "mails", "separate"] as const)("a missing part is red: %s", (part) => {
    const raw = mixed();
    delete raw[part];
    const verdict = evaluate(scenario("mixed"), raw);
    expect(verdict.verdict).toBe("failed");
    expect(verdict.checks.some((check) => check.measured === "missing" && !check.ok)).toBe(true);
  });
  it.each(["page", "read", "write"] as const)("a missing kind of request is red: %s", (kind) => {
    const raw = mixed();
    delete raw.figures![kind];
    expect(evaluate(scenario("mixed"), raw).verdict).toBe("failed");
  });
  it("missing memory is red", () => expect(red("showcase", { ...showcase(), memory: undefined })).toEqual(["memory after the quiet time, share of warm"]));

  it("every scenario is red with an empty report", () => {
    for (const one of SCENARIOS) {
      const verdict = evaluate(one, { scenario: one.id, scale: 1, stopped: null });
      expect(verdict.verdict).toBe("failed");
      expect(verdict.checks.filter((check) => check.ok)).toEqual([]);
    }
  });
});

describe("a run that proves nothing never passes", () => {
  it.each<[string, (raw: RawReport) => void]>([
    ["rehearsal", (r) => { r.scale = 0.99; }],
    ["busy", (r) => { r.machine!.before.load = 10; }],
    ["busy", (r) => { r.machine!.before.freePercent = 60; }],
    ["busy", (r) => { r.machine!.before.freePercent = NaN; }],
    ["tool itself was late", (r) => { r.machine!.clientLagP99Ms = 51; }],
    ["state of the computer missing", (r) => { delete r.machine; }],
  ])("%s", (reason, change) => {
    const raw = mixed();
    change(raw);
    const verdict = evaluate(scenario("mixed"), raw);
    expect(verdict.verdict).toBe("not judged");
    expect(verdict.why.join()).toContain(reason);
  });
  it("a red time on a busy or late computer is not judged; every other red stays red there", () => {
    const raw = mixed();
    raw.figures!.write!.p95Ms = 1_001;
    expect(evaluate(scenario("mixed"), raw).verdict).toBe("failed");
    raw.machine!.clientLagP99Ms = 51;
    expect(evaluate(scenario("mixed"), raw).verdict).toBe("not judged");
    raw.records!.duplicates = 1;
    expect(evaluate(scenario("mixed"), raw).verdict).toBe("failed");
    const without = mixed();
    without.machine!.clientLagP99Ms = 51;
    without.figures!.write!.p95Ms = null;
    expect(evaluate(scenario("mixed"), without).verdict).toBe("failed");
  });
  it("reads the free memory of a Mac and of Linux, and knows when it does not know", () => {
    expect(freeOnMac("The system has 1\nSystem-wide memory free percentage: 41%\n")).toBe(41);
    expect(freeOnLinux("MemTotal:       16000000 kB\nMemFree:          100 kB\nMemAvailable:   12000000 kB\n")).toBe(75);
    expect([freeOnMac(""), freeOnLinux("MemTotal: 5 kB\n")]).toEqual([NaN, NaN]);
  });
  it("a stopped run and a report of another scenario have failed", () => {
    expect(evaluate(scenario("mixed"), { ...mixed(), stopped: "free memory 44 %" }).verdict).toBe("failed");
    expect(evaluate(scenario("mixed"), { ...mixed(), scenario: "showcase" }).verdict).toBe("failed");
  });
});

describe("figures", () => {
  it("takes the nearest rank and has no value for nothing", () => {
    const hundred = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect([percentile(hundred, 50), percentile(hundred, 95), percentile(hundred, 99), percentile(hundred, 100)]).toEqual([50, 95, 99, 100]);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 95)).toBeNull();
  });
  it("keeps fast errors out of the times and names every kind", () => {
    expect(figuresOf([
      { ms: 100, outcome: "ok", status: 200 }, { ms: 1, outcome: "server", status: 503 }, { ms: 1, outcome: "refused", status: 429 },
      { ms: 1, outcome: "timeout", status: 0 }, { ms: 1, outcome: "wrong", status: 404 }, { ms: 1, outcome: "server", status: 503 },
    ])).toEqual({ requests: 6, ok: 1, p50Ms: 100, p95Ms: 100, p99Ms: 100, maxMs: 100, errors: { "server 503": 2, "refused 429": 1, timeout: 1, "wrong 404": 1 } });
  });
});

describe("answers against rows", () => {
  const accepted = (key: string, receipt?: string) => ({ key, outcome: "accepted" as const, ...(receipt ? { receipt } : {}) });
  const row = (key: string, receipt?: string, parts = true) => ({ key, parts, ...(receipt ? { receipt } : {}) });
  it("a repeated click and a second try after a lost answer are one submission with one record", () => {
    expect(reconcile(
      [accepted("a", "1"), accepted("a", "1"), { key: "a", outcome: "refused" }, { key: "b", outcome: "unknown" }, accepted("b", "2"), { key: "c", outcome: "refused" }],
      [row("a", "1"), row("b", "2")],
    )).toEqual(records({ offered: 3, expected: 2, found: 2, accepted: 2, refused: 1 }));
  });
  it.each<[keyof Records, Parameters<typeof reconcile>]>([
    ["falseReceipts", [[accepted("a", "1")], []]],
    ["wrongReceipts", [[accepted("a", "1")], [row("a", "2")]]],
    ["wrongReceipts", [[accepted("a", "1"), accepted("a", "2")], [row("a", "1")]]],
    ["duplicates", [[accepted("a", "1")], [row("a", "1"), row("a", "2")]]],
    ["incomplete", [[accepted("a", "1")], [row("a", "1", false)]]],
    ["storedAlthoughRefused", [[{ key: "a", outcome: "refused" }], [row("a", "1")]]],
    ["unanswered", [[{ key: "a", outcome: "unknown" }], []]],
    ["foreign", [[], [row("x", "1")]]],
  ])("finds %s", (name, [attempts, rows]) => {
    expect(reconcile(attempts, rows)[name]).toBe(1);
  });
});
