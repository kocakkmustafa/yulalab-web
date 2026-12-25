import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import {
  createDataRequest,
  hashToken,
  purgeDataRequestResidue,
  verifyDataRequest,
} from "@/server/data-requests";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
  openDataRequestLink,
  deriveDataRequestToken,
  deriveFirstDataRequestToken,
} from "@/server/data-request-token";
import { DATA_REQUEST_MAIL_LIMIT, raiseAlert } from "@/server/mail-admission";
import { drainOutbox, MailProviderRejectionError, MAX_ATTEMPTS, type MailMessage, type MailTransport } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";

installFakeTemplateIds();

const SCHEMA = "t_data_request_delivery";
const CURRENT_KEY_ID = "2026-08-current";
const CURRENT_SECRET = "test-only-current-secret-with-at-least-32-bytes";
const PREVIOUS_KEY_ID = "2026-07-previous";
const PREVIOUS_SECRET = "test-only-previous-secret-with-at-least-32-bytes";
const INTAKE_ROLE = "t_dsr_delivery_intake";
const MAIL_ROLE = "t_dsr_delivery_mail";
const PURGE_ROLE = "t_dsr_delivery_purge";
// Stay inside the real 30-day queue window while leaving room for DB clock skew.
const NOW = new Date(Date.now() - 60_000);
let pool: Pool;

function configuredTransport(sent: MailMessage[]): MailTransport {
  return {
    configured: true,
    async send(message) {
      sent.push(message);
    },
  };
}

beforeAll(async () => {
  pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 6 });
  const migrations = [1, 2, 3].map((number) => readFileSync(
    path.resolve(import.meta.dirname, `../db/migrations/000${number}_${[
      "attribution", "leads_consents_outbox", "data_request_verification"
    ][number - 1]}.sql`), "utf8",
  )).join("\n");
  const migration4 = readFileSync(
    path.resolve(import.meta.dirname, "../db/migrations/0004_access_boundary.sql"),
    "utf8",
  );
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    CREATE SCHEMA ${SCHEMA};
    SET LOCAL search_path = ${SCHEMA};
    ${migrations}
    DROP ROLE IF EXISTS ${INTAKE_ROLE};
    DROP ROLE IF EXISTS ${MAIL_ROLE};
    DROP ROLE IF EXISTS ${PURGE_ROLE};
    CREATE ROLE ${INTAKE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE ${MAIL_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE ${PURGE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    SELECT set_config('yulalab.runtime_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
    SELECT set_config('yulalab.intake_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.mail_role', '${MAIL_ROLE}', false);
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', false);
    ${migration4}
    COMMIT;
  `);
  await applyMailDrainMigrations(pool, MAIL_ROLE);
});

afterAll(async () => {
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE};
    COMMIT;`);
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = CURRENT_KEY_ID;
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = CURRENT_SECRET;
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR =
    FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN =
    FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
  vi.restoreAllMocks();
});

describe("durable verification delivery", () => {
  it("durable abuse boundary: concurrent same-type intake yields one outbox row and at most one mail", async () => {
    const other = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 2 });
    try {
      await Promise.all([
        createDataRequest(
          pool,
          { email: "Mail.Target@Example.com", requestType: "access", locale: "tr" },
          { now: NOW },
        ),
        createDataRequest(
          other,
          { email: " mail.target@example.COM ", requestType: "access", locale: "en" },
          { now: NOW },
        ),
      ]);
    } finally {
      await other.end();
    }

    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
    // One mail; the other form took the place of one and says nothing about the person (YL-092).
    const queued = (await pool.query("SELECT payload_json FROM event_outbox ORDER BY payload_json->>'repeated' NULLS FIRST")).rows;
    expect(queued.map((row) => row.payload_json)).toEqual([expect.objectContaining({ tokenKeyId: expect.any(String) }), { repeated: true }]);
    const sent: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(sent))).toMatchObject({ delivered: 1, dropped: 1, remaining: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("mail.target@example.com");
  });

  it("delivers separate verification work for separate rights at the same address", async () => {
    await createDataRequest(
      pool,
      { email: "rights@example.com", requestType: "access", locale: "tr" },
      { now: NOW },
    );
    await createDataRequest(
      pool,
      { email: "RIGHTS@example.com", requestType: "correct", locale: "en" },
      { now: NOW },
    );

    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(2);
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(2);
    const sent: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(sent))).toMatchObject({ delivered: 2 });
    expect(sent).toHaveLength(2);
  });

  it("re-derives the capability from the aggregate pointer without persisting plaintext", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "ada@example.com", requestType: "delete", locale: "en" },
      { now: NOW },
    );
    const request = await pool.query(
      "SELECT id, verification_token_hash FROM data_requests",
    );
    const outbox = await pool.query("SELECT aggregate_id, payload_json FROM event_outbox");

    expect(token).toBe(deriveDataRequestToken(request.rows[0].id, "ada@example.com", CURRENT_SECRET));
    expect(request.rows[0].verification_token_hash).toBe(hashToken(token));
    expect(JSON.stringify(request.rows[0])).not.toContain(token);
    expect(JSON.stringify(outbox.rows[0])).not.toContain(token);
    expect(outbox.rows[0].aggregate_id).toBe(request.rows[0].id);

    const sent: MailMessage[] = [];
    const result = await drainOutbox(pool, configuredTransport(sent));
    expect(result).toMatchObject({ delivered: 1, failed: 0, blocked: 0, remaining: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("ada@example.com");
    expect(sent[0].locale).toBe("en");
    const [page, link] = String(sent[0].data.verificationUrl).split("#token=");
    expect([page, openDataRequestLink(link, new Date())]).toEqual(["https://yulalab.com/en/data-request/verify", token]);
  });

  it("starts a full 24-hour window only when a five-day-old queue row is prepared", async () => {
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    await createDataRequest(
      pool,
      { email: "ada@example.com", requestType: "access", locale: "tr" },
      { now: fiveDaysAgo },
    );
    const queued = await pool.query(
      "SELECT verification_sent_at, verification_expires_at FROM data_requests",
    );
    expect(queued.rows[0]).toEqual({ verification_sent_at: null, verification_expires_at: null });
    await pool.query("UPDATE data_requests SET purge_at = now() + interval '5 minutes'");
    await pool.query("UPDATE event_outbox SET purge_at = now() + interval '5 minutes'");

    await drainOutbox(pool, configuredTransport([]));
    const { rows } = await pool.query(
      `SELECT verification_sent_at IS NOT NULL AS sent,
              EXTRACT(EPOCH FROM (verification_expires_at - verification_sent_at))::int AS seconds,
              EXTRACT(EPOCH FROM (request.purge_at - verification_sent_at))::int AS request_purge_seconds,
              EXTRACT(EPOCH FROM (outbox.purge_at - outbox.delivered_at))::int AS outbox_purge_seconds
         FROM data_requests request
         JOIN event_outbox outbox ON outbox.aggregate_id = request.id`,
    );
    expect(rows[0]).toEqual({
      sent: true,
      seconds: 24 * 60 * 60,
      request_purge_seconds: 24 * 60 * 60,
      outbox_purge_seconds: 24 * 60 * 60,
    });
  });

  it("does not burn the window on provider failure and starts a full window on retry", async () => {
    await createDataRequest(
      pool,
      { email: "retry-window@example.com", requestType: "access", locale: "en" },
      { now: NOW },
    );
    const failing: MailTransport = {
      configured: true,
      async send() {
        throw new MailProviderRejectionError(400);
      },
    };

    expect(await drainOutbox(pool, failing)).toMatchObject({ failed: 1, delivered: 0 });
    const afterFailure = await pool.query(
      "SELECT verification_sent_at, verification_expires_at FROM data_requests",
    );
    expect(afterFailure.rows[0]).toEqual({
      verification_sent_at: null,
      verification_expires_at: null,
    });

    const sent: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(sent))).toMatchObject({
      failed: 0,
      delivered: 1,
    });
    const afterRetry = await pool.query(
      `SELECT verification_sent_at IS NOT NULL AS sent,
              EXTRACT(EPOCH FROM (verification_expires_at - verification_sent_at))::int AS seconds
         FROM data_requests`,
    );
    expect(afterRetry.rows[0]).toEqual({ sent: true, seconds: 24 * 60 * 60 });
    expect(sent).toHaveLength(1);
  });

  it("delivers with the previous key after rotation and rejects an unknown retired key", async () => {
    const first = await createDataRequest(
      pool,
      { email: "rotation@example.com", requestType: "access", locale: "en" },
      { now: NOW },
    );
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV] = CURRENT_KEY_ID;
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV] = CURRENT_SECRET;
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = PREVIOUS_KEY_ID;
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = PREVIOUS_SECRET;

    const sent: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(sent))).toMatchObject({ delivered: 1 });
    expect(sent[0].data.verificationUrl).toContain(first.token);

    await createDataRequest(
      pool,
      { email: "retired@example.com", requestType: "delete", locale: "tr" },
      { now: NOW },
    );
    await pool.query(
      "UPDATE data_requests SET verification_token_key_id = 'retired-unknown' WHERE email = $1",
      ["retired@example.com"],
    );
    const blocked = await drainOutbox(pool, configuredTransport([]));
    expect(blocked).toMatchObject({ delivered: 0, blocked: 1 });
    const row = await pool.query(
      `SELECT attempts, delivered_at FROM event_outbox
        WHERE aggregate_id = (SELECT id FROM data_requests WHERE email = $1)`,
      ["retired@example.com"],
    );
    expect(row.rows[0]).toEqual({ attempts: 0, delivered_at: null });
  });

  const idOf = async () => (await pool.query("SELECT id FROM data_requests")).rows[0].id as string;
  const putToken = (token: string) => pool.query("UPDATE data_requests SET verification_token_hash = $1", [hashToken(token)]);

  it("a link belongs to one address: it is neither mailed nor accepted for a request of another address", async () => {
    await createDataRequest(pool, { email: "eve@example.test", requestType: "access", locale: "en" }, { now: NOW });
    const mine: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(mine))).toMatchObject({ delivered: 1 });
    const link = String(mine[0].data.verificationUrl).split("token=")[1];
    const number = await idOf();
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");

    // The same number again, for another address, with the hash of the link that is already known.
    await createDataRequest(pool, { email: "ada@example.test", requestType: "delete", locale: "en" }, { now: NOW });
    await pool.query("UPDATE data_requests SET id = $1", [number]);
    await pool.query("UPDATE event_outbox SET aggregate_id = $1", [number]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const known of [link, deriveFirstDataRequestToken(number, CURRENT_SECRET)]) {
      await putToken(known);
      expect(await drainOutbox(pool, configuredTransport([]))).toMatchObject({ delivered: 0, blocked: 1 });
      expect(await verifyDataRequest(pool, known, { now: new Date() })).toEqual({ verified: false });
    }
    const lines = errors.mock.calls.map((call) => call.join(" "));
    expect(lines.filter((line) => line.includes("does not fit its request"))).toHaveLength(2);
    expect(lines.join()).not.toMatch(/@|[0-9a-f]{8}-/);
  });

  it("the first form of the link: one already mailed stays valid, one still waiting is mailed only under the previous key", async () => {
    await createDataRequest(pool, { email: "ada@example.test", requestType: "access", locale: "en" }, { now: NOW });
    const first = deriveFirstDataRequestToken(await idOf(), CURRENT_SECRET);
    await putToken(first);
    expect(await drainOutbox(pool, configuredTransport([]))).toMatchObject({ delivered: 0, blocked: 1 });

    process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV] = CURRENT_KEY_ID;
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV] = CURRENT_SECRET;
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = PREVIOUS_KEY_ID;
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = PREVIOUS_SECRET;
    const sent: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(sent))).toMatchObject({ delivered: 1, blocked: 0 });
    expect(sent[0].data.verificationUrl).toContain(first);

    // Mailed: it opens whatever keys the site has now.
    delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
    delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
    expect(await verifyDataRequest(pool, first, { now: new Date() })).toEqual({ verified: true });
  });

  it("blocks without the token secret and spends no retry", async () => {
    await createDataRequest(
      pool,
      { email: "ada@example.com", requestType: "correct", locale: "tr" },
      { now: NOW },
    );
    delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV];

    const result = await drainOutbox(pool, configuredTransport([]));
    expect(result).toMatchObject({ delivered: 0, failed: 0, blocked: 1 });
    expect(result.missingConfig).toContain(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV);
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows[0]).toMatchObject({ attempts: 0, delivered_at: null });
  });

  it("never writes a capability, address, or provider payload to an error log", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "private@example.com", requestType: "delete", locale: "tr" },
      { now: NOW },
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
      errors.push(parts.map(String).join(" "));
    });
    const failing: MailTransport = {
      configured: true,
      async send() {
        throw new Error(`provider echoed private@example.com ${token}`);
      },
    };

    const result = await drainOutbox(pool, failing);
    expect(result.failed).toBe(1);
    expect(errors.join(" ")).not.toContain("private@example.com");
    expect(errors.join(" ")).not.toContain(token);
  });

  it("retries provider failures and exposes the permanently dead row", async () => {
    await createDataRequest(
      pool,
      { email: "retry@example.com", requestType: "access", locale: "tr" },
      { now: NOW },
    );
    const failing: MailTransport = {
      configured: true,
      async send() {
        throw new MailProviderRejectionError(400);
      },
    };
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const result = await drainOutbox(pool, failing);
      expect(result.failed).toBe(1);
    }
    const final = await drainOutbox(pool, configuredTransport([]));
    expect(final).toMatchObject({ delivered: 0, remaining: 0, dead: 1 });
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows[0]).toMatchObject({ attempts: MAX_ATTEMPTS, delivered_at: null });
  });

  it("drops the pointer when its data-request address has been erased", async () => {
    await createDataRequest(
      pool,
      { email: "erased@example.com", requestType: "delete", locale: "tr" },
      { now: NOW },
    );
    await pool.query("DELETE FROM data_requests");
    const result = await drainOutbox(pool, configuredTransport([]));
    expect(result).toMatchObject({ delivered: 0, dropped: 1, remaining: 0 });
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(0);
  });

  it("does not let a purge race delete a request whose provider call holds the outbox lock", async () => {
    const queueDeadline = new Date(Date.now() + 60_000);
    const purgeAt = new Date(queueDeadline.getTime() + 60_000);
    await createDataRequest(
      pool,
      { email: "race@example.com", requestType: "delete", locale: "tr" },
      { now: NOW },
    );
    await pool.query(
      "UPDATE data_requests SET verification_queue_expires_at = $1, purge_at = $1",
      [queueDeadline],
    );

    let release!: () => void;
    let started!: () => void;
    const providerStarted = new Promise<void>((resolve) => { started = resolve; });
    const providerRelease = new Promise<void>((resolve) => { release = resolve; });
    const slowTransport: MailTransport = {
      configured: true,
      async send() {
        started();
        await providerRelease;
      },
    };

    const drain = drainOutbox(pool, slowTransport);
    await providerStarted;
    const purged = await purgeDataRequestResidue(
      pool,
      purgeAt,
    );
    expect(purged).toEqual({ expired: 0, deleted: 0 });
    release();
    await drain;
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
  });
});

// WEB-059 P4b: a full data-request mail bucket loses nothing; the mail waits.
describe("deferred data-request verification mail", () => {
  /** `count` verification mails already delivered, `hoursAgo` hours ago (bucket filler). */
  async function fillDeliveredBucket(count: number, hoursAgo: number) {
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at)
       SELECT 'data_request_verification', gen_random_uuid(), '{}'::jsonb,
              now() - interval '1 hour' * $2, now() - interval '1 hour' * $2
         FROM generate_series(1, $1)`,
      [count, hoursAgo],
    );
  }

  it("a held verification keeps its place in the 24 h bucket: it may have been delivered", async () => {
    await fillDeliveredBucket(DATA_REQUEST_MAIL_LIMIT, 2);
    await pool.query("UPDATE event_outbox SET send_started_at = delivered_at, delivered_at = NULL, attempts = 5 WHERE id = (SELECT id FROM event_outbox LIMIT 1)");
    await createDataRequest(pool, { email: "waiting@example.com", requestType: "access", locale: "tr" }, { now: NOW });
    const sent: MailMessage[] = [];
    expect(await drainOutbox(pool, configuredTransport(sent))).toMatchObject({ delivered: 0, held: 1, retrying: 0, remaining: 1 });
    expect(sent).toHaveLength(0);
  });

  it("a held alert row does not mute the next alert", async () => {
    await raiseAlert(pool as never, NOW);
    await pool.query("UPDATE event_outbox SET send_started_at = now()");
    await raiseAlert(pool as never, NOW);
    await raiseAlert(pool as never, NOW);
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE send_started_at IS NULL")).rowCount).toBe(1);
  });

  it("holds a deferred request while 60 were delivered in the last 24 h, counts it, then sends it when a place frees up", async () => {
    await fillDeliveredBucket(DATA_REQUEST_MAIL_LIMIT, 2);
    await createDataRequest(pool, { email: "waiting@example.com", requestType: "access", locale: "tr" }, { now: NOW });
    await pool.query(
      "UPDATE event_outbox SET payload_json = payload_json || '{\"requestDeferred\": true}'::jsonb WHERE delivered_at IS NULL",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const sent: MailMessage[] = [];
    const held = await drainOutbox(pool, configuredTransport(sent));
    expect(sent).toHaveLength(0);
    expect(held).toMatchObject({ delivered: 0, deferredRequests: 1, aborted: false });
    expect(warn).toHaveBeenCalledWith("data requests waiting for mail budget: verification mails deferred");
    // Held, not failed: no attempt spent, the request row is untouched.
    expect((await pool.query("SELECT attempts FROM event_outbox WHERE delivered_at IS NULL")).rows).toEqual([{ attempts: 0 }]);

    // The fillers age out of the rolling 24 h: a place is free, the mail goes.
    await pool.query("UPDATE event_outbox SET created_at = now() - interval '26 hours', delivered_at = now() - interval '25 hours' WHERE delivered_at IS NOT NULL");
    const released = await drainOutbox(pool, configuredTransport(sent));
    expect(sent.map((m) => m.to)).toEqual(["waiting@example.com"]);
    expect(released).toMatchObject({ delivered: 1, deferredRequests: 0 });
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE delivered_at IS NULL")).rowCount).toBe(0);
  }, 60_000);
});

// WEB-059 P4b: a data request's mail is never held up by lead traffic.
describe("data-request mail has priority over lead notes and the lead summary", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE leads CASCADE");
    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
    process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
  });

  /** A lead plus its outbox row, created BEFORE any data request in these tests. */
  async function queueLeadNote(deferred: boolean) {
    const { rows } = await pool.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
       VALUES ('Ada', 'lead@example.com', 'studio', 'hello', 'tr', repeat('d', 64)) RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
       VALUES ('lead_internal_route', $1, $2::jsonb, now() - interval '1 hour')`,
      [rows[0].id, JSON.stringify({ receiptId: "YL-PRIO", route: "studio", intent: "studio", ...(deferred ? { deferred: true } : {}) })],
    );
  }

  it("sends the verification mail before an OLDER instant lead note", async () => {
    await queueLeadNote(false);
    await createDataRequest(pool, { email: "dsr-priority@example.com", requestType: "delete", locale: "en" }, { now: NOW });
    const sent: MailMessage[] = [];
    await drainOutbox(pool, configuredTransport(sent));
    expect(sent.map((m) => m.eventType)).toEqual(["data_request_verification", "lead_internal_route"]);
  });

  it("sends the warning mail when ONLY data requests are deferred (no deferred lead at all), at most once per 24 h", async () => {
    for (let i = 0; i < DATA_REQUEST_MAIL_LIMIT + 1; i += 1) {
      // The 61st (deferred) is the newest, so the 10-per-run batch (oldest first) leaves it waiting.
      await createDataRequest(pool, { email: `only-dsr-${i}@example.com`, requestType: "access", locale: "tr" },
        { now: new Date(NOW.getTime() + i * 1000) });
    }
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const sent: MailMessage[] = [];
    const first = await drainOutbox(pool, configuredTransport(sent));
    const warning = sent.filter((m) => m.eventType === "lead_internal_route");
    expect(warning).toHaveLength(1);
    expect(warning[0].data).toMatchObject({ digest: true, count: "0" });
    expect(String(warning[0].data.intent)).toContain("ertelenmiş veri talebi: 1");
    expect(first).toMatchObject({ digests: 1 });
    // Stamped: no second warning mail inside the 24 h interval, however often the drain runs.
    const again: MailMessage[] = [];
    await drainOutbox(pool, configuredTransport(again));
    expect(again.filter((m) => m.eventType === "lead_internal_route")).toHaveLength(0);
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE payload_json->>'alert' = 'true' AND delivered_at IS NULL")).rowCount).toBe(0);
  }, 60_000);

  it("sends the warning mail when a data request was REFUSED at the storage ceiling (nothing stored, no deferred lead)", async () => {
    await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_queue_expires_at, purge_at, created_at)
       SELECT 'cap-' || i || '@example.com', 'access', 'verified', NULL,
              'k', $1::timestamptz + interval '30 days', $1::timestamptz + interval '30 days', $1::timestamptz
         FROM generate_series(1, 300) i`,
      [NOW],
    );
    await expect(createDataRequest(pool, { email: "refused@example.com", requestType: "access", locale: "tr" }, { now: NOW }))
      .rejects.toMatchObject({ name: "DataRequestCapacityError" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const sent: MailMessage[] = [];
    await drainOutbox(pool, configuredTransport(sent));
    expect(sent.map((m) => m.eventType)).toEqual(["lead_internal_route"]);
    expect(String(sent[0].data.intent)).toContain("veri talebi günlük depolama tavanı doldu");
  });

  it("names a data request whose attempts ran out in the warning mail, and logs a fixed line (review N-1)", async () => {
    await createDataRequest(pool, { email: "dead@example.com", requestType: "access", locale: "tr" }, { now: NOW });
    await pool.query("UPDATE event_outbox SET attempts = 5");
    // The next intake sees the dead row and raises the alert.
    await createDataRequest(pool, { email: "alive@example.com", requestType: "access", locale: "tr" }, { now: NOW });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const sent: MailMessage[] = [];
    await drainOutbox(pool, configuredTransport(sent));
    const summary = sent.find((m) => m.eventType === "lead_internal_route");
    expect(String(summary?.data.intent)).toContain("gönderilemeyen (deneme hakkı bitti) veri talebi: 1");
    expect(error).toHaveBeenCalledWith("data requests could not be mailed within the retry limit");
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("dead@example.com"));
  });

  it("names the waiting deferred data requests in the lead summary warning", async () => {
    await queueLeadNote(true);
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at)
       SELECT 'data_request_verification', gen_random_uuid(), '{}'::jsonb, now() - interval '2 hours', now() - interval '2 hours'
         FROM generate_series(1, $1)`,
      [DATA_REQUEST_MAIL_LIMIT],
    );
    await createDataRequest(pool, { email: "dsr-waits@example.com", requestType: "access", locale: "tr" }, { now: NOW });
    await pool.query(
      "UPDATE event_outbox SET payload_json = payload_json || '{\"requestDeferred\": true}'::jsonb WHERE delivered_at IS NULL AND event_type = 'data_request_verification'",
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const sent: MailMessage[] = [];
    const result = await drainOutbox(pool, configuredTransport(sent));
    expect(sent.map((m) => m.eventType)).toEqual(["lead_internal_route"]);
    expect(String(sent[0].data.intent)).toContain("ertelenmiş veri talebi: 1");
    expect(result).toMatchObject({ digests: 1, deferredRequests: 1 });
  });

  it("sends the verification mail before the lead summary, which always goes last", async () => {
    await queueLeadNote(true);
    await createDataRequest(pool, { email: "dsr-first@example.com", requestType: "access", locale: "tr" }, { now: NOW });
    const sent: MailMessage[] = [];
    const result = await drainOutbox(pool, configuredTransport(sent));
    expect(sent.map((m) => m.eventType)).toEqual(["data_request_verification", "lead_internal_route"]);
    expect(sent[1].data).toMatchObject({ digest: true, count: "1" });
    expect(result).toMatchObject({ delivered: 2, digests: 1 });
  });
});
