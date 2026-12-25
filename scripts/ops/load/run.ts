/**
 * YL-076: one scenario against the production build on this computer, then a raw report and its verdict.
 *   pnpm exec tsx scripts/ops/load/run.ts <scenario> --out <directory> [--scale 0.05] [--worker]
 *   pnpm exec tsx scripts/ops/load/run.ts list
 * --worker: against the Worker build (`.open-next`) in the Workers runtime instead of `next start`.
 * There is no option for an address: the tool starts the site itself and talks to that process only.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, totalmem } from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { MAIL_PROVIDER, type MailProvider } from "../../../src/data/mail-provider-switch";
import { openRoleDatabase } from "../../../tests/helpers/role-database";
import { type Mail, otherThan, startBoxes } from "../rehearsal/mailbox";
import { createDriver, wait } from "./driver";
import { evaluate, figuresOf, type Machine, type RawReport, reconcile, type RequestClass, type Verdict } from "./evaluate";
import { SCENARIOS, type Scenario } from "./scenarios";
import { acceptedOf, attemptsSpent, byRecoveryPage, openMails, readMailKinds, readMails, readQueue, readRows, setFault, siteSettings, startPostgres, startSite, startWire } from "./stand";

export const MIN_FREE_PERCENT = 45;
/** Unknown is NaN, which no limit accepts. */
export const freeOnMac = (text: string) => Number(/free percentage: (\d+)%/.exec(text)?.[1] ?? NaN);
export const freeOnLinux = (text: string) => {
  const kib = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text)?.[1] ?? NaN);
  return Math.round((100 * kib("MemAvailable")) / kib("MemTotal"));
};
export function machine(): Machine {
  const freePercent = process.platform === "darwin" ? freeOnMac(execFileSync("memory_pressure", ["-Q"], { encoding: "utf8" }))
    : process.platform === "linux" ? freeOnLinux(readFileSync("/proc/meminfo", "utf8")) : NaN;
  return { load: Math.round(loadavg()[0] * 10) / 10, freePercent };
}
/** What the times were measured on. A build machine is not the later host. */
export const computer = () => ({
  processor: cpus()[0]?.model ?? "unknown", cores: cpus().length, memoryMiB: Math.round(totalmem() / 1_048_576),
  system: `${process.platform} ${process.arch} ${release()}`, image: [process.env.ImageOS, process.env.ImageVersion].filter(Boolean).join(" ") || "none",
});

const MAIL_RUN = { headers: { authorization: "Bearer load-test-only-mail-secret" } };
const timed = (ms: readonly number[]) => figuresOf(ms.map((value) => ({ ms: value, outcome: "ok" as const, status: 0 })));

export async function runScenario(scenario: Scenario, { scale = 1, read = machine, command, sender = MAIL_PROVIDER, databaseUrl, way, mailEverySeconds = 10 }: { /** See the driver. */ way?: readonly string[]; mailEverySeconds?: number; sender?: MailProvider; /** A throw-away server that is already there. */ databaseUrl?: string; scale?: number; read?: () => Machine; command?: readonly string[] } = {}) {
  const before = read();
  if (scenario.quotaUsedUp && new Date(Date.now() + 86_400_000).getUTCDate() === 1) throw new Error("not on the last day of a month");
  if (scenario.quotaOfDay && new Date().getUTCHours() === 23) throw new Error("not in the last hour of a day in UTC");
  const closers: (() => Promise<unknown>)[] = [];
  const raw: RawReport = { scenario: scenario.id, sender, scale, stopped: null };
  const stop = (why: string) => { raw.stopped ??= why; };
  let timer: ReturnType<typeof setInterval> | undefined;
  const interrupted = () => stop("interrupted"); // Ends the run in order: nothing is left running.
  process.once("SIGINT", interrupted).once("SIGTERM", interrupted);
  try {
    const postgres = databaseUrl ? { url: databaseUrl, stop: async () => {} } : await startPostgres();
    closers.push(postgres.stop);
    process.env.ATTRIBUTION_TEST_DATABASE_URL = postgres.url;
    const database = await openRoleDatabase("t_load");
    closers.push(database.close);
    const mails: Mail[] = [];
    const boxes = await startBoxes((mail) => mails.push(mail));
    closers.push(boxes.google.stop, boxes.sendgrid.stop);
    const [box, otherBox] = [boxes[sender], boxes[otherThan(sender)]];
    const wire = await startWire(Number(new URL(postgres.url).port));
    closers.push(wire.stop);
    const settings = siteSettings({ url: `postgres://127.0.0.1:${wire.port}/t_load_db`, schema: "t_load", role: database.role as Record<"intake" | "mail" | "purge" | "tally", string> }, "");
    const site = await startSite({
      ...Object.fromEntries(["LOAD_WIRE", "LOAD_ONE_BY_ONE", "LOAD_TURN", "LOAD_PULSE", "LOAD_SQUEEZE"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
      ...settings.base, ...boxes.google.settings, ...boxes.sendgrid.settings, // Both senders are set up; only the one of the build may be asked.
      ...(scenario.quotaUsedUp ? settings.quotaUsedUp : scenario.quotaOfDay ? settings.quotaOfDay : {}),
    }, command);
    closers.push(site.stop);
    const driver = createDriver(site.address, { run: `r${Date.now().toString(36)}`, way });
    closers.push(async () => driver.close());

    await driver.warmUp();
    const warm = await site.collect();
    site.seen.queryMs.length = site.seen.waitMs.length = site.seen.peakMb = 0;
    const controls = { wire, box, admin: database.admin };
    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    let lowest = before.freePercent;
    let faultOn = false;
    let mailRests = false;
    let judged = 0;
    let ticks = 0;
    const queue = { longest: 0, oldestSeconds: 0 };
    let mailRun: Promise<unknown> = Promise.resolve();
    timer = setInterval(() => {
      ticks += 1;
      if (site.ended()) stop("the site's process ended");
      if (ticks % 5 === 0) {
        const free = read().freePercent;
        lowest = Math.min(lowest, free);
        if (free < MIN_FREE_PERCENT) stop(`free memory ${free} %`);
      }
      if (ticks % mailEverySeconds === 0 && scenario.writes && !mailRests) {
        mailRun = Promise.all([driver.send("mail-run", "/api/mail", MAIL_RUN), readQueue(database.admin)]).then(([, now]) => {
          queue.longest = Math.max(queue.longest, now.waiting);
          if (now.waiting) queue.oldestSeconds = Math.max(queue.oldestSeconds, Math.round(now.oldestSeconds));
        }, () => stop("the mail queue could not be read"));
      }
      if (ticks % 30 === 0) {
        const latest = driver.samples.slice(judged);
        judged = driver.samples.length;
        const bad = latest.filter((s) => s.class !== "mail-run" && s.outcome !== "ok" && s.outcome !== "refused").length;
        if (!faultOn && bad > latest.length * 0.05) stop(`${bad} of ${latest.length} answers in 30 seconds were unwanted errors`);
      }
      if (raw.stopped !== null) driver.stop();
    }, 1_000);

    if (scenario.fault) await setFault(scenario.fault, faultOn = true, controls);
    const work = (async () => {
      for (let round = 0; round < (scenario.readsAtOnce?.rounds ?? 0) && raw.stopped === null; round += 1) await driver.readsAtOnce(scenario.readsAtOnce!.count);
      const plans = scenario.writes ?? [];
      await wait((scenario.writesAfterSeconds ?? 0) * scale * 1_000);
      // Side by side, except in the capacity trial: there the order decides who meets the ceiling.
      if (scenario.readsAtOnce) for (const plan of plans) await driver.write(plan);
      else await Promise.all(plans.map((plan) => driver.write(plan)));
    })();
    const visited = scenario.visitors ? await driver.visit(scenario.visitors, { scale }) : undefined;
    await work;
    let openInFault: string[] = [];
    if (scenario.fault) {
      mailRests = true; // A run that began now could leave a mail open after the count below.
      await mailRun; // One on its way still belongs to the fault.
      await wait(1_200); // The site's last times of the database arrive once a second.
      const rows = await readRows(database.admin);
      const receipts = new Set(driver.attempts.filter((one) => one.outcome === "accepted").map((one) => one.key));
      const lost = (kind: string) => rows.filter(({ key }) => key.startsWith(`${kind}:`) && !receipts.has(key)).length;
      raw.during = {
        accepted: receipts.size, lostContact: lost("contact"), lostRequest: lost("request"),
        queryP50Ms: timed(site.seen.queryMs).p50Ms, mailsAsked: box.tried(), mailsSent: mails.length, mailsOpen: (openInFault = await openMails(database.admin)).length,
        attemptsSpent: await attemptsSpent(database.admin),
      };
      await setFault(scenario.fault, false, controls);
      faultOn = mailRests = false;
      judged = driver.samples.length;
    }
    if (scenario.sendAgain) for (let round = 0; round < 2 && driver.openSubmissions() && raw.stopped === null; round += 1) await driver.sendAgain();
    const quietFrom = performance.now();
    while (raw.stopped === null && performance.now() - quietFrom < (scenario.visitors?.quietSeconds ?? 0) * scale * 1_000) await wait(250);
    const quietSeconds = (performance.now() - quietFrom) / 1_000;
    clearInterval(timer);
    await mailRun;
    lag.disable();
    const emptyQueue = async () => { for (let i = 0; i < 20 && (await readQueue(database.admin)).waiting > 0; i += 1) await driver.send("mail-run", "/api/mail", MAIL_RUN); };
    if (scenario.writes && !site.ended() && !scenario.quotaUsedUp) await emptyQueue();
    if (scenario.fault === "mail-503" && sender === "google" && !site.ended()) {
      // An open outcome after the fault would be a finding, not to be settled away.
      const later = (await openMails(database.admin)).filter((id) => !openInFault.includes(id));
      if (later.length) stop(`${later.length} mails were left open after the fault was over`);
      // The only case with an open outcome that is meant: a quarter of an hour passes, and a person does what the page says.
      await database.admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '20 minutes' WHERE delivered_at IS NULL");
      const { rows } = await database.admin.query<{ id: string }>("SELECT id::text FROM event_outbox WHERE delivered_at IS NULL AND send_started_at IS NOT NULL AND event_type = 'lead_internal_route'");
      if (rows.length) await byRecoveryPage(database.mail, "t_load", "release it", rows.map(({ id }) => id));
      for (let i = 0; i < 40 && (await readQueue(database.admin)).unknown > 0; i += 1) await driver.send("mail-run", "/api/mail", MAIL_RUN);
      await emptyQueue();
    }
    if (site.seen.blocked) stop(`the site tried ${site.seen.blocked} times to leave this computer; the wall refused it`);
    if (otherBox.asked()) stop(`the site asked the other mail sender ${otherBox.asked()} times`);
    if (box.unread()) stop(`${box.unread()} mails or requests nobody could read`);

    if (visited) raw.sessions = { peak: visited.peak, heldSeconds: visited.heldSeconds, quietSeconds, perSecond: visited.perSecond, locales: visited.locales };
    const classes = new Set(driver.samples.map((s) => s.class));
    raw.figures = Object.fromEntries([...classes].map((name: RequestClass) => [name, figuresOf(driver.samples.filter((s) => s.class === name))]));
    raw.legal = driver.legal;
    raw.pages = driver.pages;
    if (!site.ended()) {
      const after = await site.collect();
      raw.memory = { warmMb: warm.mb, afterMb: after.mb, peakMb: site.seen.peakMb, rssWarmMb: warm.rssMb, rssAfterMb: after.rssMb };
    }
    raw.records = reconcile(driver.attempts, await readRows(database.admin));
    const accepted = await acceptedOf(database.admin, mails);
    raw.mails = await readMails(database.admin, accepted);
    raw.mailKinds = await readMailKinds(database.admin, accepted);
    raw.separate = { queryMs: timed(site.seen.queryMs), waitMs: timed(site.seen.waitMs), queue };
    raw.machine = { before, after: read(), lowestFreePercent: lowest, clientLagP99Ms: Math.round(lag.percentile(99) / 1e6) };
    return { raw, verdict: evaluate(scenario, raw), samples: driver.samples, log: Object.fromEntries(site.seen.log) };
  } finally {
    clearInterval(timer);
    process.off("SIGINT", interrupted).off("SIGTERM", interrupted);
    for (const close of closers.reverse()) await close().catch(() => {});
  }
}

export const describe = ({ verdict, checks, why }: Verdict) =>
  [`${verdict.toUpperCase()}${why.length ? ` (${why.join("; ")})` : ""}`, ...checks.map((c) => `${c.ok ? "ok " : "RED"} ${c.name}: ${c.measured} (limit ${c.limit})`)].join("\n");

async function main() {
  // Taken out first: what is read below stays word for word what tests/load-target.test.ts holds, no option for an address.
  const args = process.argv.slice(2).filter((one) => one !== "--worker");
  const worker = args.length < process.argv.length - 2;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { out: { type: "string" }, scale: { type: "string", default: "1" } } });
  if (positionals.length === 1 && positionals[0] === "list") return console.log(SCENARIOS.map((one) => one.id).join("\n"));
  const scenario = SCENARIOS.find((one) => one.id === positionals[0]);
  const scale = Number(values.scale);
  if (!scenario || positionals.length !== 1 || !values.out || !(scale > 0 && scale <= 1)) {
    throw new Error(`usage: run.ts <${SCENARIOS.map((one) => one.id).join(" | ")}> --out <directory> [--scale 0..1] [--worker]`);
  }
  const state = machine();
  if (!(state.freePercent >= MIN_FREE_PERCENT)) throw new Error(`free memory ${state.freePercent} %: not started below ${MIN_FREE_PERCENT} %`);
  const startedAt = new Date().toISOString();
  const { raw, verdict, samples, log } = await runScenario(scenario, { scale, ...(worker ? { command: [path.join(import.meta.dirname, "worker-site.mjs")] } : {}) });
  mkdirSync(values.out, { recursive: true });
  const file = path.join(values.out, `${scenario.id}-${startedAt.replaceAll(":", "")}`);
  writeFileSync(`${file}.json`, JSON.stringify({ startedAt, node: process.version, computer: computer(), commit: process.env.LOAD_COMMIT ?? null, runtime: worker ? "Workers" : "Node", scenario, raw, verdict, log }, null, 2));
  writeFileSync(`${file}.csv`, ["at_ms,class,status,ms,outcome,cache,path", ...samples.map((s) => `${Math.round(s.at)},${s.class},${s.status},${s.ms.toFixed(1)},${s.outcome},${s.class === "page" ? s.cache ?? "" : ""},${s.path ?? ""}`)].join("\n"));
  console.log(`${scenario.id}${worker ? " in the Workers runtime" : ""}, mail sender ${raw.sender}: ${describe(verdict)}\n${file}.json`);
  process.exitCode = verdict.verdict === "passed" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "load tool failed");
    process.exitCode = 1;
  });
}
