import "./helpers/sender-sendgrid";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/mail/route";
import { resetPool } from "@/server/db";
import { createDataRequest, verifyDataRequest } from "@/server/data-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { MailProviderRejectionError, drainOutbox, drainWithLease } from "@/server/mail";
import type { ClientSource } from "@/server/mail-budget";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { countMail, uncountMail } from "@/server/mail-count";
import { MAIL_QUOTA_ENV as E, resetMailQuotaLog } from "@/server/mail-quota";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

installFakeTemplateIds();

/**
 * YL-062: the quota at the moment of sending, and the hourly count. The whole migration chain by the repository's runner,
 * the real drain as the real mail role, no real provider; every quota is made up.
 */
const [DB, SCHEMA] = ["t_mqs_db", "t_mqs"];
const NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
const ROLE = Object.fromEntries(NAMES.map((name) => [name, `t_mqs_${name}`])) as Record<(typeof NAMES)[number], string>;
let root: Pool;
let admin: Pool;
let mail: Pool;
let closing = false;

const url = (user?: string) => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  parsed.pathname = `/${DB}`;
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
const open = (connectionString: string, max: number) =>
  tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${Object.values(ROLE).join(", ")}`);

beforeAll(async () => {
  root = open(testDatabaseUrl("public"), 1);
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
  for (const name of NAMES) {
    await root.query(`CREATE ROLE ${ROLE[name]} ${name === "viewowner" ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${ROLE.count} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${ROLE.tally} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${ROLE.count} SET statement_timeout = '10s'`);
  admin = open(url(), 3);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${ROLE.owner}`);
  await admin.query(`GRANT ${ROLE.viewowner} TO ${ROLE.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const target = new URL(url(ROLE.owner));
  target.searchParams.delete("options");
  await promisify(execFile)(process.execPath, [path.resolve(import.meta.dirname, "../scripts/db/migrate.mjs"), "apply", "--throwaway-db", DB], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
      NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: target.toString(), YULA_MIGRATE_SCHEMA: SCHEMA,
      YULA_MIGRATE_INTAKE_ROLE: ROLE.intake, YULA_MIGRATE_MAIL_ROLE: ROLE.mail, YULA_MIGRATE_PURGE_ROLE: ROLE.purge,
      YULA_MIGRATE_COUNT_ROLE: ROLE.count, YULA_MIGRATE_TALLY_ROLE: ROLE.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: ROLE.viewowner,
    } as NodeJS.ProcessEnv,
  });
  mail = open(url(ROLE.mail), 4);
}, 180_000);
afterAll(async () => {
  closing = true;
  for (const pool of [mail, admin]) await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
});

const log = () => vi.mocked(console.error).mock.calls.map(([line]) => String(line));
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests, mail_quota_hours CASCADE");
  await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) {
    vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
  }
  vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "test-key");
  vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-secret-with-at-least-32-bytes");
  for (const [name, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(name, value);
  resetMailQuotaLog();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** Nothing for other products, so that the website's own part is the limit itself. */
const quota = (env: Record<string, string>) => {
  for (const [name, value] of Object.entries({ [E.enabled]: "1", [E.timeZone]: "UTC", [E.otherProductsPercent]: "0", ...env })) vi.stubEnv(name, value);
};
const request = (email: string, requestType: "access" | "delete" | "correct" = "access") =>
  createDataRequest(admin, { email, requestType, locale: "tr" }, { now: new Date(Date.now() - 60_000) });
async function lead(options: { deferred?: boolean; page?: string } = {}) {
  await admin.query(
    `WITH stored AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key, display_locale)
       VALUES ('Ada', 'ada@example.com', 'studio', 'Hello', 'tr', md5(random()::text) || md5(random()::text), $2) RETURNING id)
     INSERT INTO event_outbox (event_type, aggregate_id, payload_json) SELECT 'lead_internal_route', id, $1::jsonb FROM stored`,
    [JSON.stringify({ receiptId: "YL-TEST", route: "studio", intent: "studio", ...(options.deferred ? { deferred: true } : {}) }), options.page ?? null]);
}
/** Verification mails that left a moment ago, to `email` or to people of whom nothing is left. */
async function left(count: number, email?: string) {
  for (let i = 0; i < count; i += 1) {
    await admin.query(
      `WITH person AS (INSERT INTO data_requests (id, email, request_type, verification_state, verification_sent_at, verification_expires_at,
           verification_queue_expires_at, purge_at, created_at)
         SELECT gen_random_uuid(), $1, 'access', 'verified', now(), now() + interval '1 day', now() + interval '30 days', now() + interval '30 days', now() - interval '2 days'
          WHERE $1::text IS NOT NULL RETURNING id)
       INSERT INTO event_outbox (event_type, aggregate_id, payload_json, delivered_at, send_started_at, attempts)
       SELECT 'data_request_verification', coalesce((SELECT id FROM person), gen_random_uuid()), '{}', now(), now(), 1`, [email ?? null]);
  }
}
const counts = async () => (await admin.query<{ verification: number; staff: number }>(
  "SELECT coalesce(sum(verification), 0)::int AS verification, coalesce(sum(staff), 0)::int AS staff FROM mail_quota_hours")).rows[0];
const rowsLeft = async () => (await admin.query("SELECT attempts, send_started_at FROM event_outbox WHERE delivered_at IS NULL ORDER BY created_at")).rows;
/** The hourly count of the last `hours` whole hours and the running one: `used` mails in each. */
const history = (hours: number, used: number) => admin.query(
  `INSERT INTO mail_quota_hours SELECT date_trunc('hour', now(), 'UTC') - n * interval '1 hour', $2, 0 FROM generate_series(0, $1::int) AS n
   ON CONFLICT (hour) DO UPDATE SET verification = $2`, [hours, used]);
/** Moves everything that has left, and its count, into the past. */
async function pass(interval: string) {
  await admin.query("UPDATE event_outbox SET created_at = created_at - $1::interval, send_started_at = send_started_at - $1::interval, delivered_at = delivered_at - $1::interval WHERE send_started_at IS NOT NULL", [interval]);
  await admin.query("UPDATE mail_quota_hours SET hour = hour - $1::interval", [interval]);
}
async function drain(pool: ClientSource = mail, provider = syntheticMailProvider({ withLookup: false })) {
  const result = await drainWithLease(pool, provider.transport);
  return { result, to: provider.attempts.map((m) => m.to), mails: provider.attempts };
}
const refusing = (status: number) => ({ configured: true, send: async () => { throw new MailProviderRejectionError(status); } });
/** The mail role's connection with one statement answered by `instead`. */
const intercept = (match: RegExp, instead: (run: () => Promise<unknown>) => Promise<unknown>): ClientSource => ({
  connect: async () => {
    const db = await mail.connect();
    return { release: (e?: boolean) => db.release(e), query: (sql: string, values?: unknown[]) =>
      match.test(sql) ? instead(() => db.query(sql, values)) : db.query(sql, values) } as unknown as typeof db;
  },
});
const LOCK_AGAIN = /^SELECT id FROM event_outbox WHERE id = ANY/;

describe("a full limit at the moment of sending", () => {
  it("defers and loses nothing; the mails leave in order in the next period, with a full 24-hour link", async () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await request(`p${n}@example.com`);
    quota({ [E.day]: "6" }); // five and the summary's place
    expect(await drain()).toMatchObject({ to: [1, 2, 3, 4, 5].map((n) => `p${n}@example.com`), result: { quotaState: "active", quotaWaiting: 2, quotaStuck: false } });
    expect(await drain()).toMatchObject({ to: [], result: { delivered: 0, remaining: 2, quotaWaiting: 2, dead: 0, aborted: false } });
    expect(await rowsLeft()).toEqual(Array(2).fill({ attempts: 0, send_started_at: null }));
    await pass("1 day");
    expect(await drain()).toMatchObject({ to: ["p6@example.com", "p7@example.com"], result: { remaining: 0, quotaWaiting: null } });
    const { rows } = await admin.query("SELECT 1 FROM data_requests WHERE verification_expires_at - verification_sent_at = interval '24 hours'");
    expect(rows).toHaveLength(7);
  });

  it.each([
    ["hour", { [E.hour]: "5" }, "1 hour"],
    ["day", { [E.day]: "6" }, "1 day"],
    ["month", { [E.month]: "10" }, "31 days"], // 40 % staff is 4, half of it for summaries: 8 verification mails
  ])("%s: holds with the queue rows gone, on the hourly count alone, and opens when the period has passed", async (_name, env, period) => {
    await admin.query("INSERT INTO mail_quota_hours VALUES (date_trunc('hour', now(), 'UTC') - interval '61 days', 1, 0), (date_trunc('hour', now(), 'UTC'), 8, 0)");
    await request("ada@example.com");
    quota(env);
    expect(await drain()).toMatchObject({ to: [], result: { quotaState: "active", quotaWaiting: 1 } });
    await pass(period);
    expect((await drain()).to).toEqual(["ada@example.com"]);
  });

  it("the part of the other products stays free", async () => {
    await left(4);
    for (const name of ["ada", "bob"]) await request(`${name}@example.com`);
    quota({ [E.day]: "12", [E.otherProductsPercent]: "50" });
    expect(await drain()).toMatchObject({ to: ["ada@example.com"], result: { quotaWaiting: 1 } });
  });

  it("an address that had its mails of the day waits and does not hold up the others", async () => {
    await left(4, "ADA@example.com");
    await request("ada@example.com");
    await request("ada@example.com", "delete");
    await request("bob@example.com");
    quota({ [E.recipientDay]: "5" });
    expect(await drain()).toMatchObject({ to: ["ada@example.com", "bob@example.com"], result: { quotaWaiting: 1, remaining: 1 } });
  });

  it("a mail the quota has held for more than two days is reported; one that waited for the provider is not", async () => {
    await left(5);
    await request("ada@example.com");
    quota({ [E.day]: "6" });
    for (const [name, value] of Object.entries({ MAIL_CRON_SECRET: "s", CRON_SECRET: "s", SENDGRID_API_KEY: "SG.test", YULA_DATABASE_SCHEMA: SCHEMA,
      YULA_INTAKE_DATABASE_URL: "", YULA_MAIL_DATABASE_URL: url(ROLE.mail), YULA_PURGE_DATABASE_URL: "" })) vi.stubEnv(name, value);
    const route = async () => {
      const response = await GET(new Request("http://localhost/api/mail", { headers: { authorization: "Bearer s" } }));
      await resetPool("mail");
      return [response.status, await response.json()];
    };
    const LINE = "queued mail has waited more than two days for room in the mail quota";
    const waiting = (hours: number) => admin.query("UPDATE event_outbox SET created_at = now() - interval '1 hour' * $1 WHERE delivered_at IS NULL", [hours]);
    // The provider was away for days and is back: the quota has held the mail for minutes.
    await waiting(500);
    expect(await route()).toMatchObject([200, { quotaState: "active", quotaWaiting: 1, quotaStuck: false }]);
    await history(100, 6); // Every hour more than the day allows.
    await waiting(46);
    expect(await route()).toMatchObject([200, { quotaState: "active", quotaWaiting: 1, quotaStuck: false }]);
    expect(log()).not.toContain(LINE);
    await waiting(50);
    expect(await route()).toMatchObject([503, { quotaState: "active", quotaWaiting: 1, quotaStuck: true }]);
    expect(log()).toContain(LINE);
  });

  it.each([
    ["the account's", { [E.day]: "6" }, undefined, ["ada@example.com", "bob@example.com"]],
    ["the address's", { [E.recipientDay]: "5" }, "ada@example.com", ["ada@example.com", "ADA@example.com"]],
  ] as const)("%s last free place goes to one of two senders at once", async (_name, env, had, [first, second]) => {
    quota(env);
    for (let round = 0; round < 6; round += 1) {
      await admin.query("TRUNCATE event_outbox, data_requests, mail_quota_hours CASCADE");
      await left(4, had);
      await request(first);
      await request(second, "delete");
      const provider = syntheticMailProvider({ withLookup: false });
      // Without the lease, as if it had been taken over while the first run still lives.
      const runs = await Promise.all([1, 2].map(() => drainOutbox(mail, provider.transport)));
      expect(provider.attempts, JSON.stringify(runs)).toHaveLength(1);
      expect(await counts()).toEqual({ verification: 1, staff: 0 });
    }
  });

  it("the summary keeps its place beside full verification mails and says that the quota is full; without a place it waits", async () => {
    await left(5);
    await request("ada@example.com");
    for (let i = 0; i < 3; i += 1) await lead({ deferred: true });
    quota({ [E.day]: "6" });
    const { mails, result } = await drain();
    expect(result).toMatchObject({ digests: 1, quotaWaiting: 1 });
    expect(mails.map((m) => m.data.warning)).toEqual(["UYARI: posta kotası doldu, bekleyen postalar yer açılınca gidecek"]);
    expect(await counts()).toEqual({ verification: 0, staff: 1 });
    await admin.query("TRUNCATE event_outbox, mail_quota_hours");
    await left(6);
    await lead({ deferred: true });
    expect(await drain()).toMatchObject({ to: [], result: { digests: 0, deferred: 1, quotaWaiting: 1, quotaStuck: false, aborted: false } });
    expect(await rowsLeft()).toEqual([{ attempts: 0, send_started_at: null }]);
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '50 hours' WHERE delivered_at IS NULL");
    expect((await drain()).result).toMatchObject({ digests: 0, quotaWaiting: 1, quotaStuck: false });
    await history(60, 6);
    expect((await drain()).result).toMatchObject({ digests: 0, quotaWaiting: 1, quotaStuck: true });
  });

  it.each([
    ["an hour's limit, full in each hour", { [E.hour]: "5" }, 5, 60, true],
    ["an hour's limit, one mail short until now", { [E.hour]: "5" }, 4, 60, false],
    ["a day's limit, full since this hour only", { [E.day]: "6" }, 0, 60, false],
  ])("the time the quota held a mail: %s", async (_name, env, each, hours, stuck) => {
    await history(hours, each);
    await left(5);
    await request("ada@example.com");
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '55 hours' WHERE delivered_at IS NULL");
    quota(env);
    expect((await drain()).result).toMatchObject({ quotaWaiting: 1, quotaStuck: stuck });
  });

  it("a day that fills late in Istanbul holds a few hours only; a month that is used up holds all of them", async () => {
    await request("ada@example.com");
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '100 hours' WHERE delivered_at IS NULL");
    await admin.query(`INSERT INTO mail_quota_hours SELECT (date_trunc('day', now() AT TIME ZONE 'Europe/Istanbul') - n * interval '1 day'
      + interval '20 hours') AT TIME ZONE 'Europe/Istanbul', 6, 0 FROM generate_series(1, 6) AS n`);
    await left(6);
    quota({ [E.day]: "6", [E.timeZone]: "Europe/Istanbul" }); // At most 4 of the 24 hours of each day, and today.
    expect((await drain()).result).toMatchObject({ quotaWaiting: 1, quotaStuck: false });
    await history(1_400, 30);
    quota({ [E.day]: "unknown", [E.month]: "30" });
    expect((await drain()).result).toMatchObject({ quotaState: "active", quotaWaiting: 1, quotaStuck: true });
  });

  it("a failed look at the past keeps the counts and says so", async () => {
    await left(5);
    await request("ada@example.com");
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '55 hours' WHERE delivered_at IS NULL");
    quota({ [E.day]: "6" });
    const { result } = await drain(intercept(/generate_series/, async () => { throw new Error("no"); }));
    expect(result).toMatchObject({ aborted: false, remaining: 1, quotaWaiting: 1, quotaStuck: false });
    expect(log()).toContain("how long the mail quota has held queued mail could not be read");
  });

  it("the time an address had its mails of the day counts too, read from the queue", async () => {
    quota({ [E.recipientDay]: "5" });
    await request("ada@example.com");
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '80 hours' WHERE delivered_at IS NULL");
    await left(5, "ada@example.com");
    expect((await drain()).result).toMatchObject({ quotaWaiting: 1, quotaStuck: false });
    for (const days of [1, 2, 3]) {
      await left(5, "ada@example.com");
      await admin.query(`UPDATE event_outbox SET created_at = at, send_started_at = at, delivered_at = at
        FROM (SELECT date_trunc('day', now(), 'UTC') - interval '1 day' * $1 + interval '1 minute' AS at) AS past
        WHERE delivered_at > now() - interval '1 minute' AND id IN (SELECT id FROM event_outbox WHERE delivered_at IS NOT NULL ORDER BY delivered_at DESC LIMIT 5)`, [days]);
    }
    expect((await drain()).result).toMatchObject({ quotaWaiting: 1, quotaStuck: true });
  });
});

describe("a month limit needs a whole counted month", () => {
  const month = async (shift: number) => (await admin.query<{ m: string }>(
    "SELECT to_char(now() AT TIME ZONE 'UTC' + interval '1 month' * $1, 'YYYY-MM') AS m", [shift])).rows[0].m;
  beforeEach(async () => { await request("ada@example.com"); });

  it("refused as a whole without one: the fixed budgets stay, with the reason in the log", async () => {
    await left(6);
    quota({ [E.month]: "10", [E.day]: "6" }); // the full day is not applied either
    expect(await drain()).toMatchObject({ to: ["ada@example.com"], result: { quotaState: "refused", quotaWaiting: null } });
    expect(log().filter((line) => line.startsWith("mail quota refused"))).toEqual([
      "mail quota refused, the fixed mail budgets stay: month not counted from its first day, see MAIL_QUOTA_MONTH_START"]);
  });

  it("a month without any mail is still a counted one: every run writes its hour", async () => {
    await admin.query("TRUNCATE event_outbox");
    await drain();
    expect((await admin.query("SELECT verification, staff FROM mail_quota_hours")).rows).toEqual([{ verification: 0, staff: 0 }]);
    await pass("31 days");
    quota({ [E.month]: "10" });
    expect((await drain()).result.quotaState).toBe("active");
  });

  it.each([
    ["the running month: added to our own count", 0, "8", [], "active"],
    ["the running month, with room", 0, "7", ["ada@example.com"], "active"],
    ["an earlier month: accepted, and its figure is over", -1, "8", ["ada@example.com"], "active"],
    ["a month to come: refused", 1, "8", ["ada@example.com"], "refused"],
  ] as const)("a starting figure for %s", async (_name, shift, used, to, quotaState) => {
    quota({ [E.month]: "10", [E.monthStart]: `${await month(shift)}:${used}` });
    expect(await drain()).toMatchObject({ to, result: { quotaState } });
  });

  it("without the table of 0021 it is refused, a day limit works, and mails leave as before", async () => {
    await lead({ page: "de" });
    await admin.query("ALTER TABLE mail_quota_hours RENAME TO hidden");
    try {
      quota({ [E.month]: "10", [E.monthStart]: `${await month(0)}:9` });
      const { mails, result } = await drain();
      expect(result).toMatchObject({ quotaState: "refused", delivered: 2, aborted: false });
      expect(mails.map((m) => m.eventType)).toEqual(["data_request_verification", "lead_internal_route"]);
      expect(log()).toEqual(["mail quota refused, the fixed mail budgets stay: MAIL_QUOTA_MONTH needs the hourly count (migration 0021)"]);
      vi.stubEnv(E.month, "");
      vi.stubEnv(E.monthStart, "");
      vi.stubEnv(E.day, "5"); // one of them for the summary
      await left(3);
      await request("bob@example.com");
      expect((await drain()).result).toMatchObject({ quotaState: "active", delivered: 0, quotaWaiting: 1 });
    } finally {
      await admin.query("ALTER TABLE hidden RENAME TO mail_quota_hours");
    }
  });
});

describe("the hourly count", () => {
  it("counts without a quota too: a verification, a lead note, a summary over three leads as one", async () => {
    await request("ada@example.com");
    await lead();
    for (let i = 0; i < 3; i += 1) await lead({ deferred: true });
    expect((await drain()).result).toMatchObject({ quotaState: "off", delivered: 3, digests: 1 });
    expect(await counts()).toEqual({ verification: 1, staff: 2 });
  });

  it("a clear refusal and an outage take nothing, an unknown outcome one, and its repetition one more", async () => {
    await request("ada@example.com");
    for (const status of [400, 503]) {
      await drainWithLease(mail, refusing(status));
      expect(await counts(), String(status)).toEqual({ verification: 0, staff: 0 });
    }
    const provider = syntheticMailProvider({ withLookup: false });
    provider.state.loseNextResponse = true;
    await drain(mail, provider);
    expect(await counts()).toEqual({ verification: 1, staff: 0 });
    await admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '1 day'");
    expect((await drain()).result).toMatchObject({ delivered: 1 });
    expect(await counts()).toEqual({ verification: 2, staff: 0 });
  });

  it("a place is given back to the hour of the marker, not to the running one", async () => {
    await admin.query("INSERT INTO mail_quota_hours VALUES (date_trunc('hour', now(), 'UTC'), 3, 3), (date_trunc('hour', now(), 'UTC') - interval '5 hours', 2, 2)");
    const { rows: [{ at }] } = await admin.query<{ at: string }>("SELECT (date_trunc('hour', now(), 'UTC') - interval '4 hours 1 second')::text AS at");
    for (const kind of ["verification", "staff", "staff", "staff"] as const) await uncountMail(mail, kind, at); // never below zero
    expect((await admin.query("SELECT verification, staff FROM mail_quota_hours ORDER BY hour")).rows).toEqual([{ verification: 1, staff: 0 }, { verification: 3, staff: 3 }]);
  });

  it("thirty mails counted at once are thirty", async () => {
    await Promise.all(Array.from({ length: 30 }, async () => {
      const db = await mail.connect();
      try {
        await db.query("BEGIN");
        expect(await countMail(db, "verification")).toBe(true);
        await db.query("COMMIT");
      } finally { db.release(); }
    }));
    expect(await counts()).toEqual({ verification: 30, staff: 0 });
  });

  it("the mail role cannot write an hour that has not begun", async () => {
    await expect(mail.query("INSERT INTO mail_quota_hours VALUES (date_trunc('hour', now(), 'UTC') + interval '1 hour', 1, 1)")).rejects.toMatchObject({ code: "42501" });
  });

  it("a refused summary takes nothing", async () => {
    await lead({ deferred: true });
    await drainWithLease(mail, refusing(503));
    expect(await counts()).toEqual({ verification: 0, staff: 0 });
  });

  it("a run that dies after the marker, before the send, frees the place; one that dies after the send does not", async () => {
    await request("ada@example.com");
    const dying = (match: RegExp) => intercept(match, () => Promise.reject(new Error("connection lost")));
    expect(await drain(dying(LOCK_AGAIN))).toMatchObject({ to: [], result: { aborted: true } });
    expect([await counts(), await rowsLeft()]).toEqual([{ verification: 0, staff: 0 }, [{ attempts: 0, send_started_at: null }]]);
    expect(await drain(dying(/^UPDATE data_requests/))).toMatchObject({ to: ["ada@example.com"], result: { aborted: true } });
    expect(await counts()).toEqual({ verification: 1, staff: 0 });
  });

  it("a marker that was never committed leaves no count behind", async () => {
    await request("ada@example.com");
    let commits = 0;
    const pool = intercept(/^COMMIT$/, async (run) => {
      const marked = (await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND state = 'idle in transaction'", [ROLE.mail])).rowCount;
      commits += 1;
      if (commits === 2 && marked) throw new Error("connection lost"); // 1: the lease, 2: the marker
      return run();
    });
    expect((await drain(pool)).to).toEqual([]);
    expect([await counts(), await rowsLeft()]).toEqual([{ verification: 0, staff: 0 }, [{ attempts: 0, send_started_at: null }]]);
  });

  it("a request purged between the marker and the send takes nothing", async () => {
    await request("ada@example.com");
    const purged = intercept(LOCK_AGAIN, async (run) => { await admin.query("DELETE FROM event_outbox"); return run(); });
    expect(await drain(purged)).toMatchObject({ to: [], result: { dropped: 1, aborted: false } });
    expect(await counts()).toEqual({ verification: 0, staff: 0 });
  });

  it("what an operator releases stays counted", async () => {
    await lead();
    const provider = syntheticMailProvider({ withLookup: false });
    provider.state.loseNextResponse = true;
    expect((await drain(mail, provider)).result).toMatchObject({ held: 1 });
    await admin.query("UPDATE event_outbox SET send_started_at = NULL"); // mail-recovery.md
    expect((await drain()).result).toMatchObject({ delivered: 1 });
    expect(await counts()).toEqual({ verification: 0, staff: 2 });
  });

  const MISSED = "a mail could not be counted for the quota: it is sent, the count of this hour is too low";
  it("a count that is refused, or that waits for a lock, never stops a mail", async () => {
    await request("ada@example.com");
    await admin.query(`REVOKE INSERT ON mail_quota_hours FROM ${ROLE.mail}`);
    try {
      expect(await drain()).toMatchObject({ to: ["ada@example.com"], result: { delivered: 1, aborted: false } });
    } finally {
      await admin.query(`GRANT INSERT ON mail_quota_hours TO ${ROLE.mail}`);
    }
    expect([log(), await counts()]).toEqual([[MISSED], { verification: 0, staff: 0 }]);

    await request("bob@example.com");
    const blocker = await admin.connect();
    try {
      await blocker.query("BEGIN; LOCK TABLE mail_quota_hours IN SHARE MODE");
      expect(await drain()).toMatchObject({ to: ["bob@example.com"], result: { delivered: 1, aborted: false } });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    expect([log(), await counts()]).toEqual([[MISSED, MISSED], { verification: 0, staff: 0 }]);
  });

  it("a mail that was not sent and cannot be taken off stays counted, and the run goes on", async () => {
    await request("ada@example.com");
    await request("bob@example.com");
    const pool = intercept(/^UPDATE mail_quota_hours/, () => Promise.reject(new Error("no")));
    expect(await drainWithLease(pool, refusing(400))).toMatchObject({ failed: 2, aborted: false });
    expect(await counts()).toEqual({ verification: 2, staff: 0 });
    expect(log()).toContain("a mail that was not sent could not be taken off the quota count: the count of that hour is too high");
  });
});

describe("the clock of the web server and the one of the database", () => {
  it.each([["ahead", 60_000], ["behind", -60_000]])("one minute %s: what leaves is recorded once, and the link works", async (_name, shift) => {
    const { token } = await createDataRequest(admin, { email: "ada@example.com", requestType: "access", locale: "tr" }, { now: new Date(Date.now() + shift) });
    await lead();
    await admin.query("UPDATE event_outbox SET created_at = now() + $1 * interval '1 millisecond' WHERE event_type = 'lead_internal_route'", [shift]);
    await lead({ deferred: true });
    await admin.query("UPDATE event_outbox SET created_at = now() + $1 * interval '1 millisecond' WHERE payload_json ? 'deferred'", [shift]);
    expect((await drain()).result).toMatchObject({ delivered: 3, digests: 1, uncertain: 0, held: 0, aborted: false });
    expect((await drain()).to).toEqual([]);
    expect((await admin.query("SELECT 1 FROM event_outbox WHERE delivered_at IS NULL OR delivered_at < created_at")).rowCount).toBe(0);
    expect(await verifyDataRequest(admin, token, { now: new Date(Date.now() + shift) })).toEqual({ verified: true });
  });

  it("a summary over leads of different times, all ahead, is one mail with one time", async () => {
    for (let i = 0; i < 3; i += 1) await lead({ deferred: true });
    await admin.query(`UPDATE event_outbox AS o SET created_at = now() + n.i * interval '20 seconds'
      FROM (SELECT id, row_number() OVER (ORDER BY id) AS i FROM event_outbox) AS n WHERE n.id = o.id`);
    expect((await drain()).result).toMatchObject({ delivered: 1, digests: 1 });
    expect((await admin.query(`SELECT count(*)::int AS leads, count(DISTINCT delivered_at)::int AS times,
      bool_and(delivered_at >= created_at) AS after FROM event_outbox WHERE payload_json ? 'deferred'`)).rows)
      .toEqual([{ leads: 3, times: 1, after: true }]);
  });
});

describe("a quota that does not apply changes nothing", () => {
  it.each([
    ["off", { [E.enabled]: "0", [E.day]: "6" }],
    ["unknown", { [E.enabled]: "1" }],
    ["broken", { [E.enabled]: "1", [E.day]: "many" }],
  ])("%s: the same mails, results and rows as without any setting", async (state, env) => {
    const run = async () => {
      await admin.query("TRUNCATE leads, event_outbox, data_requests, mail_quota_hours CASCADE");
      await left(6);
      for (const name of ["ada", "bob"]) await request(`${name}@example.com`);
      await lead();
      await lead({ deferred: true });
      const { mails, result } = await drain();
      return { mails: mails.map((m) => ({ ...m, outboxId: "", data: { ...m.data, verificationUrl: "" } })), result: { ...result, quotaState: "" }, counts: await counts() };
    };
    const before = await run();
    expect(before.mails).toHaveLength(4);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(await run()).toEqual(before);
    expect((await drain()).result.quotaState).toBe(state);
  });
});

describe("the note to our own inbox names the language of the page (YL-065)", () => {
  it.each([
    ["de", "studio · Sayfa dili: de"], ["pt-BR", "studio · Sayfa dili: pt-BR"],
    [undefined, "studio"], ["sv", "studio"], // no page recorded; not a language of the site
  ])("%s", async (page, intent) => {
    await lead({ page });
    const { mails } = await drain();
    expect(mails).toMatchObject([{ locale: "tr", displayLocale: null, to: APPROVED_MAIL_IDENTITY.internalAddress }]);
    expect(mails[0].data).toEqual({ receiptId: "YL-TEST", route: "studio", intent });
  });

  it("without the right to read it (0020 ran again after 0021) the note leaves as before, and the count goes on", async () => {
    await lead({ page: "de" });
    await admin.query(`REVOKE SELECT (display_locale) ON leads FROM ${ROLE.mail}`);
    try {
      const { mails, result } = await drain();
      expect(result).toMatchObject({ delivered: 1, aborted: false });
      expect(mails[0].data).toEqual({ receiptId: "YL-TEST", route: "studio", intent: "studio" });
    } finally {
      await admin.query(`GRANT SELECT (display_locale) ON leads TO ${ROLE.mail}`);
    }
    expect(await counts()).toEqual({ verification: 0, staff: 1 });
  });

  it("a lead that is erased while its note waits still takes the note along", async () => {
    await lead({ page: "de" });
    await admin.query("DELETE FROM leads");
    expect(await drain()).toMatchObject({ to: [], result: { dropped: 1 } });
  });
});

// Last in the file: it takes the table away and brings it back.
describe("migration 0021 itself", () => {
  const file = (name: string) => readFileSync(path.resolve(import.meta.dirname, "../db/migrations", name), "utf8");
  const HOURS = file("0021_mail_quota_hours.sql");
  const settings = (["intake", "mail", "purge", "count", "tally"] as const).map((name) => `SELECT set_config('yulalab.${name}_role', '${ROLE[name]}', true);`).join(" ")
    + ` SELECT set_config('yulalab.view_owner_role', '${ROLE.viewowner}', true);`;
  /** As the table owner, in one transaction, like the runner. */
  async function run(text: string) {
    const owner = open(url(ROLE.owner), 1);
    try { await owner.query(`BEGIN; ${settings} ${text}; COMMIT`); } finally { await owner.end(); }
  }
  const targets = async () => (await admin.query<{ target: string }>("SELECT target FROM purge_pending_counts ORDER BY 1")).rows.map((row) => row.target);
  const catalog = async () => (await admin.query(
    `SELECT concat_ws(' ', relname, relacl::text, relrowsecurity, relforcerowsecurity, CASE WHEN relkind = 'v' THEN pg_get_viewdef(oid) END) AS line FROM pg_class WHERE relnamespace = '${SCHEMA}'::regnamespace
     UNION ALL SELECT concat_ws(' ', attrelid::regclass, attname, attacl::text) FROM pg_attribute JOIN pg_class c ON c.oid = attrelid WHERE relnamespace = '${SCHEMA}'::regnamespace AND attacl IS NOT NULL
     UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) FROM pg_policy
     UNION ALL SELECT pg_get_functiondef(oid) || proacl::text FROM pg_proc WHERE proname = 'purge_expired' ORDER BY 1`)).rows;

  it("stops without its transaction, and runs again without a change to rights, rules, views, function or numbers", async () => {
    const before = await catalog();
    await request("ada@example.com");
    await drain();
    const owner = open(url(ROLE.owner), 1);
    try {
      await owner.query(settings.replaceAll(", true)", ", false)"));
      await owner.query("SELECT set_config('yulalab.one_transaction_0021', 'on', true)");
      await expect(owner.query(HOURS.slice(HOURS.indexOf("DO $mig$")))).rejects.toThrow("in one transaction");
    } finally { await owner.end(); }
    // With 0025 behind it, it stops by itself; the way of the header of 0025 ends where it began.
    await expect(run(HOURS)).rejects.toThrow("apply 0020 before 0021");
    for (const name of ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql", "0021_mail_quota_hours.sql", "0022_field_speed_counts.sql", "0025_data_request_proofs.sql", "0027_tally_login.sql"]) await run(file(name));
    expect(await catalog()).toEqual(before);
    expect(await counts()).toEqual({ verification: 1, staff: 0 });
  });

  it("the written way back: the purge is the one of 0018 again, mails go on, and the file applies once more to the same end", async () => {
    const [before, all] = [await catalog(), await targets()];
    expect(all).toContain("mail_quota_hours");
    // 0025 and 0022 build on 0021 and are taken back before it.
    const LATER = [file("0022_field_speed_counts.sql"), file("0025_data_request_proofs.sql"), file("0027_tally_login.sql")];
    await run(`DROP TRIGGER data_requests_keep_proof ON data_requests; ${file("0017_manual_purge_send_marker.sql")}; ${file("0018_purge_ended_gate_rows.sql")}; DROP VIEW field_speed_report; DROP TABLE field_speed_counts; DROP TABLE mail_quota_hours; DROP FUNCTION keep_data_request_proof(); DROP TABLE data_request_proofs`);
    expect((await admin.query("SELECT target FROM purge_expired(true) ORDER BY 1")).rows.map((row) => row.target)).toEqual(all.filter((name) => !["mail_quota_hours", "field_speed_counts", "data_request_proofs"].includes(name)));
    await request("ada@example.com");
    expect((await drain()).result).toMatchObject({ delivered: 1, aborted: false });
    await run(HOURS);
    for (const later of LATER) await run(later);
    expect([await catalog(), await targets()]).toEqual([before, all]);
  });
});
