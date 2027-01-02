import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sender = vi.hoisted(() => ({ name: "google" }));
vi.mock("@/data/mail-provider-switch", () => ({ get MAIL_PROVIDER() { return sender.name; } }));

import { GET as drainRoute } from "@/app/api/mail/route";
import { POST } from "@/app/api/mail/timers/route";
import { resetPool } from "@/server/db";
import { ownText } from "@/server/mail-content";
import { forgetGoogleToken, GOOGLE_MAIL_ENV } from "@/server/mail-google-auth";
import { SES_HOST, SES_MAIL_ENV } from "@/server/mail-ses-auth";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import type { MailMessage } from "@/server/mail-types";
import { renderTimerNote, TIMER_NAMES, WATCHED_TIMERS } from "@/server/timer-note";
import { judgeTimer, parseTimerAnswers, recordTimerAnswers, type TimerAnswer } from "@/server/timer-watch";
import { activeCrons } from "../scripts/ops/job-heartbeat.mjs";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/** YL-030, YL-055: the site's half of the question from outside, with the real queue, roles and mail run. No network. */
const PREFIX = "t_tmw";
const HOUR = 3_600_000;
const NOW = new Date("2027-01-20T06:25:03Z");
const later = (hours: number, from = NOW) => new Date(from.getTime() + hours * HOUR);
const iso = (time: Date) => time.toISOString().replace(/\.\d{3}Z$/, "Z");
const run = (time: Date): TimerAnswer => ({ kind: "run", at: iso(time) });
const NONE: TimerAnswer = { kind: "none" };
const UNUSABLE: TimerAnswer = { kind: "unusable" };
const STARTED = "2026-12-17T00:00:00Z";

describe("what one answer means", () => {
  it.each<[string, TimerAnswer, string | null, unknown]>([
    ["a run an hour ago", run(later(-1)), STARTED, { state: "fine" }],
    ["one second younger than 24 hours", run(new Date(Date.parse(iso(NOW)) - 24 * HOUR + 1000)), STARTED, { state: "fine" }],
    ["no timed run at all", NONE, STARTED, { state: "stopped", lastRun: null }],
    ["no usable answer", UNUSABLE, STARTED, { state: "no_answer" }],
    ["a clock a few minutes ahead", run(later(0.2)), STARTED, { state: "fine" }],
    ["a run in the future", run(later(1)), STARTED, { state: "no_answer" }],
    ["just switched on, never ran", NONE, iso(later(-47)), { state: "starting" }],
    ["just switched on, only an old run", run(later(-400)), iso(later(-47)), { state: "starting" }],
    ["switched on two days ago, never ran", NONE, iso(later(-49)), { state: "stopped", lastRun: null }],
    ["no timer yet, whatever GitHub says", NONE, null, { state: "not_on_yet" }],
    ["not known as on, but GitHub starts it", run(later(-1)), null, { state: "runs_unwatched" }],
    ["not known as on, only an old run", run(later(-30)), null, { state: "not_on_yet" }],
    ["no timer yet and no answer", UNUSABLE, null, { state: "not_on_yet" }],
  ])("%s", (_name, answer, startsOn, expected) => {
    expect(judgeTimer(answer, startsOn, NOW)).toEqual(expected);
  });

  it("exactly 24 hours is still fine, one millisecond more is not", () => {
    const at = "2027-01-19T06:25:00Z";
    expect(judgeTimer({ kind: "run", at }, STARTED, new Date("2027-01-20T06:25:00.000Z"))).toEqual({ state: "fine" });
    expect(judgeTimer({ kind: "run", at }, STARTED, new Date("2027-01-20T06:25:00.001Z"))).toEqual({ state: "stopped", lastRun: at });
  });

  it.each([
    null, [], {}, "x", { heartbeat: NONE }, { heartbeat: NONE, backupWatch: NONE, more: 1 }, { heartbeat: NONE, other: NONE },
    { heartbeat: { kind: "fine" }, backupWatch: NONE }, { heartbeat: { kind: "none", at: iso(NOW) }, backupWatch: NONE },
    { heartbeat: { kind: "run" }, backupWatch: NONE }, { heartbeat: { kind: "run", at: "yesterday" }, backupWatch: NONE },
    { heartbeat: { kind: "run", at: "2027-13-40T00:00:00Z" }, backupWatch: NONE }, { heartbeat: { kind: "run", at: 5 }, backupWatch: NONE },
    { heartbeat: { ...run(NOW), who: "x" }, backupWatch: NONE },
  ])("refuses the message %j", (json) => {
    expect(parseTimerAnswers(json)).toBeNull();
  });
});

describe("the list of timers and the workflow files", () => {
  const workflow = (file: string) => readFileSync(path.join(import.meta.dirname, "../.github/workflows", file), "utf8");
  it.each(TIMER_NAMES)("%s: has a first day exactly when its file has an active cron line", (timer) => {
    const { file, startsOn, workflow: name } = WATCHED_TIMERS[timer];
    const text = workflow(file);
    expect(activeCrons(text).length > 0, `${file} and startsOn must change together`).toBe(startsOn !== null);
    if (startsOn !== null) expect(startsOn).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
    expect(text.split("\n")[0]).toMatch(new RegExp(`^name: ${name}( \\(|$)`));
  });
});

describe("the words", () => {
  const stopped = { timer: "heartbeat", trouble: "stopped", lastRun: "2027-01-18T22:40:11Z", checked: "2027-01-20T06:25:03Z" };
  it("say what stopped, since when and what to do, in Turkish and short", () => {
    const { subject, text } = renderTimerNote(stopped);
    expect(subject).toBe("GitHub zamanlayıcısı durdu: zamanlı işlerin nöbetçisi");
    expect(text).toContain("Son zamanlı çalışma: 19 Ocak 2027 01:40 (İstanbul)\nBaktığımız an: 20 Ocak 2027 09:25 (İstanbul)");
    expect(text).toContain('"Scheduled job heartbeat"');
    expect(text).toContain("Enable workflow");
    expect(text.length).toBeLessThan(700);
  });
  it("never claim a stop when GitHub only gave no answer", () => {
    for (const timer of TIMER_NAMES) {
      const { subject, text } = renderTimerNote({ timer, trouble: "no_answer", lastRun: null, checked: iso(NOW) });
      expect(subject).toContain("yanıt alınamıyor");
      expect(text).toContain("çalışıyor da olabilir");
      expect(text).toContain(WATCHED_TIMERS[timer].workflow);
    }
  });
  it.each([{ timer: "other" }, { timer: "toString" }, { trouble: "x" }, { lastRun: "soon" }, { lastRun: undefined }, { checked: undefined }, { checked: "now" }])("refuse a queued row with %j", (change) => {
    const data = { ...stopped, ...change };
    expect(() => renderTimerNote(data)).toThrow("timer note data is invalid");
    expect(() => ownText({ outboxId: "1", eventType: "lead_internal_route", to: "x", locale: "tr", displayLocale: null, data } as MailMessage)).toThrow();
  });
});

describe("with the real queue", () => {
  // The database takes no row from the future: these days lie behind us, all at 09:25 in Istanbul.
  const PAST = new Date(`${iso(new Date(Date.now() - 12 * 24 * HOUR)).slice(0, 10)}T06:25:03Z`);
  let db: RoleDatabase;
  beforeAll(async () => { db = await openRoleDatabase(PREFIX); }, 180_000);
  afterAll(async () => { await db?.close(); });

  const url = (user: string) => Object.assign(new URL(testDatabaseUrl(PREFIX)), { pathname: `/${PREFIX}_db`, username: user, password: "" }).toString();
  const mails: Array<{ host: string; to: string; subject: string; text: string; template: boolean }> = [];
  const logged: string[] = [];
  const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();

  beforeEach(async () => {
    await db.admin.query("TRUNCATE leads, event_outbox, request_gate_buckets, mail_quota_hours CASCADE");
    await db.admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
    mails.length = 0;
    logged.length = 0;
    sender.name = "google";
    forgetGoogleToken();
    installFakeTemplateIds();
    for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
    const values = {
      [GOOGLE_MAIL_ENV.key]: JSON.stringify({ type: "service_account", client_email: "made-up@made-up.iam.gserviceaccount.com", private_key_id: "key-1", private_key: PEM }),
      [GOOGLE_MAIL_ENV.user]: "sender@example.org", [SES_MAIL_ENV.keyId]: `AKIA${"X".repeat(16)}`, [SES_MAIL_ENV.secret]: "x".repeat(40), SENDGRID_API_KEY: "SG.test", MAIL_CRON_SECRET: "s", CRON_SECRET: "other",
      ...FAKE_TEMPLATE_IDS, YULA_DATABASE_SCHEMA: PREFIX,
      YULA_INTAKE_DATABASE_URL: url(db.role.intake), YULA_MAIL_DATABASE_URL: url(db.role.mail), YULA_PURGE_DATABASE_URL: "",
    };
    for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
    vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
      const { host } = new URL(target);
      if (host === "oauth2.googleapis.com") return Response.json({ access_token: "made-up", expires_in: 3599 });
      const body = JSON.parse(String(init.body)) as { raw: string; Content?: { Raw: { Data: string } } } & { subject?: string; template_id?: string; content?: { value: string }[]; personalizations: { to: { email: string }[] }[] };
      if (host === "api.sendgrid.com") {
        mails.push({ host, to: body.personalizations[0].to[0].email, subject: body.subject ?? "", text: body.content?.[0].value ?? "", template: "template_id" in body });
        return new Response(null, { status: 202 });
      }
      const [head, text] = Buffer.from(body.Content?.Raw.Data ?? body.raw, "base64url").toString("latin1").split("\r\n\r\n");
      const headers = new Map(head.replaceAll("\r\n ", "").split("\r\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
      mails.push({
        host, to: headers.get("To")!, template: false, text: Buffer.from(text, "base64").toString("utf8").replaceAll("\r\n", "\n"),
        subject: headers.get("Subject")!.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_all, part: string) => Buffer.from(part, "base64").toString("utf8")),
      });
      return Response.json({ id: "1" });
    });
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
    }
  });
  afterEach(async () => {
    await resetPool("mail");
    await resetPool("intake");
    vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  });

  /** The answer about the first watcher; the other timer is not on yet. */
  const at = (hours: number) => later(hours, PAST);
  const SINCE = iso(later(-24 * 60, PAST));
  const day = async (heartbeat: TimerAnswer, now: Date) =>
    (await recordTimerAnswers(db.intake, { heartbeat, backupWatch: NONE }, now, { heartbeat: { startsOn: SINCE }, backupWatch: { startsOn: null } })).heartbeat;
  const queue = async () => (await db.admin.query<{ payload_json: unknown }>("SELECT payload_json FROM event_outbox ORDER BY created_at")).rows.map((row) => row.payload_json);
  const post = (body: unknown, secret = "s") => POST(new Request("https://yulalab.com/api/mail/timers", {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  const drain = async () => {
    const response = await drainRoute(new Request("https://yulalab.com/api/mail", { headers: { authorization: "Bearer s" } }));
    return { status: response.status, ...(await response.json() as Record<string, unknown>) };
  };

  it("a stop: one row a day however often it is told, the next day another once the first has left", async () => {
    const old = run(at(-30));
    expect(await day(old, PAST)).toBe("mail_queued");
    expect(await day(old, at(1))).toBe("mail_was_queued");
    expect(await queue()).toEqual([{ timer: "heartbeat", trouble: "stopped", lastRun: iso(at(-30)), checked: iso(PAST) }]);
    expect(await day(old, at(24))).toBe("mail_was_queued"); // still waits: they do not pile up
    await db.admin.query("UPDATE event_outbox SET delivered_at = created_at");
    expect(await day(old, at(2))).toBe("mail_was_queued"); // left, but the same day
    expect(await day(old, at(24))).toBe("mail_queued");
    expect(await queue()).toHaveLength(2);
  });

  it("a mail nothing sends any more does not silence the next day", async () => {
    await day(NONE, PAST);
    await db.admin.query("UPDATE event_outbox SET attempts = 5");
    expect(await day(NONE, at(24))).toBe("mail_queued");
    await db.admin.query("UPDATE event_outbox SET attempts = 1, send_started_at = created_at");
    expect(await day(NONE, at(48))).toBe("mail_queued");
  });

  it("the second timer, once it is on: judged and counted for itself", async () => {
    const both = { heartbeat: { startsOn: SINCE }, backupWatch: { startsOn: SINCE } };
    const old = run(at(-30));
    expect(await recordTimerAnswers(db.intake, { heartbeat: old, backupWatch: old }, PAST, both)).toEqual({ heartbeat: "mail_queued", backupWatch: "mail_queued" });
    expect((await queue()).map((row) => (row as { timer: string }).timer).sort()).toEqual(["backupWatch", "heartbeat"]);
    for (const hours of [24, 48]) {
      expect(await recordTimerAnswers(db.intake, { heartbeat: run(at(hours - 1)), backupWatch: UNUSABLE }, at(hours), both)).toEqual({ heartbeat: "fine", backupWatch: "no_answer" });
    }
  });

  it("a day is a day in Istanbul: it ends at 21:00 UTC", async () => {
    const [evening, night] = [at(14), at(15)]; // 23:25 and 00:25 in Istanbul, one date in UTC
    expect([await day(UNUSABLE, PAST), await day(UNUSABLE, evening), await day(UNUSABLE, night)]).toEqual(Array(3).fill("no_answer"));
    expect((await db.admin.query("SELECT hits FROM request_gate_buckets ORDER BY window_start")).rows).toEqual([{ hits: 1 }, { hits: 2 }]);
    expect(await day(NONE, evening)).toBe("mail_queued");
    await db.admin.query("UPDATE event_outbox SET delivered_at = created_at");
    expect(await day(NONE, at(14.5))).toBe("mail_was_queued");
    expect(await day(NONE, night)).toBe("mail_queued");
  });

  it("two calls at the same moment queue one mail", async () => {
    expect((await Promise.all([day(NONE, PAST), day(NONE, PAST), day(NONE, PAST)])).sort()).toEqual(["mail_queued", "mail_was_queued", "mail_was_queued"]);
    expect(await queue()).toHaveLength(1);
  });

  it("no answer: silent for two days, a mail on the third and then every third day, for as long as it lasts", async () => {
    const words: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      words.push(await day(UNUSABLE, at(24 * i)));
      expect(await day(UNUSABLE, at(24 * i + 1))).toBe("no_answer"); // the same day is counted once
      await db.admin.query("UPDATE event_outbox SET delivered_at = created_at WHERE delivered_at IS NULL");
    }
    expect(words.map((word) => (word === "mail_queued" ? 1 : 0))).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect((await queue())[0]).toEqual({ timer: "heartbeat", trouble: "no_answer", lastRun: null, checked: iso(at(48)) });
  });

  it("a day with an answer ends the count, also when the old row is still there", async () => {
    await day(UNUSABLE, PAST);
    await day(UNUSABLE, at(24));
    expect(await day(run(at(47)), at(48))).toBe("fine");
    for (const hours of [72, 96]) expect(await day(UNUSABLE, at(hours))).toBe("no_answer");
    expect(await queue()).toEqual([]);
    expect(await day(UNUSABLE, at(120))).toBe("mail_queued");
  });

  it("the count is one row a day that ends by itself and names nobody", async () => {
    await day(UNUSABLE, PAST);
    const { rows } = await db.admin.query("SELECT key, scope, hits, expires_at FROM request_gate_buckets");
    expect(rows).toEqual([{ key: expect.stringMatching(/^[0-9a-f]{64}$/), scope: "timer_silent_day", hits: 1, expires_at: at(48) }]);
  });

  it("a fault in the middle leaves neither a count nor a mail", async () => {
    await day(UNUSABLE, PAST);
    await day(UNUSABLE, at(24));
    await db.admin.query(`REVOKE INSERT ON event_outbox FROM ${db.role.intake}`);
    const columns = "event_type, aggregate_id, payload_json, created_at";
    await db.admin.query(`REVOKE INSERT (${columns}) ON event_outbox FROM ${db.role.intake}`);
    try {
      await expect(day(UNUSABLE, at(48))).rejects.toThrow();
    } finally {
      await db.admin.query(`GRANT INSERT (${columns}) ON event_outbox TO ${db.role.intake}`);
    }
    expect(await day(UNUSABLE, at(49))).toBe("mail_queued"); // the third day is still the third
  });

  it.each([["google", "gmail.googleapis.com"], ["ses", SES_HOST], ["sendgrid", "api.sendgrid.com"]])("the whole way with the sender %s: one mail in our own words to our own inbox", async (name, host) => {
    sender.name = name;
    const response = await post({ heartbeat: { kind: "run", at: "2026-12-18T00:40:00Z" }, backupWatch: UNUSABLE });
    // The real clock: from two days after the timer's first day on.
    expect(Date.now()).toBeGreaterThan(Date.parse(STARTED) + 48 * HOUR);
    expect([response.status, await response.json()]).toEqual([200, { heartbeat: "mail_queued", backupWatch: "not_on_yet" }]);
    expect(await drain()).toMatchObject({ delivered: 1, dropped: 0, failed: 0, remaining: 0 });
    expect(await drain()).toMatchObject({ delivered: 0 });
    const [{ checked }] = await queue() as { checked: string }[];
    expect(mails).toEqual([{
      host, to: APPROVED_MAIL_IDENTITY.internalAddress, template: false,
      ...renderTimerNote({ timer: "heartbeat", trouble: "stopped", lastRun: "2026-12-18T00:40:00Z", checked }),
    }]);
    expect(logged.filter((line) => line.includes("@"))).toEqual([]);
  });

  it("the address: closed without the right secret, takes only the agreed message, and says when it cannot store", async () => {
    const body = { heartbeat: NONE, backupWatch: NONE };
    expect((await post(body, "other")).status).toBe(401);
    expect((await post(body, "")).status).toBe(401);
    expect((await post("{")).status).toBe(400);
    expect((await post({ ...body, more: 1 })).status).toBe(400);
    expect((await post(" ".repeat(600))).status).toBe(413);
    expect(await queue()).toEqual([]);
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", "");
    expect((await post(body)).status).toBe(503);
  });
});
