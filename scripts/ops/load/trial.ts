/**
 * YL-092: the scenario `mixed` against a Worker of its own on the host, with an empty database of its own: one round, then the verdict.
 *   pnpm exec tsx scripts/ops/load/trial.ts --commit <full commit the Worker was built from> --out <directory outside the repository>
 *   pnpm exec tsx scripts/ops/load/trial.ts empty       asks the database only
 * LOAD_TRIAL_DATABASE_URL holds the address of the reading login; type it with `read -rs`, never into the command.
 * docs/operations/load-scenarios.md, "On the host".
 *
 * There is no option for an address: the Worker is the one name in TEST_TARGETS (target.ts), the database comes from the variable
 * (trial-database.ts). Every round needs a database emptied by a person: three rounds are more messages than the site takes in a day.
 *
 * What is not judged here, because the Worker is not a process of this tool: memory, times of single statements, mails. No mail
 * may leave: the trial's Worker has no mail run, and a mail that was tried is red.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { errorName, sqlState } from "../../../src/server/error-report";
import { createDriver, wait } from "./driver";
import { type Attempt, type Check, type ClassFigures, evaluate, figuresOf, type Machine, type RawReport, reconcile, type Records, type RequestClass, type Row, type Verdict } from "./evaluate";
import { computer, describe, machine, MIN_FREE_PERCENT } from "./run";
import { SCENARIOS, type Scenario } from "./scenarios";
import { refuseSettingsFiles } from "./stand";
import { ForbiddenTargetError, trialAddress } from "./target";
import { type Leftovers, openTrialDatabase, TRIAL_DATABASE, type TrialDatabase, TrialRefusedError, withoutAddress } from "./trial-database";

const MIXED = SCENARIOS.find((one) => one.id === "mixed")!;
/** `mixed` with every limit that can be seen from outside; the others are named in the report as not measured. */
export const TRIAL: Scenario = {
  ...MIXED, id: "trial", start: "an own Worker on the host, an own empty database, no mail run",
  limits: { serverErrorShareBelow: MIXED.limits.serverErrorShareBelow, readP95Ms: MIXED.limits.readP95Ms, writeP95Ms: MIXED.limits.writeP95Ms, legalAlwaysRight: true, records: true },
};
export const NOT_MEASURED = ["memory of the Worker", "times of single statements", "mails"] as const;
/** Made up and public: it opens one `SELECT 1` on a Worker that is taken away (trial-worker.ts gives it the same word). */
export const HEALTH_SECRET = "load-test-only-health-secret-0123456789abcdef";
const ASKED = 20;
/** Six a minute are possible (driver.ts), 36 in a round. */
export const MIN_LINKS = 20;

export type TrialReport = {
  /** What the Worker says it was built from: the commit that was asked for, or nothing is sent. */
  commit: string;
  /** Median of the plain health answer and of the one that opens a connection and asks `SELECT 1`; the rest is the way to the database and back, several times. */
  way: { plainMs: number; databaseMs: number; differenceMs: number };
  /** One message and one data request before everything else, against the rows they left. */
  probe: Records;
  /** Unknown confirmation links, the only reads that ask the database. So few of them that the time of all reads would hide a slow one. */
  links: ClassFigures;
  leftovers: Leftovers;
  notMeasured: readonly string[];
};

export function judgeTrial(scenario: Scenario, raw: RawReport, trial: TrialReport | undefined): Verdict {
  const { verdict, checks, why } = evaluate(scenario, raw);
  const own: Check[] = ([
    ["the first message and data request, accepted", 2, trial?.probe.accepted], ["the first message and data request, found", 2, trial?.probe.found],
    ["faults of their rows and receipts", 0, trial && trial.probe.duplicates + trial.probe.incomplete + trial.probe.wrongReceipts + trial.probe.foreign],
    ["rows of the forms that this run did not send", 0, trial?.leftovers.strangers], ["other tables with rows", 0, trial?.leftovers.otherTables.length],
    ["mails that left or were tried", 0, trial?.leftovers.mailsTried],
  ] as const).map(([name, limit, measured]) => ({ name, limit: String(limit), measured: String(measured ?? "missing"), ok: measured === limit }));
  const { links } = trial ?? {};
  own.push({ name: "unknown links answered", limit: `>= ${MIN_LINKS}`, measured: String(links?.ok ?? "missing"), ok: (links?.ok ?? 0) >= MIN_LINKS });
  const slow: Check = { name: "unknown links p95 (ms)", limit: `<= ${scenario.limits.readP95Ms}`, measured: String(links?.p95Ms ?? "missing"), ok: typeof links?.p95Ms === "number" && links.p95Ms <= scenario.limits.readP95Ms!, time: true };
  // As in evaluate(): a red time on a busy computer is no finding, and `why` keeps it from being a pass.
  const red = own.some((check) => !check.ok) || (!slow.ok && (!why.length || slow.measured === "missing"));
  return { verdict: red ? "failed" : verdict, checks: [...checks, ...own, slow], why };
}

type Settings = {
  address: string; database: TrialDatabase; commit: string; scenario?: Scenario; scale?: number; read?: () => Machine; run?: string; settleMs?: number;
  /** Every page in turn instead of by chance, see the driver. */ way?: readonly string[];
};
/** Order matters: the database is looked at first, the Worker is asked without writing second, one form of each kind third, the load last. */
export async function runTrial({ address, database, commit, scenario = TRIAL, scale = 1, read = machine, run = `r${Date.now().toString(36)}`, settleMs = 5_000, way }: Settings) {
  const before = read();
  await database.requireEmpty();
  const driver = createDriver(address, { run, oneNetwork: true, way });
  const raw: RawReport = { scenario: scenario.id, scale, stopped: null };
  const stop = (why: string) => { raw.stopped ??= why; driver.stop(); };
  const interrupted = () => stop("interrupted");
  process.once("SIGINT", interrupted).once("SIGTERM", interrupted);
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const health = await driver.send("read", "/api/health");
    if (health.status !== 200) throw new TrialRefusedError(`the Worker does not answer (/api/health: ${health.status || health.error})`);
    let built: unknown;
    try { built = (JSON.parse(health.body) as { sha?: unknown }).sha; } catch { /* Then it names none. */ }
    if (built !== commit) throw new TrialRefusedError(`the Worker was built from ${typeof built === "string" && /^[0-9a-f]{40}$/.test(built) ? built : "a commit it does not name"}, not from the one asked for`);
    const authorization = { headers: { authorization: `Bearer ${HEALTH_SECRET}` } };
    const times: Record<"plain" | "database", number[]> = { plain: [], database: [] };
    for (let i = 0; i < ASKED; i += 1) for (const [kind, where] of [["plain", "/api/health"], ["database", "/api/health/deep"]] as const) {
      const { status } = await driver.send("read", where, kind === "database" ? authorization : {});
      if (status !== 200) throw new TrialRefusedError(`the Worker does not reach its database (${where}: ${status})`);
      times[kind].push(driver.samples.at(-1)!.ms);
    }
    const [plainMs, databaseMs] = [times.plain, times.database].map((list) => Math.round(figuresOf(list.map((ms) => ({ ms, outcome: "ok" as const, status: 200 }))).p50Ms! * 10) / 10);
    await driver.warmUp().catch((error: Error) => { throw new TrialRefusedError(error.message); }); // Its words name a page and a status.

    await database.requireEmpty(); // Once more, right before the first request that writes.
    await driver.write({ kind: "contact", shape: "people", count: 1, perSecond: 1_000 });
    await driver.write({ kind: "request", shape: "people", count: 1, perSecond: 1_000 });
    const probes: Attempt[] = driver.attempts.splice(0);
    const answers = driver.samples.map((sample) => sample.status).join(" and ");
    driver.samples.length = 0;
    const probeOf = (rows: readonly Row[]) => rows.filter(({ key }) => probes.some((one) => one.key === key));
    const accepted = probes.filter((one) => one.outcome === "accepted").length;
    if (accepted !== 2) throw new TrialRefusedError(`the forms do not take a message and a data request (answers ${answers}); nothing more was sent`);
    const first = await database.read(run);
    if (first.rows.length !== 2 || probeOf(first.rows).length !== 2 || first.strangers || first.otherTables.length) {
      throw new TrialRefusedError(`a message and a data request were accepted but are not alone in this database: the Worker writes into another one, or somebody else into this one. Look there for load-${run}-1 and load-${run}-2; nothing more was sent`);
    }

    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    let lowest = before.freePercent;
    let judged = 0;
    let ticks = 0;
    timer = setInterval(() => {
      ticks += 1;
      if (ticks % 5 === 0) {
        const free = read().freePercent;
        lowest = Math.min(lowest, free);
        if (free < MIN_FREE_PERCENT) stop(`free memory ${free} %`);
      }
      if (ticks % 30 === 0) {
        const latest = driver.samples.slice(judged);
        judged = driver.samples.length;
        const bad = latest.filter((s) => s.outcome !== "ok").length;
        if (bad > latest.length * 0.05) stop(`${bad} of ${latest.length} answers in 30 seconds were unwanted errors`);
      }
    }, 1_000);
    const work = (async () => {
      await wait((scenario.writesAfterSeconds ?? 0) * scale * 1_000);
      await Promise.all((scenario.writes ?? []).map((plan) => driver.write(plan)));
    })();
    const visited = await driver.visit(scenario.visitors!, { scale });
    await work;
    clearInterval(timer);
    lag.disable();
    await wait(settleMs); // What was not answered may still be stored: longer than the site waits for its database.

    raw.sessions = { peak: visited.peak, heldSeconds: visited.heldSeconds, quietSeconds: 0, perSecond: visited.perSecond, locales: visited.locales };
    const classes = new Set(driver.samples.map((s) => s.class));
    raw.figures = Object.fromEntries([...classes].map((name: RequestClass) => [name, figuresOf(driver.samples.filter((s) => s.class === name))]));
    raw.legal = driver.legal;
    raw.pages = driver.pages;
    const { rows, ...leftovers } = await database.read(run);
    raw.records = reconcile(driver.attempts, rows.filter((row) => !probeOf([row]).length));
    raw.machine = { before, after: read(), lowestFreePercent: lowest, clientLagP99Ms: Math.round(lag.percentile(99) / 1e6) };
    const trial: TrialReport = {
      commit, way: { plainMs, databaseMs, differenceMs: Math.round((databaseMs - plainMs) * 10) / 10 },
      probe: reconcile(probes, probeOf(rows)), leftovers,
      links: figuresOf(driver.samples.filter((s) => s.class === "read" && s.path === "/api/data-request")), notMeasured: NOT_MEASURED,
    };
    return { raw, trial, verdict: judgeTrial(scenario, raw, trial), samples: driver.samples };
  } finally {
    clearInterval(timer);
    process.off("SIGINT", interrupted).off("SIGTERM", interrupted);
    driver.close();
  }
}

const OF_THE_WAY = ["SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"];
/** Our own words as they are; of everything else only name and code, because a database error can hold the address. */
export function spoken(error: unknown): string {
  if (error instanceof TrialRefusedError || error instanceof ForbiddenTargetError) return error.message;
  const code = String((error as { code?: unknown } | null)?.code);
  return `load trial failed: ${errorName(error)} ${sqlState(error) ?? (OF_THE_WAY.includes(code) ? code : "no code")}`;
}

export function report(folder: string, startedAt: string, { raw, trial, verdict, samples }: Awaited<ReturnType<typeof runTrial>>, databaseAddress: string): string {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `trial-${startedAt.replaceAll(":", "")}`);
  const save = (name: string, text: string) => writeFileSync(name, withoutAddress(text, databaseAddress));
  save(`${file}.json`, JSON.stringify({ startedAt, node: process.version, computer: computer(), runtime: "Workers, on the host", scenario: TRIAL, raw, trial, verdict }, null, 2));
  save(`${file}.csv`, ["at_ms,class,status,ms,outcome,cache,path", ...samples.map((s) => `${Math.round(s.at)},${s.class},${s.status},${s.ms.toFixed(1)},${s.outcome},${s.class === "page" ? s.cache ?? "" : ""},${s.path ?? ""}`)].join("\n"));
  return `${file}.json`;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, commit: { type: "string" } } });
  const onlyEmpty = positionals.length === 1 && positionals[0] === "empty" && !values.out && !values.commit;
  if (!onlyEmpty && (positionals.length || !values.out || !/^[0-9a-f]{40}$/.test(values.commit ?? ""))) throw new TrialRefusedError("usage: trial.ts --commit <40 characters> --out <directory>, or: trial.ts empty");
  try { refuseSettingsFiles(); } catch (error) { throw new TrialRefusedError((error as Error).message); } // Its words name a file.
  const databaseAddress = process.env[TRIAL_DATABASE];
  const database = openTrialDatabase(databaseAddress);
  if (onlyEmpty) {
    await database.requireEmpty();
    return console.log("EMPTY: a database made for a trial, this login can only read, no row of anybody");
  }
  const address = trialAddress();
  const { freePercent } = machine();
  if (!(freePercent >= MIN_FREE_PERCENT)) throw new TrialRefusedError(`free memory ${freePercent} %: not started below ${MIN_FREE_PERCENT} %`);
  const startedAt = new Date().toISOString();
  const done = await runTrial({ address, database, commit: values.commit! });
  const file = report(values.out!, startedAt, done, databaseAddress!);
  const { way, commit } = done.trial;
  console.log([`trial on the host, built from ${commit}: ${describe(done.verdict)}`,
    `way to the database: ${way.databaseMs} ms with a connection and SELECT 1, ${way.plainMs} ms without, ${way.differenceMs} ms between them`,
    `not measured: ${NOT_MEASURED.join(", ")}`, file].join("\n"));
  process.exitCode = done.verdict.verdict === "passed" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(spoken(error));
    process.exitCode = 1;
  });
}
