/** YL-076: the verdict on a raw report. Pure: no clock, no file, no network. A part that is missing is red, never skipped. */
import type { Expected, Scenario } from "./scenarios";

export type RequestClass = "page" | "file" | "read" | "write" | "mail-run";
/** One request. `outcome`: `ok` is the documented success; `refused` a 429; everything else names what went wrong. */
/** `path` without its query; `cache`: what Next said about a page (`driver.ts`). */
export type Sample = { at: number; class: RequestClass; path?: string; cache?: string; status: number; ms: number; outcome: "ok" | "refused" | "wrong" | "server" | "timeout" | "connection" };

export type ClassFigures = {
  requests: number; ok: number; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; maxMs: number | null;
  errors: Record<string, number>;
};
export type Figures = Partial<Record<RequestClass, ClassFigures>>;

/** One submission as the person saw it. `key` is the business (person, message, product), the same for a repeated click. */
export type Attempt = { key: string; outcome: "accepted" | "refused" | "unknown"; receipt?: string };
/** What the database holds for a key after the run; `parts` false: its consent, note or verification mail is not there exactly once. */
export type Row = { key: string; receipt?: string; parts: boolean };
export type Records = {
  offered: number; expected: number; found: number; accepted: number; refused: number;
  /** Told "stored", but there is no row. */
  falseReceipts: number;
  wrongReceipts: number; duplicates: number; incomplete: number;
  storedAlthoughRefused: number; unanswered: number; foreign: number;
};
/**
 * `summary`: notes that by design wait for the daily summary; they are named, not counted as waiting. `lost`: the queue
 * says delivered, the provider never accepted it.
 */
export type Mails = { accepted: number; twice: number; waiting: number; unknown: number; summary: number; lost: number };
/** What was true at the end of the fault, before anybody tried again: it shows that the fault worked and what the forms said. */
export type During = { accepted: number; lostContact: number; lostRequest: number; queryP50Ms: number | null; mailsAsked: number; mailsSent: number; mailsOpen: number; /** Attempts the waiting mails have used up. */ attemptsSpent: number };
/** Accepted mails by kind: proof mails and the rest that stands for itself, single notes about a message, summaries of deferred notes. */
export type MailKinds = { notes: number; summaries: number; others: number };
export type Machine = { load: number; freePercent: number };

export type RawReport = {
  scenario: string;
  /** Who sends the mails of this build. */
  sender?: "google" | "ses" | "sendgrid";
  /** 1: the whole scenario. Anything smaller was a rehearsal and proves nothing. */
  scale: number;
  stopped: string | null;
  sessions?: { peak: number; heldSeconds: number; quietSeconds: number; perSecond: number; locales: number };
  figures?: Figures;
  legal?: { answers: number; wrong: number };
  /** Pages the visitors opened; how many were not ready, under load and at the first visit; which ones, with Next's answer. */
  pages?: { answers: number; rendered: number; firstVisit: number; which?: Record<string, number> };
  /** JavaScript memory and buffers; `rssMb` is what the system gives the whole process, reported only. */
  memory?: { warmMb: number; peakMb: number; afterMb: number; rssWarmMb: number; rssAfterMb: number };
  during?: During;
  records?: Records;
  mails?: Mails;
  mailKinds?: MailKinds;
  separate?: { queryMs: ClassFigures; waitMs: ClassFigures; queue: { longest: number; oldestSeconds: number } };
  machine?: { before: Machine; after: Machine; lowestFreePercent: number; clientLagP99Ms: number };
};
/** `time`: a limit in milliseconds, which only a computer with room to spare can judge. */
export type Check = { name: string; limit: string; measured: string; ok: boolean; time?: true };
export type Verdict = { verdict: "passed" | "failed" | "not judged"; checks: Check[]; why: string[] };

/** Nearest rank; `null` without a value, never 0. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length))) - 1];
}

/** Times of successful answers only; a fast error must not make them look better. */
export function figuresOf(samples: readonly Pick<Sample, "ms" | "outcome" | "status">[]): ClassFigures {
  const times = samples.filter((s) => s.outcome === "ok").map((s) => s.ms);
  const errors: Record<string, number> = {};
  for (const s of samples) {
    if (s.outcome === "ok") continue;
    const name = s.outcome === "timeout" || s.outcome === "connection" ? s.outcome : `${s.outcome} ${s.status}`;
    errors[name] = (errors[name] ?? 0) + 1;
  }
  return { requests: samples.length, ok: times.length, p50Ms: percentile(times, 50), p95Ms: percentile(times, 95), p99Ms: percentile(times, 99), maxMs: percentile(times, 100), errors };
}

/** The answers people got against the rows that exist. */
export function reconcile(attempts: readonly Attempt[], rows: readonly Row[]): Records {
  const byKey = new Map<string, { attempts: Attempt[]; rows: Row[] }>();
  const entry = (key: string) => byKey.get(key) ?? byKey.set(key, { attempts: [], rows: [] }).get(key)!;
  for (const attempt of attempts) entry(attempt.key).attempts.push(attempt);
  for (const row of rows) entry(row.key).rows.push(row);
  const sum: Records = {
    offered: 0, expected: 0, found: 0, accepted: 0, refused: 0, falseReceipts: 0, wrongReceipts: 0, duplicates: 0,
    incomplete: 0, storedAlthoughRefused: 0, unanswered: 0, foreign: 0,
  };
  for (const { attempts: tried, rows: kept } of byKey.values()) {
    sum.found += kept.length;
    if (kept.length > 1) sum.duplicates += 1;
    if (kept.some((row) => !row.parts)) sum.incomplete += 1;
    if (!tried.length) {
      sum.foreign += 1;
      continue;
    }
    sum.offered += 1;
    const accepted = tried.filter((a) => a.outcome === "accepted");
    if (accepted.length) {
      sum.accepted += 1;
      if (!kept.length) sum.falseReceipts += 1;
      else if (accepted.some((a) => a.receipt !== kept[0].receipt)) sum.wrongReceipts += 1;
    } else if (tried.every((a) => a.outcome === "refused")) {
      sum.refused += 1;
      if (kept.length) sum.storedAlthoughRefused += 1;
    } else sum.unanswered += 1;
  }
  sum.expected = sum.accepted;
  return sum;
}

/** Below this many successful answers a 95th percentile is one unlucky request, not a measurement. */
export const MIN_SAMPLES = 100;
export const QUIET = { load: 10, freePercent: 60 } as const;
/** The tool's own delay: above it the times say more about the tool than about the site. */
export const MAX_CLIENT_LAG_MS = 50;

const missing = (name: string, limit: string): Check => ({ name, limit, measured: "missing", ok: false });
const total = (scenario: Scenario) => scenario.visitors?.stages.at(-1);

export function evaluate(scenario: Scenario, raw: RawReport): Verdict {
  const { limits } = scenario;
  const checks: Check[] = [];
  const add = (name: string, limit: string, measured: number | string | null | undefined, ok: (value: number) => boolean) => {
    if (typeof measured !== "number" || !Number.isFinite(measured)) checks.push(missing(name, limit));
    else checks.push({ name, limit, measured: String(Math.round(measured * 10_000) / 10_000), ok: ok(measured) });
  };
  const all = Object.entries(raw.figures ?? {}).filter(([name]) => name !== "mail-run").map(([, c]) => c);
  const figures = raw.figures;

  const last = total(scenario);
  if (scenario.visitors && last) {
    add("visitors at the same time", `>= ${last.sessions}`, raw.sessions?.peak, (v) => v >= last.sessions);
    add("seconds held", `>= ${last.holdSeconds}`, raw.sessions?.heldSeconds, (v) => v >= last.holdSeconds);
    add("quiet seconds", `>= ${scenario.visitors.quietSeconds}`, raw.sessions?.quietSeconds, (v) => v >= scenario.visitors!.quietSeconds);
    add("requests per second", "> 0", raw.sessions?.perSecond, (v) => v > 0);
    if (last.sessions >= 1_000) add("languages", "14", raw.sessions?.locales, (v) => v === 14);
    add("page views", "> 0", figures?.page?.requests, (v) => v > 0);
    add("ready pages answered", "> 0", raw.pages?.answers, (v) => v > 0);
    add("ready pages rendered on demand", "0", raw.pages?.rendered, (v) => v === 0);
    add("ready pages rendered at the first visit", "0", raw.pages?.firstVisit, (v) => v === 0);
  }
  const classes: RequestClass[] = [];
  if (scenario.visitors?.shares.read || scenario.readsAtOnce) classes.push("read");
  if (scenario.writes) classes.push("write");
  for (const name of classes) add(`${name} requests`, "> 0", figures?.[name]?.requests, (v) => v > 0);

  if (limits.serverErrorShareBelow !== undefined) {
    const limit = limits.serverErrorShareBelow;
    const requests = all.reduce((sum, c) => sum + c.requests, 0);
    // A 429 is wanted only where the scenario goes over a ceiling, and only for what is submitted there.
    const unwantedOf = (name: string, c: ClassFigures) => Object.entries(c.errors)
      .filter(([error]) => !(error.startsWith("refused") && name === "write" && scenario.expected?.refused)).reduce((n, [, count]) => n + count, 0);
    const unwanted = Object.entries(figures ?? {}).filter(([name]) => name !== "mail-run").reduce((sum, [name, c]) => sum + unwantedOf(name, c), 0);
    add("unwanted errors, share", `< ${limit}`, requests ? unwanted / requests : null, (v) => v < limit);
    // One busy class must not hide another: a thousand good pages do not excuse a broken form.
    for (const name of ["page", "read", "write"] as const) {
      const c = figures?.[name];
      if (!c) continue;
      add(`unwanted errors, share of ${name}`, `< ${limit}`, c.requests ? unwantedOf(name, c) / c.requests : null, (v) => v < limit);
    }
  }
  for (const [name, limit] of [["page", limits.readP95Ms], ["read", limits.readP95Ms], ["write", limits.writeP95Ms]] as const) {
    if (limit === undefined) continue;
    const c = figures?.[name];
    add(`${name} p95 (ms)`, `<= ${limit}`, c?.p95Ms, (v) => v <= limit);
    const added = checks[checks.length - 1];
    if (added.measured !== "missing") added.time = true;
    add(`${name} successes measured`, `>= ${MIN_SAMPLES}`, c?.ok, (v) => v >= MIN_SAMPLES);
  }
  add("legal and support answers", "> 0", raw.legal?.answers, (v) => v > 0);
  add("legal and support answers that were wrong", "0", raw.legal?.wrong, (v) => v === 0);
  if (limits.memoryReturn !== undefined) {
    const { memoryReturn } = limits;
    add("memory after the quiet time, share of warm", `<= ${memoryReturn}`, raw.memory && raw.memory.warmMb > 0 ? raw.memory.afterMb / raw.memory.warmMb : null, (v) => v <= memoryReturn);
  }
  if (limits.records) recordChecks(add, raw.records, scenario.expected ?? { accepted: 0, refused: 0 });
  if (limits.mailsOnce) {
    add("mails accepted by the provider", "> 0", raw.mails?.accepted, (v) => v > 0);
    add("mails sent twice", "0", raw.mails?.twice, (v) => v === 0);
    add("mails still waiting", "0", raw.mails?.waiting, (v) => v === 0);
    add("mails marked delivered that never arrived", "0", raw.mails?.lost, (v) => v === 0);
    add("mails with an unknown outcome", "0", raw.mails?.unknown, (v) => v === 0);
  }
  if (limits.quotaOfDay !== undefined) {
    const { quotaOfDay: day } = limits;
    const { mails } = raw;
    const runs = figures?.["mail-run"];
    // docs/operations/mail-quotas.md: notes to us get 40 % of the day, one place of it is the summary's. More messages come
    // than that, so the summary is due; once it has left, proof mails fill the day.
    add("mails accepted on a day with a quota", String(day), mails?.accepted, (v) => v === day);
    add("summaries among them", "1", raw.mailKinds?.summaries, (v) => v === 1);
    add("single notes among them", `<= ${Math.floor(day * 0.4) - 1}`, raw.mailKinds?.notes, (v) => v <= Math.floor(day * 0.4) - 1);
    add("mails that wait for a place", "> 0", mails?.waiting, (v) => v > 0);
    add("mails sent twice", "0", mails?.twice, (v) => v === 0);
    add("mails marked delivered that never arrived", "0", mails?.lost, (v) => v === 0);
    add("mails with an unknown outcome", "0", mails?.unknown, (v) => v === 0);
    add("mail runs that failed", "0", runs && runs.requests - runs.ok, (v) => v === 0);
  }
  if (limits.noMail) add("mails accepted by the provider", "0", raw.mails?.accepted, (v) => v === 0);
  if (limits.separateTimes) {
    add("statements timed", "> 0", raw.separate?.queryMs.ok, (v) => v > 0);
    add("waits for a connection timed", "> 0", raw.separate?.waitMs.ok, (v) => v > 0);
    add("longest mail queue", "reported", raw.separate?.queue.longest, () => true);
  }

  const { during } = scenario;
  if (during?.accepted !== undefined) add("receipts given during the fault", String(during.accepted), raw.during?.accepted, (v) => v === during.accepted);
  if (during?.answersLost) {
    add("messages stored whose answer was lost", "> 0", raw.during?.lostContact, (v) => v > 0);
    add("data requests stored whose answer was lost", "> 0", raw.during?.lostRequest, (v) => v > 0);
  }
  if (during?.queryMs !== undefined) add("median statement during the fault (ms)", `>= ${during.queryMs}`, raw.during?.queryP50Ms, (v) => v >= during.queryMs!);
  if (during?.mailsAsked) add("mails tried during the fault", "> 0", raw.during?.mailsAsked, (v) => v > 0);
  if (during?.noneSent) add("mails accepted by the provider during the fault", "0", raw.during?.mailsSent, (v) => v === 0);
  if (during?.noneSpent) add("attempts spent during the fault", "0", raw.during?.attemptsSpent, (v) => v === 0);
  // Google's 503 says nothing about the mail (src/server/mail-google.ts). Without an open one the fault was not there.
  if (scenario.fault === "mail-503" && (raw.sender === "google" || raw.sender === "ses")) add("mails left open during the fault", "> 0", raw.during?.mailsOpen, (v) => v > 0);

  const why: string[] = [];
  let weak = false; // The computer, not the site, may have made the times.
  if (raw.scenario !== scenario.id) why.push("the report belongs to another scenario");
  if (raw.stopped !== null) why.push(`stopped: ${raw.stopped}`);
  if (raw.scale !== 1) why.push("a rehearsal, not the whole scenario");
  const m = raw.machine;
  if (!m) why.push("state of the computer missing");
  else {
    if (!(m.before.load < QUIET.load && m.before.freePercent > QUIET.freePercent)) weak = !!why.push(`the computer was busy (load ${m.before.load}, free memory ${m.before.freePercent} %): repeat`);
    if (!(m.clientLagP99Ms <= MAX_CLIENT_LAG_MS)) weak = !!why.push(`the tool itself was late (${m.clientLagP99Ms} ms): repeat`);
  }
  // A red time on such a computer is no finding, and never a pass. Every other red stays red.
  const red = checks.some((check) => !check.ok && !(weak && check.time));
  return { verdict: red || raw.stopped !== null || raw.scenario !== scenario.id ? "failed" : why.length ? "not judged" : "passed", checks, why };
}

function recordChecks(
  add: (name: string, limit: string, measured: number | undefined, ok: (value: number) => boolean) => void,
  records: Records | undefined, expected: Expected,
): void {
  add("submissions accepted", String(expected.accepted), records?.accepted, (v) => v === expected.accepted);
  add("submissions refused with 429", String(expected.refused), records?.refused, (v) => v === expected.refused);
  add("records found", String(expected.accepted), records?.found, (v) => v === expected.accepted);
  const zero = {
    falseReceipts: "receipts without a record", wrongReceipts: "receipts that name another record", duplicates: "submissions stored twice",
    incomplete: "records without exactly one consent, note or mail", storedAlthoughRefused: "refused but stored",
    unanswered: "submissions without an answer at the end", foreign: "records nobody sent",
  } as const;
  for (const [key, name] of Object.entries(zero)) add(name, "0", records?.[key as keyof typeof zero], (v) => v === 0);
}
