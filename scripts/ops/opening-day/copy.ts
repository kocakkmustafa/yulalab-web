/**
 * The checks of the opening day, tried on a copy of the site on this computer: the built site with every form and both counts on,
 * a database of its own with every migration, pretended mail senders and a pretended GitHub, all thrown away afterwards (the
 * stand of the opening rehearsal). There is no option for an address. docs/operations/opening-day.md
 *
 *   env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) pnpm build      with YULA_BUILD_SHA=<commit>
 *   pnpm exec tsx scripts/ops/opening-day/copy.ts --out <directory> [--part walk,alarm,counts,round] [--worker]
 *
 * walk: reading.mjs over the copy, green; then over a copy with closed forms, which must be red.
 * alarm: the real watcher asks the copy while a mail stands still, a timed run is late and the site is away, and each is well again.
 * counts: visitors with a known number of visits, then the three reports as they are run on the day.
 * round: the 72 hours on a clock that runs ahead; then once more with a mail that stands still, which must end it red.
 * --worker: against the Worker build (`.open-next`) in the Workers runtime, not `next start`.
 * Exit 0 all as expected, 1 not.
 */
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import type { Browser } from "@playwright/test";
import { ALARM_REPO, FakeGithub, SITE_REPO, TOKENS } from "../../../tests/helpers/fake-github";
import { HOLD_MINUTES, LIMITS, MAIL_HOLD_MINUTES, runAlarm } from "../job-alarm.mjs";
import { SELF, WATCHED } from "../job-heartbeat.mjs";
import { madeUpAddress, wait } from "../load/driver";
import { refuseSettingsFiles, startPostgres } from "../load/stand";
import { type Check, check } from "../rehearsal/record";
import { senderIn } from "../rehearsal/run";
import { type Day, HEALTH_SECRET, openBrowser, openDay, openPerson, SITE } from "../rehearsal/stage";

/** Loaded as they are: opening-reading.mjs waits at its top, which a module that tsx turns around may not. */
const tools = async () => ({ ...await import("./reading.mjs"), ...await import("./round.mjs") });
const ROOT = path.resolve(import.meta.dirname, "../../..");
const MINUTE = 60_000;
const COMMIT = process.env.YULA_BUILD_SHA ?? "";
const PARTS = ["walk", "alarm", "counts", "round"] as const;
type Part = { checks: Check[]; lines: string[] };
const same = (name: string, got: readonly string[], want: readonly string[]) => check(name, JSON.stringify(got) === JSON.stringify(want), got.join("; ") || "nothing");

/** Time passes for everything that lies in the queue; the site reads the ages with the clock of the database. */
const older = (day: Day, minutes: number) => day.database.admin.query(
  `UPDATE event_outbox SET created_at = created_at - $1 * interval '1 minute', send_started_at = send_started_at - $1 * interval '1 minute',
     delivered_at = delivered_at - $1 * interval '1 minute', purge_at = purge_at - $1 * interval '1 minute'`, [minutes]);

/** Somebody writes to us; nobody calls the mail run, so its note waits. */
const wrote = async (day: Day) => {
  const { word, status } = await day.submit("contact");
  if (word !== "accepted") throw new Error(`the message was not taken: ${status}`);
};

async function walk(day: Day, out: string): Promise<Part> {
  const { readDay, report, verdict } = await tools();
  const open = await day.start();
  const groups = await readDay(open.address, { expectSha: COMMIT, secret: HEALTH_SECRET });
  writeFileSync(path.join(out, "walk.md"), report(groups, { origin: "the copy", commit: COMMIT, at: new Date().toISOString() }));
  const { result, red } = verdict(groups);
  const closed = verdict(await readDay((await day.start({ LEADS_ENABLED: "0" })).address, { expectSha: COMMIT, secret: HEALTH_SECRET }));
  const stored = (await day.database.admin.query<{ n: number }>("SELECT (SELECT count(*) FROM leads)::int + (SELECT count(*) FROM data_requests)::int + (SELECT count(*) FROM event_outbox)::int AS n")).rows[0].n;
  return {
    checks: [
      check("every address as expected", result === "green", red.slice(0, 8).map((one) => `${one.path}: ${one.problems.join(", ")}`).join("; ") || "green"),
      same("with closed forms exactly the intake is red", closed.red.map(({ group, path: where }) => `${group} ${where}`), ["intake /api/leads", "intake /api/data-request"]),
      check("the walks left nothing behind", stored === 0, `${stored} records`),
    ],
    lines: groups.map(({ id, rows }) => `${id}: ${rows.length} asked`),
  };
}

async function alarm(day: Day): Promise<Part> {
  let site = await day.start();
  day.front.show(site.address);
  const github = new FakeGithub(new Date());
  const codes: number[] = [];
  let away = false;
  let late = "";
  const jobs = () => WATCHED.filter(({ workflow }) => workflow !== late).forEach(({ workflow }) => github.addRun(github.siteRuns, workflow, "success"));
  const ask = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    return url.origin === SITE ? fetch(new URL(url.pathname, away ? site.address : day.front.address), init) : github.fetch(input, init);
  };
  let minute = 0;
  /** One run of the watcher every 15 minutes, as its timer does; the second watcher every three hours. */
  const pass = async (minutes: number) => {
    for (const end = minute + minutes; minute < end;) {
      minute += 15;
      github.now = new Date(+github.now + 15 * MINUTE);
      await older(day, 15);
      if (minute % 360 === 0) jobs();
      const code = await runAlarm({
        root: ROOT, repo: SITE_REPO, token: TOKENS.site, now: github.now, fetchImpl: ask as typeof fetch, sleep: async () => undefined, log: () => undefined, error: () => undefined,
        env: { YULA_JOBS_BASE_URL: SITE, YULA_HEALTH_SECRET: HEALTH_SECRET, YULA_ALARM_REPOSITORY: ALARM_REPO, YULA_ALARM_TOKEN: TOKENS.alarm },
      });
      codes.push(code);
      github.addRun(github.siteRuns, SELF, code ? "failure" : "success");
      await github.runRelay();
      if (minute % 180 === 15) await github.runWatch();
    }
  };
  /** What came to the person since the last look. */
  const news = () => github.mailbox.splice(0);
  const checks: Check[] = [];
  github.addRun(github.siteRuns, SELF, "success");
  jobs();
  await github.runWatch();
  await pass(180);
  checks.push(same("three quiet hours: nobody is told anything", news(), []));

  await wrote(day);
  await pass(LIMITS.waiting - 15);
  checks.push(same("the mail run stands still, still inside its limit", news(), []));
  await pass(30);
  checks.push(same("stalled: one alarm", news(), ["Alarm: Timed jobs: Mail"]));
  await pass(180);
  checks.push(same("it goes on: no second alarm", news(), []));
  const left = await day.emptyQueue();
  await pass(MAIL_HOLD_MINUTES);
  checks.push(same("the mail has left, still inside the twelve hours", news(), []), check("the mail left", left === 0, `${left} wait`));
  await pass(15);
  checks.push(same("recovered: one word", news(), ["Well again: Timed jobs: Mail"]));

  late = "mail-drain.yml";
  const gap = WATCHED.find(({ workflow }) => workflow === late)!.maxGapMinutes;
  await pass(Math.ceil(gap / 15) * 15 + 15);
  checks.push(same("late: a timed run did not come", news(), ["Alarm: Timed jobs: Mail, backup run"]));
  late = "";
  jobs();
  await pass(HOLD_MINUTES + 15);
  checks.push(same("it came again", news(), ["Well again: Timed jobs: Mail, backup run"]));

  await site.stop();
  away = true;
  await pass(15);
  checks.push(same("the site is away", news(), ["Alarm: Timed jobs: Site"]));
  site = await day.start();
  await pass(HOLD_MINUTES + 15);
  checks.push(same("the site is back", news(), ["Well again: Timed jobs: Site"]));
  checks.push(check("the chain itself was never broken", codes.every((code) => code === 0), `${codes.length} runs, ${codes.filter(Boolean).length} red`));
  return { checks, lines: [`${codes.length} runs of the watcher over ${Math.round(minute / 60)} hours of its clock. The mails are those of a pretended GitHub: that a real one arrives is shown only by the test alarm of the day.`] };
}

async function counts(day: Day, browser: Browser): Promise<Part> {
  day.front.show((await day.start()).address);
  const stored = async () => (await day.database.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM attributions")).rows[0].n;
  const ran = promisify(execFile);
  /** As the day runs it: the program itself, with the login that may only read the totals. */
  const ask = async (name: string) => (await ran(process.execPath, ["--import", "tsx", `scripts/ops/${name}-report.ts`], {
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", YULA_COUNT_DATABASE_URL: day.as(day.database.role.count), YULA_DATABASE_SCHEMA: day.on.YULA_DATABASE_SCHEMA },
  })).stdout;
  const before = await ask("visit");
  const VISITORS = [
    { answer: "yes", pages: ["/projects/lifeos", "/projects/ostinato", "/projects/lifeos"] }, { answer: "yes", pages: ["/projects/lifeos"] },
    { answer: "no", pages: ["/projects/lifeos", "/projects/ostinato"] },
  ] as const;
  let messages = 0;
  const silent: number[] = [];
  for (const [i, { answer, pages }] of VISITORS.entries()) {
    const person = await openPerson(browser, day, { locale: "en", from: madeUpAddress(300 + i) });
    try {
      for (const [nr, one] of pages.entries()) {
        await (nr === 0 ? person.open(one, answer) : person.go(one));
        await person.page.locator("h1").first().waitFor();
        if (answer === "yes") messages += 1;
        for (const until = performance.now() + 15_000; await stored() < messages && performance.now() < until;) await wait(100);
      }
      await wait(500);
      if (answer === "no") silent.push(person.counted.length);
    } finally {
      await person.close();
    }
  }
  const text = await ask("visit");
  const lines = text.split("\n").filter((line) => /^\d{4}-\d\d-\d\d /.test(line)).map((line) => line.slice(10).trim().replace(/\s+/g, " "));
  const [speed, due] = [await ask("field-speed"), await ask("purge-count")];
  return {
    checks: [
      check("before the first visitor the report says so", before.includes("no visit stored"), "no visit stored"),
      same("the first totals are the visits that were made", lines, ["any event 2 visits 4 messages", "product_view · lifeos 2 visits 3 messages", "product_view · ostinato 1 visits 1 messages"]),
      same("whoever said no sent nothing", silent.map(String), ["0"]),
      check("the speed report shows no figure of so few visitors", !/p75/.test(speed), speed.split("\n")[0]),
      check("nothing is past its period, and every table was read", due.includes("A deletion now would take 0 rows. ZERO: every table was read."), due.trim().split("\n").at(-1)),
    ],
    lines: ["The query behind the totals: `visit_totals(30)`, asked by `scripts/ops/visit-report.ts` with the count login."],
  };
}

async function round(day: Day, out: string): Promise<Part> {
  const { runRound } = await tools();
  const site = await day.start();
  day.front.show(site.address);
  const play = async (name: string, at: (minutes: number) => Promise<unknown> = async () => undefined) => {
    const file = path.join(out, `${name}.json`);
    rmSync(file, { force: true });
    const from = Date.now();
    let minutes = 0;
    const code = await runRound({
      origin: site.address, commit: COMMIT, file, secret: HEALTH_SECRET, say: () => undefined, now: () => new Date(from + minutes * MINUTE),
      sleep: async (ms) => { minutes += ms / MINUTE; await at(minutes); },
    });
    return { code, readings: (JSON.parse(readFileSync(file, "utf8")) as { readings: { name: string; result: string; red: string[] }[] }).readings };
  };
  const clean = await play("round-clean");
  const fault = await play("round-fault", async (minutes) => {
    if (minutes !== 300) return;
    await wrote(day);
    await older(day, LIMITS.waiting + 5);
  });
  return {
    checks: [
      same("72 clean hours: five green readings", [String(clean.code), ...clean.readings.map(({ name, result }) => `${name} ${result}`)], ["0", "15 min green", "1 h green", "6 h green", "24 h green", "72 h green"]),
      same("a mail that stands still ends the round at 6 h", [String(fault.code), ...fault.readings.map(({ name, result }) => `${name} ${result}`)], ["1", "15 min green", "1 h green", "6 h red"]),
      check("and only the queue is red", fault.readings.at(-1)?.red.every((one) => one.startsWith("/api/health/jobs")) === true, fault.readings.at(-1)?.red.join("; ")),
    ],
    lines: ["The hours passed on a clock of the trial; every reading was a whole walk."],
  };
}

async function main() {
  const { values: { out, part, worker = false } } = parseArgs({ options: { out: { type: "string" }, part: { type: "string" }, worker: { type: "boolean" } } });
  const wanted = part?.split(",") ?? [...PARTS];
  if (!out || wanted.some((one) => !(PARTS as readonly string[]).includes(one)) || !/^[0-9a-f]{40}$/.test(COMMIT)) throw new Error("usage: YULA_BUILD_SHA=<commit of the build> copy.ts --out <directory> [--part walk,alarm,counts,round] [--worker]");
  refuseSettingsFiles();
  mkdirSync(out, { recursive: true });
  const sender = senderIn(readFileSync(path.join(ROOT, "src/data/mail-provider-switch.ts"), "utf8"));
  const postgres = await startPostgres();
  const browser = wanted.includes("counts") ? await openBrowser() : null;
  const text = [`# The checks of the opening day on a copy`, `Commit ${COMMIT}, ${new Date().toISOString()}, ${worker ? "in the Workers runtime" : "under Node"}. Made-up people, a throwaway database, pretended mail senders and a pretended GitHub on one computer.`];
  let red = 0;
  try {
    for (const name of PARTS.filter((one) => wanted.includes(one))) {
      const from = performance.now();
      const day = await openDay({ name: `day_${name}`, postgres: postgres.url, sender, traces: out, ...(worker ? { worker, command: [path.join(ROOT, "scripts/ops/load/worker-site.mjs")] } : {}) });
      let done: Part;
      try {
        done = await (name === "walk" ? walk(day, out) : name === "alarm" ? alarm(day) : name === "counts" ? counts(day, browser!) : round(day, out));
        done.checks.push(check("nothing left this computer", day.blocked() === 0 && day.elsewhere.length === 0, `${day.blocked()} refused, ${day.elsewhere.length} asked elsewhere`));
      } catch (error) {
        done = { checks: [check("came to its end", false, error instanceof Error ? error.message.slice(0, 600) : "broke off")], lines: day.log().slice(-10) };
      } finally {
        await day.close();
      }
      const bad = done.checks.filter(({ ok }) => !ok);
      red += bad.length;
      console.log(`${name}: ${bad.length} red of ${done.checks.length} checks, ${Math.round((performance.now() - from) / 1_000)} s`);
      for (const one of bad) console.log(`- ${one.name}: ${one.says}`);
      text.push(`## ${name}: ${bad.length ? "RED" : "as expected"}`, done.checks.map((one) => `- ${one.ok ? "ok" : "RED"}: ${one.name} (${one.says})`).join("\n"), done.lines.join("\n"));
      writeFileSync(path.join(out, "copy.md"), `${text.join("\n\n")}\n`);
    }
  } finally {
    await browser?.close();
    await postgres.stop();
  }
  return red ? 1 : 0;
}

main().then((code) => process.exit(code), (error: unknown) => { console.error(error instanceof Error ? error.message : "the trial failed"); process.exit(1); });
