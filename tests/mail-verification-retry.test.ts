import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { MAX_ATTEMPTS, MailProviderRejectionError, drainWithLease, unconfiguredTransport } from "@/server/mail";
import type { ClientSource } from "@/server/mail-budget";
import { takeDrainLease } from "@/server/mail-lease";
import { DATA_REQUEST_MAIL_LIMIT } from "@/server/mail-admission";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { createDataRequest, verifyDataRequest } from "@/server/data-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, openDataRequestLink } from "@/server/data-request-token";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations, transactionPooler } from "./helpers/mail-lease-db";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

installFakeTemplateIds();

// YL-061c3 (founder, 2026-12-22): only the verification mail of a data request is sent again by itself after an
// uncertain result, at most five times in total. Real temporary PostgreSQL, real mail role, no real provider.
const SCHEMA = "t_mail_verification_retry";
const [INTAKE, MAIL, PURGE] = ["t_mvr_intake", "t_mvr_mail", "t_mvr_purge"];
const HELD_LINE = "queued mail is held: a send was started and its outcome is unknown, operator check needed";
const PAUSES = [15, 60, 240, 960]; // minutes after attempt 1, 2, 3, 4
let admin: Pool;
let mail: Pool;
const mailUrl = () => Object.assign(new URL(testDatabaseUrl(SCHEMA)), { username: MAIL }).toString();
const kinds = [
  { kind: "direct connection", instance: (): ClientSource => mail },
  { kind: "transaction pooler", instance: (): ClientSource => transactionPooler(() => new Client({ connectionString: mailUrl() })) },
];

beforeAll(async () => {
  admin = await createIsolatedSchema(SCHEMA);
  const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8");
  await admin.query(`BEGIN;
    ${read("0002_leads_consents_outbox.sql")} ${read("0003_data_request_verification.sql")}
    DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE};
    ${[INTAKE, MAIL, PURGE].map((r) => `CREATE ROLE ${r} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;`).join(" ")}
    ${Object.entries({ runtime_role: INTAKE, target_schema: SCHEMA, intake_role: INTAKE, mail_role: MAIL, purge_role: PURGE })
      .map(([key, value]) => `SELECT set_config('yulalab.${key}', '${value}', true);`).join(" ")}
    ${read("0004_access_boundary.sql")}
    COMMIT;`);
  await applyMailDrainMigrations(admin, MAIL);
  mail = new Pool({ connectionString: mailUrl(), max: 2 });
});
afterAll(async () => {
  await mail.end();
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) {
    process.env[MAIL_IDENTITY_ENV[key]] = APPROVED_MAIL_IDENTITY[key];
  }
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "test-key";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-secret-with-at-least-32-bytes";
  for (const name of ["SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR", "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR",
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN"] as const) process.env[name] = FAKE_TEMPLATE_IDS[name];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const request = (email = "ada@example.com") =>
  createDataRequest(admin, { email, requestType: "access", locale: "tr" }, { now: new Date(Date.now() - 60_000) });
const row = async () => (await admin.query(
  "SELECT attempts, send_started_at::text AS marker, delivered_at IS NOT NULL AS delivered FROM event_outbox ORDER BY created_at LIMIT 1")).rows[0];
/** Moves the clock: every marker gets this many minutes older. */
const wait = (minutes: number) =>
  admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '1 minute' * $1", [minutes]);
/** The provider takes every mail and its answer is lost every time. */
function losingProvider() {
  const provider = syntheticMailProvider({ withLookup: false, whileSending: async () => { provider.state.loseNextResponse = true; } });
  return provider;
}
/** A connection that dies when the drain wants to run `match`: the run crashed there. */
const crashingAt = (pool: ClientSource, match: RegExp): ClientSource => ({
  connect: async () => {
    const db = await pool.connect();
    return { release: (e?: boolean) => db.release(e), query: (sql: string, values?: unknown[]) =>
      match.test(sql) ? Promise.reject(new Error("connection lost")) : db.query(sql, values) } as unknown as typeof db;
  },
});

describe.each(kinds)("a verification mail with an uncertain result ($kind)", ({ instance }) => {
  it("goes out five times at most, same person and same link, with a growing pause; then it is held and visible", async () => {
    const { token } = await request();
    const provider = losingProvider();
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 1, held: 0, retrying: 1, remaining: 1 });
    for (const [i, pause] of PAUSES.entries()) {
      await wait(pause - 1);
      expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 0, retrying: 1, held: 0 });
      expect(provider.attempts).toHaveLength(i + 1);
      await wait(1);
      expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 1 });
      expect([provider.attempts.length, (await row()).attempts]).toEqual([i + 2, i + 2]);
    }
    expect(console.error).toHaveBeenCalledWith(HELD_LINE);
    await wait(60 * 24 * 10);
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 0, held: 1, retrying: 0, remaining: 0, dead: 0 });
    expect(provider.attempts).toHaveLength(MAX_ATTEMPTS);
    expect(new Set(provider.attempts.map((m) => m.to))).toEqual(new Set(["ada@example.com"]));
    const links = new Set(provider.attempts.map((m) => String(m.data.verificationUrl)));
    expect(links.size).toBe(1);
    const [page, link] = [...links][0].split("#token=");
    expect([page, openDataRequestLink(link, new Date())]).toEqual(["https://yulalab.com/tr/data-request/verify", token]);
  });

  it("the attempt count survives a crash: five runs that die after the send are five mails, not more", async () => {
    await request();
    const provider = syntheticMailProvider({ withLookup: false });
    for (let run = 1; run <= MAX_ATTEMPTS + 1; run += 1) {
      await drainWithLease(crashingAt(instance(), /^UPDATE data_requests/), provider.transport);
      expect((await row()).attempts).toBe(Math.min(run, MAX_ATTEMPTS));
      await wait(1000);
    }
    expect(provider.attempts).toHaveLength(MAX_ATTEMPTS);
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ held: 1, retrying: 0, delivered: 0 });
  });

  it("a run that dies between the marker and the send spends no attempt and keeps the earlier marker", async () => {
    await request();
    await drainWithLease(instance(), losingProvider().transport);
    await wait(PAUSES[0]);
    const before = await row();
    const provider = syntheticMailProvider({ withLookup: false });
    const failing = crashingAt(instance(), /^SELECT id FROM event_outbox WHERE id = ANY/);
    expect(await drainWithLease(failing, provider.transport)).toMatchObject({ aborted: true, retrying: 1 });
    expect([provider.attempts.length, await row()]).toEqual([0, before]);
  });
});

describe("a verification mail with an uncertain result", () => {
  const drain = (transport = losingProvider().transport) => drainWithLease(mail, transport);

  it("a retry that arrives makes the link work, for a full 24 hours", async () => {
    const { token } = await request();
    await drain();
    expect(await verifyDataRequest(admin, token, { now: new Date() })).toEqual({ verified: false });
    await wait(PAUSES[0]);
    expect(await drain(syntheticMailProvider({ withLookup: false }).transport)).toMatchObject({ delivered: 1, held: 0, retrying: 0, remaining: 0 });
    expect(await row()).toMatchObject({ attempts: 2, delivered: true });
    const { rows } = await admin.query("SELECT verification_expires_at > now() + interval '23 hours 59 minutes' AS full FROM data_requests");
    expect(rows).toEqual([{ full: true }]);
    expect(await verifyDataRequest(admin, token, { now: new Date() })).toEqual({ verified: true });
  });

  it.each([[503, 1], [400, 2]])("a clear refusal (%i) of the retry does not wipe the earlier unknown outcome", async (status, attempts) => {
    await request();
    await drain();
    await wait(PAUSES[0]);
    const { marker } = await row();
    const refusing = { configured: true, send: async () => { throw new MailProviderRejectionError(status); } };
    expect(await drain(refusing)).toMatchObject({ failed: 1, uncertain: 0, retrying: 1 });
    expect(await row()).toEqual({ attempts, marker, delivered: false });
  });

  it("a last attempt that is refused after an unknown one is held, not dead", async () => {
    await request();
    await drain();
    await admin.query("UPDATE event_outbox SET attempts = 4");
    await wait(PAUSES[3]);
    const refusing = { configured: true, send: async () => { throw new MailProviderRejectionError(400); } };
    expect(await drain(refusing)).toMatchObject({ failed: 1, held: 1, dead: 0, retrying: 0 });
  });

  it.each([
    ["expired in the queue", "UPDATE data_requests SET verification_queue_expires_at = now() - interval '1 second'"],
    ["closed as expired", "UPDATE data_requests SET verification_state = 'expired', verification_token_hash = NULL"],
    ["already verified", "UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL"],
    ["erased", "DELETE FROM data_requests"],
  ])("a request that is %s is not mailed again", async (_what, sql) => {
    await request();
    await drain();
    await admin.query(sql);
    await wait(PAUSES[0]);
    const provider = syntheticMailProvider({ withLookup: false });
    expect(await drain(provider.transport)).toMatchObject({ delivered: 0, dropped: 1, held: 0, retrying: 0, remaining: 0 });
    expect([provider.attempts.length, (await admin.query("SELECT 1 FROM event_outbox")).rowCount]).toEqual([0, 0]);
  });

  it("every attempt takes a place in the daily budget, and a retry waits when it is full", async () => {
    await request();
    await drain();
    await wait(PAUSES[0]);
    const fill = (count: number) => admin.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at)
       SELECT 'data_request_verification', gen_random_uuid(), '{}', now(), now() FROM generate_series(1, $1)`, [count]);
    await fill(DATA_REQUEST_MAIL_LIMIT - 1); // with the uncertain mail itself: full
    const provider = syntheticMailProvider({ withLookup: false });
    expect(await drain(provider.transport)).toMatchObject({ delivered: 0, retrying: 1, remaining: 1 });
    // Three attempts are three possible mails: 57 others fill the day, 56 leave one place.
    await admin.query("DELETE FROM event_outbox WHERE delivered_at IS NOT NULL");
    await admin.query("UPDATE event_outbox SET attempts = 3");
    await wait(PAUSES[2]);
    await fill(DATA_REQUEST_MAIL_LIMIT - 3);
    expect(await drain(provider.transport)).toMatchObject({ delivered: 0 });
    await admin.query("DELETE FROM event_outbox WHERE id = (SELECT id FROM event_outbox WHERE delivered_at IS NOT NULL LIMIT 1)");
    expect(await drain(provider.transport)).toMatchObject({ delivered: 1 });
  });

  it("clear refusals take no place in the daily budget: the delivered mail counts once", async () => {
    await request();
    const refusing = { configured: true, send: async () => { throw new MailProviderRejectionError(400); } };
    for (let i = 0; i < 4; i += 1) await drain(refusing);
    expect(await row()).toEqual({ attempts: 4, marker: null, delivered: false });
    expect(await drain(syntheticMailProvider({ withLookup: false }).transport)).toMatchObject({ delivered: 1 });
    expect(await row()).toMatchObject({ attempts: 1, delivered: true });
  });

  it("the lease holds: two runs at once retry once, and a run that lost it retries nothing and spends nothing", async () => {
    await request();
    await drain();
    await wait(PAUSES[0]);
    const before = await row();
    // The provider keeps its answer back until `answer` is called; `sending` resolves when a mail has reached it.
    let answer!: () => void;
    let reached!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const sending = new Promise<void>((resolve) => { reached = resolve; });
    const provider = syntheticMailProvider({ withLookup: false, whileSending: () => { reached(); return answered; } });
    let connections = 0; // take, count, claim
    const frozen: ClientSource = { connect: async () => {
      connections += 1;
      if (connections === 3) {
        await admin.query("UPDATE mail_drain_lease SET acquired_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute'");
        await takeDrainLease(admin);
      }
      return mail.connect();
    } };
    expect(await drainWithLease(frozen, provider.transport)).toMatchObject({ aborted: true, delivered: 0 });
    expect([provider.attempts.length, await row()]).toEqual([0, before]);
    await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
    // The first run is inside the provider call for as long as the second one asks.
    const first = drain(provider.transport);
    await Promise.race([sending, first]);
    const second = await drain(provider.transport).finally(answer);
    expect([(await first).busy, second.busy, provider.attempts.length]).toEqual([false, true, 1]);
    expect([(await first).delivered, second.delivered]).toEqual([1, 0]);
  });

  it("a first mail goes before a retry", async () => {
    await request("first@example.com");
    await drain();
    await wait(PAUSES[0]);
    await request("second@example.com");
    const provider = syntheticMailProvider({ withLookup: false });
    expect(await drain(provider.transport)).toMatchObject({ delivered: 2 });
    expect(provider.attempts.map((m) => m.to)).toEqual(["second@example.com", "first@example.com"]);
  });

  it("without a provider it is reported as waiting, not as healthy", async () => {
    await request();
    await drain();
    await wait(PAUSES[0]);
    expect(await drain(unconfiguredTransport())).toMatchObject({ skipped: 1, remaining: 1, retrying: 1, held: 0 });
  });

  it.each([["a lead note", {}], ["the lead summary", { deferred: true }]])("%s stays held after one uncertain answer", async (_what, extra) => {
    await admin.query(
      `WITH lead AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
         VALUES ('Ada', 'a@example.com', 'studio', 'hello', 'tr', repeat('d', 64)) RETURNING id)
       INSERT INTO event_outbox (event_type, aggregate_id, payload_json) SELECT 'lead_internal_route', id, $1::jsonb FROM lead`,
      [JSON.stringify({ receiptId: "YL-1", route: "studio", intent: "studio", ...extra })]);
    const provider = losingProvider();
    expect(await drain(provider.transport)).toMatchObject({ uncertain: 1, held: 1, retrying: 0 });
    for (let i = 0; i < 3; i += 1) {
      await wait(1000);
      expect(await drain(provider.transport)).toMatchObject({ held: 1, retrying: 0, remaining: 0 });
    }
    expect([provider.attempts.length, (await row()).attempts]).toEqual([1, 1]);
  });
});
