import { execFile, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/jobs/route";
import { getPool, resetPool } from "@/server/db";
import { readJobAges } from "@/server/job-ages";
import type { StaffNoticeSetup } from "@/server/staff-notice";
import { ALARM_ON, FAULT_MINUTES, SILENT_MINUTES } from "../scripts/ops/alarm-repository/alarm.mjs";
import { KEYS, LIMITS, PROBLEMS, readSettings, REPEAT_RED_MINUTES, runAlarm, SECOND_WATCHER_MINUTES, siteStates, workflowState } from "../scripts/ops/job-alarm.mjs";
import { SELF, WATCHED } from "../scripts/ops/job-heartbeat.mjs";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { ALARM_REPO, FakeGithub, PERSON, SITE_REPO, TOKENS } from "./helpers/fake-github";
import { tolerateServerTermination } from "./helpers/pool-termination";

/**
 * YL-077: the whole chain of the job alarm. A real database with the repository's own migrations and logins, the real
 * route read with the `mail` login, the real watcher, and the two real scripts of the private repository; only GitHub's
 * network is pretended (helpers/fake-github.ts). What this cannot prove is that GitHub's mail reaches a person: the
 * test alarm of docs/operations/job-alarms.md does.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const DB = "t_ja_db";
const SCHEMA = "t_ja";
const ROLE = { owner: "t_ja_owner", intake: "t_ja_intake", mail: "t_ja_mail", purge: "t_ja_purge", count: "t_ja_count", tally: "t_ja_tally", viewowner: "t_ja_viewowner" };
const SECRET = "health-secret-for-tests";
const SITE = "https://site.example";
const PRIVATE = "eve.private@example.test";
const MINUTE = 60_000;

// A day on this clock is a hundred real runs. A test that is cut off would go on writing into the next one's database.
vi.setConfig({ testTimeout: 120_000 });

let root: Pool;
let admin: Pool;
let closing = false;
let workflows: string;

const url = (user?: string) => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  parsed.pathname = `/${DB}`;
  if (user) Object.assign(parsed, { username: user, password: "" });
  if (user === ROLE.owner) parsed.searchParams.delete("options");
  return parsed.toString();
};
const open = (connectionString: string) => tolerateServerTermination(new Pool({ connectionString, max: 2 }), () => closing);
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${Object.values(ROLE).join(", ")}`);
const clear = () => admin.query("DELETE FROM event_outbox; DELETE FROM data_requests");

/** One mail row, its times given as minutes before now. */
async function mail(created: number, { type = "lead_internal_route", payload = {}, attempts = 0, started = null as number | null, delivered = null as number | null, request = null as string | null } = {}) {
  await admin.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, attempts, created_at, send_started_at, delivered_at)
     VALUES ($1, coalesce($2::uuid, gen_random_uuid()), $3, $4, now() - $5 * interval '1 minute', now() - $6 * interval '1 minute', now() - $7 * interval '1 minute')`,
    [type, request, JSON.stringify(payload), attempts, created, started, delivered]);
}
/** One data request; `due`: minutes past its deletion date. */
async function request(state: string, due: number): Promise<string> {
  const { rows } = await admin.query(
    `INSERT INTO data_requests (email, request_type, product, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, created_at, purge_at)
     VALUES ($1, 'delete', 'lifeos', $2, CASE WHEN $2 = 'pending' THEN md5(random()::text) || md5(random()::text) END, 'k1',
             now() - interval '29 days', now() - interval '40 days', now() - $3 * interval '1 minute') RETURNING id`, [PRIVATE, state, due]);
  await admin.query("UPDATE data_requests SET purge_at = now() - $2 * interval '1 minute' WHERE id = $1", [rows[0].id, due]);
  return rows[0].id;
}

beforeAll(async () => {
  // This file drops a database and roles by name: a local server only.
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(testDatabaseUrl(SCHEMA)).hostname);
  root = open(testDatabaseUrl("public"));
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
  for (const [name, role] of Object.entries(ROLE)) {
    await root.query(`CREATE ROLE ${role} ${name === "viewowner" ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${ROLE.count} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${ROLE.tally} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${ROLE.count} SET statement_timeout = '10s'`);
  admin = open(url());
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${ROLE.owner}`);
  await admin.query(`GRANT ${ROLE.viewowner} TO ${ROLE.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
    NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: url(ROLE.owner), YULA_MIGRATE_SCHEMA: SCHEMA,
    YULA_MIGRATE_INTAKE_ROLE: ROLE.intake, YULA_MIGRATE_MAIL_ROLE: ROLE.mail, YULA_MIGRATE_PURGE_ROLE: ROLE.purge,
    YULA_MIGRATE_COUNT_ROLE: ROLE.count, YULA_MIGRATE_TALLY_ROLE: ROLE.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: ROLE.viewowner,
  };
  await promisify(execFile)(process.execPath, [path.join(ROOT, "scripts/db/migrate.mjs"), "apply", "--throwaway-db", DB], { env });

  workflows = mkdtempSync(path.join(tmpdir(), "job-alarm-"));
  mkdirSync(path.join(workflows, ".github/workflows"), { recursive: true });
  for (const { workflow } of WATCHED) writeFileSync(path.join(workflows, ".github/workflows", workflow), "'on':\n  schedule:\n  - cron: '0 3 * * *'\n");

  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_MAIL_DATABASE_URL", url(ROLE.mail));
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", undefined);
  vi.stubEnv("YULA_PURGE_DATABASE_URL", undefined);
  vi.stubEnv("YULA_HEALTH_SECRET", SECRET);
}, 180_000);

afterAll(async () => {
  closing = true;
  await resetPool("mail");
  vi.unstubAllEnvs();
  await admin?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
  rmSync(workflows, { recursive: true, force: true });
});

describe("the ages, read with the login of the mail job", () => {
  const nothing = { waiting: null, summary: null, held: null, lastSent: null };
  beforeEach(clear);
  const ages = async () => readJobAges(await getPool("mail"), true);

  it("is all null for an empty queue", async () => {
    expect(await ages()).toEqual({ mail: nothing, purge: { on: true, overdue: null } });
  });

  it.each([
    ["the oldest waiting mail counts", async () => { await mail(50); await mail(7); }, { waiting: 50 }],
    ["a sent mail does not wait", async () => mail(90, { delivered: 80 }), { lastSent: 80 }],
    ["the place of a data request sent again is no sent mail", async () => { await mail(90, { delivered: 80 }); await mail(9, { type: "data_request_verification", delivered: 3, payload: { repeated: "true" } }); }, { lastSent: 80 }],
    ["notes for the daily summary have their own age", async () => { await mail(600, { payload: { deferred: "true" } }); await mail(500, { payload: { alert: "true" } }); }, { summary: 600 }],
    ["a verification put off for the daily budget is not late", async () => mail(700, { type: "data_request_verification", payload: { requestDeferred: "true" } }), { summary: 700 }],
    ["a mail with an unknown outcome is held", async () => mail(300, { started: 200, attempts: 1 }), { held: 200 }],
    ["a mail without attempts left is held", async () => mail(300, { attempts: 5 }), { held: 300 }],
    ["a verification with an unknown outcome is repeated by itself: it waits", async () => mail(40, { type: "data_request_verification", started: 30, attempts: 1 }), { waiting: 40 }],
  ])("%s", async (_, arrange, expected) => {
    await arrange();
    expect((await ages()).mail).toEqual({ ...nothing, ...expected });
  });

  // The note to us about a confirmed request, in every state of its switch (staff-notice.ts). The answers in this order:
  // switched off, on, on with a wrong address, on with the key for the provider's word "delivered".
  const ready = { state: "ready", to: () => "desk@example.test", eventsKey: null } as const;
  const SETUPS: StaffNoticeSetup[] = [
    { state: "off" }, ready, { state: "refused", problems: [] },
    { ...ready, eventsKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey },
  ];
  const NOTE = "data_request_staff_notice";
  const note = async (created: number, more: Parameters<typeof mail>[1] = {}) => mail(created, { type: NOTE, request: await request("verified", 0), ...more });
  it.each([
    ["has not left", () => note(5000), [{}, { waiting: 5000 }, { waiting: 5000 }, { waiting: 5000 }]],
    ["left, and nobody knows whether it arrived", () => note(300, { started: 200 }), [{ held: 200 }, { held: 200 }, { held: 200 }, { held: 200 }]],
    ["left, and the provider still has time to answer", () => note(300, { started: 60 }), [{ held: 60 }, { held: 60 }, { held: 60 }, {}]],
    ["was turned down after it left", () => note(300, { started: 60, attempts: 1 }), [{ held: 60 }, { held: 60 }, { held: 60 }, { held: 60 }]],
    ["has no attempts left", () => note(300, { attempts: 5 }), [{ held: 300 }, { held: 300 }, { held: 300 }, { held: 300 }]],
    ["arrived", () => note(300, { started: 200, delivered: 100 }), [{ lastSent: 100 }, { lastSent: 100 }, { lastSent: 100 }, { lastSent: 100 }]],
    ["belongs to a request that is gone, so no run sends it", () => mail(5000, { type: NOTE }), [{}, {}, {}, {}]],
  ])("a note to us that %s", async (_, arrange, expected) => {
    await arrange();
    const read = [];
    for (const setup of SETUPS) read.push((await readJobAges(await getPool("mail"), true, setup)).mail);
    expect(read).toEqual(expected.map((answer) => ({ ...nothing, ...answer })));
  });

  it("the route reads the switch itself, and a held note shows in both of its states", async () => {
    const seen = async () => {
      const answer = await GET(new Request(`${SITE}/api/health/jobs`, { headers: { authorization: `Bearer ${SECRET}` } }));
      return (await answer.json()).jobs.mail;
    };
    await note(400);
    expect(await seen()).toEqual(nothing);
    vi.stubEnv("STAFF_NOTICE_ENABLED", "1");
    vi.stubEnv("STAFF_NOTICE_TO", "desk@example.test");
    try {
      expect(await seen()).toEqual({ ...nothing, waiting: 400 });
      await note(300, { started: 200 });
      expect(await seen()).toEqual({ ...nothing, waiting: 400, held: 200 });
      vi.stubEnv("STAFF_NOTICE_ENABLED", "0");
      expect(await seen()).toEqual({ ...nothing, held: 200 });
    } finally {
      vi.stubEnv("STAFF_NOTICE_ENABLED", undefined);
      vi.stubEnv("STAFF_NOTICE_TO", undefined);
    }
  });

  const DAY = 1440;
  it.each([
    ["a sent mail past its 30 days", async () => mail(33 * DAY, { delivered: 33 * DAY - 1 }), 3 * DAY],
    ["a sent mail before its 30 days", async () => mail(29 * DAY, { delivered: 29 * DAY - 1 }), null],
    ["a request without a mail", async () => { await request("expired", 200); }, 200],
    ["a request whose mail is due later waits for the mail", async () => mail(31 * DAY, { type: "data_request_verification", delivered: 31 * DAY - 1, request: await request("expired", 9 * DAY) }), DAY],
    ["a verified request is kept on purpose, with its mail", async () => mail(35 * DAY, { type: "data_request_verification", delivered: 35 * DAY - 1, request: await request("verified", 5 * DAY) }), null],
  ])("deletion: %s", async (_, arrange, expected) => {
    await arrange();
    expect((await ages()).purge.overdue).toBe(expected);
  });

  it("the answer holds no address, id or count, and a refused right is no answer", async () => {
    await request("pending", 10);
    await mail(50, { payload: { to: PRIVATE } });
    const ask = () => GET(new Request(`${SITE}/api/health/jobs`, { headers: { authorization: `Bearer ${SECRET}` } }));
    expect(await (await ask()).text()).toMatch(/^\{"ok":true,"jobs":\{"mail":\{"waiting":50,"summary":null,"held":null,"lastSent":null\},"purge":\{"on":(true|false),"overdue":\d+\}\}\}$/);
    await admin.query(`REVOKE SELECT ON event_outbox FROM ${ROLE.mail}`);
    try {
      expect(await (await ask()).text()).toBe('{"ok":false,"status":"ages_unavailable"}');
    } finally {
      await admin.query(`GRANT SELECT ON event_outbox TO ${ROLE.mail}`);
    }
  });
});

/** Time passes in steps of 15 minutes; every step is one run of the watcher, every twelfth one of the second watcher. */
class World {
  github = new FakeGithub(new Date("2027-01-04T08:00:00Z"));
  /** Since when (minutes on this clock) something is not well; null: well. */
  waiting: number | null = null;
  held: number | null = null;
  overdue: number | null = null;
  siteDown = false;
  watcherRuns: "finishes" | "never" | "hangs" = "finishes";
  secondWatcherRuns = true;
  jobs = new Map(WATCHED.map(({ workflow }) => [workflow, "success" as "success" | "failure" | "never starts"]));
  minute = 0;
  codes: number[] = [];
  output: string[] = [];
  env: Record<string, string> = {
    YULA_JOBS_BASE_URL: SITE, YULA_HEALTH_SECRET: SECRET, YULA_ALARM_REPOSITORY: ALARM_REPO, YULA_ALARM_TOKEN: TOKENS.alarm,
  };

  constructor() {
    this.github.addRun(this.github.siteRuns, SELF, "success");
    this.startJobs();
  }

  startJobs() {
    for (const [workflow, how] of this.jobs) if (how !== "never starts") this.github.addRun(this.github.siteRuns, workflow, how);
  }

  private written = "";
  async database() {
    const rows = [this.waiting, this.held, this.overdue];
    const quiet = rows.every((row) => row === null);
    if (quiet && this.written === "quiet") return;
    this.written = quiet ? "quiet" : "busy";
    await clear();
    await mail(200, { delivered: 100 });
    if (this.waiting !== null) await mail(this.minute - this.waiting, { payload: { to: PRIVATE } });
    if (this.held !== null) await mail(this.minute - this.held, { attempts: 5 });
    if (this.overdue !== null) await request("expired", this.minute - this.overdue);
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (!String(input).startsWith(SITE)) return this.github.fetch(input, init);
    if (init?.redirect !== "error") throw new Error("a redirect could carry the secret to another host");
    if (this.siteDown) throw new Error("site away");
    return GET(new Request(String(input), init));
  };

  async run(env: Record<string, string> = {}): Promise<number> {
    await this.database();
    const code = await runAlarm({
      root: workflows, repo: SITE_REPO, token: TOKENS.site, env: { ...this.env, ...env }, now: this.github.now, fetchImpl: this.fetch,
      sleep: async () => undefined, log: (line: string) => void this.output.push(line), error: (line: string) => void this.output.push(line),
    });
    this.codes.push(code);
    return code;
  }

  async pass(minutes: number, env: Record<string, string> = {}): Promise<this> {
    for (const end = this.minute + minutes; this.minute < end;) {
      this.minute += 15;
      this.github.now = new Date(+this.github.now + 15 * MINUTE);
      if (this.minute % 360 === 0) this.startJobs();
      if (this.watcherRuns === "finishes") this.github.addRun(this.github.siteRuns, SELF, (await this.run(env)) ? "failure" : "success");
      if (this.watcherRuns === "hangs") this.github.addRun(this.github.siteRuns, SELF, "cancelled");
      await this.github.runRelay();
      if (this.secondWatcherRuns && this.minute % 180 === 15) await this.github.runWatch();
    }
    return this;
  }

  get mailbox() {
    return this.github.mailbox;
  }
  reds() {
    return this.codes.filter(Boolean).length;
  }
}

describe("the chain from a stopped job to the person", () => {
  beforeEach(() => void vi.stubEnv("YULA_PURGE_ENABLED", "1"));
  const started = async () => {
    const world = new World();
    await world.github.runWatch(); // the switch-on steps start the second watcher first
    await world.pass(180);
    expect(world.reds()).toBe(0);
    world.codes = [];
    expect(world.mailbox).toEqual([]);
    return world;
  };

  it("two quiet days: no alarm, no mail, no red run", async () => {
    const world = await (await started()).pass(2880);
    expect([world.mailbox, world.github.issues, world.reds()]).toEqual([[], [], 0]);
  });

  it("the mail stops: one alarm after 30 minutes, silence while it lasts, one `well again` after 12 good hours", async () => {
    const world = await started();
    world.waiting = world.minute;
    await world.pass(30);
    expect(world.mailbox).toEqual([]);
    await world.pass(15);
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail"]);
    await world.pass(1440);
    expect(world.mailbox).toHaveLength(1);
    world.waiting = null;
    await world.pass(720);
    expect(world.mailbox).toHaveLength(1);
    await world.pass(15);
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail", "Well again: Timed jobs: Mail"]);
    expect([(await world.pass(1440)).mailbox.length, world.reds()]).toEqual([2, 0]);
  });

  it("the same job stops again later: a second event of its own", async () => {
    const world = await started();
    for (let i = 0; i < 2; i++) {
      world.waiting = world.minute;
      await world.pass(60);
      world.waiting = null;
      await world.pass(750);
    }
    expect(world.mailbox.map((line) => line.split(":")[0])).toEqual(["Alarm", "Well again", "Alarm", "Well again"]);
  });

  it("the timer is dead and only the 6-hourly backup empties the queue: one alarm, no false `well again`", async () => {
    const world = await started();
    for (let i = 0; i < 8; i++) {
      world.waiting = world.minute; // the first mail after the backup run waits for the next one
      await world.pass(345);
      world.waiting = null;
      await world.pass(15);
    }
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail"]);
  });

  it("a job that goes in and out of its limit is one event, not one per run", async () => {
    const world = await started();
    world.waiting = world.minute - 60;
    for (let i = 0; i < 12; i++) {
      await world.pass(15);
      world.waiting = world.waiting === null ? world.minute - 60 : null;
    }
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail"]);
  });

  it.each([
    ["db-backup.yml", "never starts", 1200, "Backup"],
    ["db-backup.yml", "failure", 1200, "Backup"],
    ["purge-db.yml", "failure", 1800, "Deletion, timed run"],
    ["store-readback.yml", "never starts", 1800, "Store readback"],
    ["mail-drain.yml", "never starts", 1000, "Mail, backup run"],
  ] as const)("%s (%s): alarm within an hour of its limit, and well again after the next good run", async (workflow, how, limit, title) => {
    const world = await started();
    world.jobs.set(workflow, how);
    await world.pass(limit - 195); // the last good run was 180 minutes ago
    expect(world.mailbox).toEqual([]);
    await world.pass(60);
    expect(world.mailbox).toEqual([`Alarm: Timed jobs: ${title}`]);
    world.jobs.set(workflow, "success");
    await world.pass(420);
    expect(world.mailbox).toEqual([`Alarm: Timed jobs: ${title}`, `Well again: Timed jobs: ${title}`]);
    expect(world.reds()).toBe(0);
  });

  it("rows past their deletion date raise an alarm; a mail that needs a person as well; each is its own event", async () => {
    const world = await started();
    world.overdue = world.minute - LIMITS.overdue + 60;
    await world.pass(60);
    expect(world.mailbox).toEqual([]);
    world.held = world.minute - 5;
    await world.pass(15);
    expect(world.mailbox.sort()).toEqual(["Alarm: Timed jobs: Deletion of expired data", "Alarm: Timed jobs: Mail, a person is needed"]);
  });

  it("the site is away: one alarm for the site, and an open mail alarm is not taken for solved", async () => {
    const world = await started();
    world.waiting = world.minute - 60;
    await world.pass(15);
    Object.assign(world, { siteDown: true, waiting: null });
    await world.pass(180);
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail", "Alarm: Timed jobs: Site"]);
    world.siteDown = false;
    await world.pass(60);
    expect(world.mailbox.slice(2)).toEqual(["Well again: Timed jobs: Site"]);
    await world.pass(690);
    expect(world.mailbox.slice(3)).toEqual(["Well again: Timed jobs: Mail"]);
  });

  it("a double run and a write whose answer is lost make no second alarm", async () => {
    const world = await started();
    world.waiting = world.minute - 60;
    let lost = 0;
    world.github.broken = ({ method, url: at }) => (method === "POST" && at.pathname.endsWith("/issues") && lost++ === 0 ? "drop the answer" : undefined);
    expect(await world.run()).toBe(1);
    expect(await world.run()).toBe(0);
    await world.github.runRelay();
    await world.pass(60);
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail"]);
    expect(lost).toBe(1);
  });

  it("the place of the alarms is away: red at once, at most every 6 hours, and the alarm comes when it is back", async () => {
    const world = await started();
    world.github.broken = ({ url: at, token }) => (at.pathname.includes(ALARM_REPO) && token === TOKENS.alarm ? new Response("", { status: 503 }) : undefined);
    world.waiting = world.minute - 60;
    await world.pass(15);
    expect(world.reds()).toBe(1);
    await world.pass(705);
    expect(world.reds()).toBe(2);
    // The second watcher sees the red runs and tells the person by itself.
    expect(world.mailbox).toEqual([expect.stringMatching(/^Alarm: the watcher of the timed jobs needs a look: it reports a fault/)]);
    world.github.broken = () => undefined;
    await world.pass(15);
    expect(world.mailbox[1]).toBe("Alarm: Timed jobs: Mail");
    await world.pass(1080);
    expect(world.mailbox.slice(2)).toEqual(["Well again: the watcher of the timed jobs."]);
  });

  it("the switch is lost by accident: the runs stay green, and the second watcher says so", async () => {
    const world = await started();
    world.github.title = "alarm off";
    await world.pass(180);
    expect(world.mailbox).toEqual([expect.stringMatching(/^Alarm: the watcher .*runs without the alarm/)]);
    world.github.title = "alarm on";
    await world.pass(180);
    expect(world.mailbox.slice(1)).toEqual(["Well again: the watcher of the timed jobs."]);
    const workflow = readFileSync(path.join(ROOT, ".github/workflows/job-heartbeat.yml"), "utf8");
    expect(workflow).toContain(`\nrun-name: \${{ vars.YULA_JOB_ALARM_ENABLED == '1' && '${ALARM_ON}' || 'alarm off' }}\n`);
  });

  it("the limits of the second watcher hold the longest gaps seen between two starts (283 min)", () => {
    expect(SILENT_MINUTES).toBeGreaterThan(283 + 15);
    expect(FAULT_MINUTES).toBeGreaterThan(REPEAT_RED_MINUTES + 283 + 15);
    expect(SECOND_WATCHER_MINUTES).toBeGreaterThan(180 + 283);
  });

  it("an alarm closed by hand is not called well, and comes back while the job is still not well", async () => {
    const world = await started();
    world.waiting = world.minute - 60;
    await world.pass(15);
    await world.github.fetch(`https://api.github.com/repos/${ALARM_REPO}/issues/1`, { method: "PATCH", redirect: "error", headers: { authorization: `Bearer ${TOKENS.alarm}` }, body: '{"state":"closed"}' });
    await world.github.runRelay();
    await world.pass(15);
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Mail", "Closed by hand: Timed jobs: Mail", "Alarm: Timed jobs: Mail"]);
  });

  it("the relay is silent: the run turns red, and the second watcher tells the alarm", async () => {
    const world = await started();
    world.github.relayStopped = true;
    world.waiting = world.minute - 60;
    await world.pass(15);
    expect([world.mailbox, world.reds()]).toEqual([[], 0]);
    await world.pass(30);
    expect(world.reds()).toBe(1);
    expect(world.output.at(-1)).toContain(PROBLEMS.relay);
    await world.pass(180);
    expect(world.mailbox.filter((line) => line === "Alarm: Timed jobs: Mail")).toHaveLength(1);
  });

  it("a comment of somebody else is not taken for the relay", async () => {
    const world = await started();
    world.github.relayStopped = true;
    world.secondWatcherRuns = false;
    world.waiting = world.minute - 60;
    await world.pass(15);
    world.github.issues[0].comments.push({ login: "owner", body: "<!-- yula-relay:opened -->", created_at: world.github.now.toISOString() });
    await world.pass(30);
    expect(world.reds()).toBe(1);
  });

  it("nobody is named: red from the first run, and nothing pretends to be told", async () => {
    const world = new World();
    world.github.person = "";
    world.waiting = -60;
    await world.pass(60);
    expect(world.codes[0]).toBe(1);
    expect(world.output.join()).toContain(PROBLEMS.watcher);
    expect(world.mailbox).toEqual([]);
    world.github.person = PERSON;
    await world.pass(180);
    expect(world.mailbox).toContain("Alarm: Timed jobs: Mail");
  });

  it.each([{ private: false }, { has_issues: false }, { archived: true }])("writes nothing into a repository with %j", async (change) => {
    const world = await started();
    Object.assign(world.github.repository, change);
    world.waiting = world.minute - 60;
    expect(await world.run()).toBe(1);
    expect(world.github.issues).toEqual([]);
    expect(world.output.at(-1)).toContain(PROBLEMS.repository);
  });

  it.each(["never", "hangs"] as const)("the first watcher itself stops (%s): the second one says so within 9 hours, once, and says when it is back", async (how) => {
    const world = await started();
    world.watcherRuns = how;
    await world.pass(540);
    expect(world.mailbox).toEqual([expect.stringMatching(/^Alarm: the watcher .*has not finished a run/)]);
    await world.pass(1440);
    expect(world.mailbox).toHaveLength(1);
    world.watcherRuns = "finishes";
    await world.pass(180);
    expect(world.mailbox.slice(1)).toEqual(["Well again: the watcher of the timed jobs."]);
  });

  it("the first watcher is switched off by GitHub or by hand: the second one says so", async () => {
    const world = await started();
    Object.assign(world, { watcherRuns: "never" });
    world.github.siteWorkflowState = "disabled_inactivity";
    await world.pass(180);
    expect(world.mailbox).toEqual([expect.stringMatching(/it is switched off/)]);
  });

  it("the second watcher stops: the first one turns red within 11 hours", async () => {
    const world = await started();
    world.secondWatcherRuns = false;
    await world.pass(600);
    expect(world.reds()).toBe(world.output.some((line) => line.includes(PROBLEMS.watcher)) ? 1 : 0);
    await world.pass(60);
    expect(world.reds()).toBe(1);
  });

  it("the test alarm goes the whole way and closes by itself", async () => {
    const world = await started();
    await world.pass(15, { YULA_ALARM_DRILL: "true" });
    await world.pass(60);
    expect(world.mailbox).toEqual(["Alarm: Timed jobs: Test alarm", "Well again: Timed jobs: Test alarm"]);
  });

  it("the public log says only fixed sentences; no personal data or secret is written anywhere", async () => {
    const world = await started();
    world.github.relayStopped = true;
    Object.assign(world, { waiting: world.minute - 60, held: world.minute - 60, overdue: -9000 });
    world.jobs.set("db-backup.yml", "failure");
    await world.pass(1440);
    world.siteDown = true;
    await world.pass(30);
    expect(world.github.issues.length).toBeGreaterThan(4);
    const sentences = [...Object.values(PROBLEMS).map((p) => `::error::job-alarm: ${p}`),
      "job-alarm: checked; every state is in the private alarm repository", "job-alarm: already reported by a red run within the last 6 hours"];
    expect(world.output.filter((line) => !sentences.includes(line))).toEqual([]);
    const written = JSON.stringify(world.github.issues) + world.output.join();
    for (const word of [PRIVATE, "example.test", SECRET, ...Object.values(TOKENS), ROLE.mail]) expect(written).not.toContain(word);
  });
});

describe("states", () => {
  const now = new Date("2027-01-04T08:00:00Z");
  const answer = (change = {}, purge = {}) => ({ ok: true, jobs: { mail: { waiting: null, summary: null, held: null, lastSent: 5, ...change }, purge: { on: true, overdue: null, ...purge } } });
  const state = (key: string, ...args: Parameters<typeof siteStates>) => siteStates(...args).find((s: { key: string }) => s.key === key)!.state;

  it("the limits hold to the minute", () => {
    expect([30, 31].map((waiting) => state("mail", answer({ waiting })))).toEqual(["ok", "bad"]);
    expect([1560, 1561].map((summary) => state("mail", answer({ summary })))).toEqual(["ok", "bad"]);
    expect([2160, 2161].map((overdue) => state("purge", answer({}, { overdue })))).toEqual(["ok", "bad"]);
  });

  it("a deletion that is switched off is not late, unless the timed workflow deletes", () => {
    const off = answer({}, { on: false, overdue: 9000 });
    expect([state("purge", off), state("purge", off, { purgeScheduled: true })]).toEqual(["unknown", "bad"]);
  });

  it.each([null, {}, { ok: false }, answer({ waiting: "5" }), answer({ waiting: -1 }), answer({ held: undefined }), answer({}, { on: "yes" })])("%j is no answer, never `well`", (value) => {
    expect(siteStates(value).map((s: { state: string }) => s.state)).toEqual(["bad", "unknown", "unknown", "unknown"]);
  });

  it("a run history that cannot be read opens and closes nothing", () => {
    const entry = { workflow: "db-backup.yml", maxGapMinutes: 1200, maxSuccessAgeMinutes: 1200 };
    const verdict = (result: string) => ({ workflow: entry.workflow, result, ageMinutes: 1, detail: "" });
    expect(workflowState(entry, verdict("api_error"), undefined, now).state).toBe("unknown");
    expect(workflowState(entry, verdict("ok"), undefined, now).state).toBe("unknown");
    expect(workflowState(entry, verdict("ok"), null, now).state).toBe("bad");
    expect(workflowState(entry, verdict("manual"), undefined, now).state).toBe("unknown");
  });

  it("every watched workflow has its own words", () => {
    expect(WATCHED.map((entry) => entry.workflow).filter((workflow) => !KEYS.includes(workflow))).toEqual([]);
  });

  it("names a missing or malformed setting and never its value", () => {
    const good = new World().env;
    expect(readSettings(good).missing).toEqual([]);
    for (const [name, wrong] of [["YULA_JOBS_BASE_URL", "http://site.example"], ["YULA_JOBS_BASE_URL", "https://site.example/path"], ["YULA_HEALTH_SECRET", ""], ["YULA_ALARM_REPOSITORY", "quiet-place"], ["YULA_ALARM_TOKEN", ""]]) {
      expect(readSettings({ ...good, [name]: wrong }).missing).toEqual([name]);
    }
  });
});

describe("the files", () => {
  const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
  const active = (file: string) => read(file).split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");

  it("the command runs the alarm only with the switch exactly 1, and is red when nothing else is set", () => {
    const run = (value: string) => spawnSync(process.execPath, ["--import", "data:text/javascript,globalThis.fetch=async()=>new Response('{}',{status:404})", "scripts/ops/job-heartbeat.mjs"], {
      cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH, NODE_ENV: "test", GITHUB_REPOSITORY: SITE_REPO, GITHUB_TOKEN: "x", YULA_JOB_ALARM_ENABLED: value },
    });
    const on = run("1");
    expect([on.status, on.stderr.trim()]).toEqual([1, `::error::job-alarm: YULA_JOBS_BASE_URL, YULA_HEALTH_SECRET, YULA_ALARM_REPOSITORY, YULA_ALARM_TOKEN\n::error::job-alarm: ${PROBLEMS.config}`]);
    for (const value of ["", "0", "true", " 1"]) {
      const off = run(value);
      expect(off.stdout + off.stderr, value).not.toContain("job-alarm");
      expect(off.stdout, value).toContain("mail-drain.yml");
    }
  });

  it("an unexpected error is one fixed sentence in the public log", () => {
    const shim = "globalThis.fetch=async()=>({status:200,headers:new Headers(),json:async()=>new Proxy({},{get(t,k){if(k==='then')return;throw new Error('quiet-place')}})})";
    const run = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(shim)}`, "scripts/ops/job-heartbeat.mjs"], {
      cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH, NODE_ENV: "test", GITHUB_REPOSITORY: SITE_REPO, GITHUB_TOKEN: "x", YULA_JOB_ALARM_ENABLED: "1", ...new World().env },
    });
    expect([run.status, run.stdout, run.stderr]).toEqual([1, "", "::error::job-alarm: stopped by an unexpected error\n"]);
  });

  it("the 15-minute schedule and the environment that keeps the secrets for main come together or not at all", () => {
    const text = active(".github/workflows/job-heartbeat.yml");
    expect(/\n {4}environment: job-alarm\n/.test(text)).toBe(text.includes("cron: '7,22,37,52 * * * *'"));
  });

  it("two runs of one watcher never overlap: overlapping they could open one alarm twice", () => {
    for (const file of [".github/workflows/job-heartbeat.yml", "scripts/ops/alarm-repository/watch.yml", "scripts/ops/alarm-repository/relay.yml"]) {
      expect(active(file)).toMatch(/\nconcurrency:\n {2}group: \S+.*\n {2}cancel-in-progress: false\n/);
    }
  });

  it("the two workflows of the private repository may write issues there and nothing else, and get no secret", () => {
    for (const name of ["relay.yml", "watch.yml"]) {
      const text = active(`scripts/ops/alarm-repository/${name}`);
      expect(text).toContain("permissions:\n  contents: read\n  issues: write\n");
      expect(text.match(/permissions:/g)).toHaveLength(1);
      expect(text).not.toMatch(/secrets\.|pull_request|workflow_run/);
      expect([...text.matchAll(/uses: (\S+)/g)].map((m) => m[1])).toEqual([expect.stringMatching(/^actions\/checkout@[0-9a-f]{40}$/)]);
      // The title of an issue never becomes part of a command: it reaches the script through a file.
      expect([...text.matchAll(/- run: (.+)/g)].map((m) => m[1])).toEqual([`node alarm.mjs ${name.replace(".yml", "")}`]);
    }
  });
});

describe("alarm.mjs as the private repository starts it", () => {
  const FILE = "scripts/ops/alarm-repository/alarm.mjs";
  const start = (word: string, shim = "") => spawnSync(process.execPath, [...(shim ? ["--import", `data:text/javascript,${encodeURIComponent(shim)}`] : []), FILE, word], {
    cwd: ROOT, encoding: "utf8",
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: "example/alarm", GITHUB_TOKEN: "made-up", YULA_ALARM_PERSON: "nobody", YULA_SITE_REPOSITORY: "example/site" } as unknown as NodeJS.ProcessEnv,
  });
  it("a wrong word and a refused call are red and say why", () => {
    expect(start("neither")).toMatchObject({ status: 1, stderr: expect.stringContaining("usage: node alarm.mjs relay|watch") });
    expect(start("watch", "globalThis.fetch=async()=>new Response('{}',{status:500})")).toMatchObject({ status: 1, stderr: expect.stringContaining("Error") });
  });
  it("an answer that never comes is not green", () => {
    expect(start("watch", "globalThis.fetch=()=>new Promise(()=>{})").status).toBe(13);
  });
  it("a watch that finds everything well is green", () => {
    const now = "new Date().toISOString()";
    expect(start("watch", `globalThis.fetch=async(u)=>Response.json(String(u).includes('/issues')?[]:{total_count:1,workflow_runs:[{created_at:${now},updated_at:${now},run_started_at:${now},conclusion:'success',status:'completed'}]})`)).toMatchObject({ status: 0, stderr: "" });
  });
});
