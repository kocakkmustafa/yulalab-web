import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { createLead, type LeadInput } from "@/server/leads";
import {
  DATA_REQUEST_DAILY_ROW_CAP,
  DATA_REQUEST_DEFERRED_QUEUE_CAP,
  DATA_REQUEST_MAIL_LIMIT,
  LEAD_DAILY_ROW_CAP,
  LEAD_INSTANT_LIMIT,
  MAIL_JOBS_PER_LEAD,
  StorageCapExceededError,
} from "@/server/mail-admission";
import {
  createDataRequest,
  verifyDataRequest,
  hashToken,
  purgeExpiredVerifications,
} from "@/server/data-requests";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
  dataRequestTokenKeyring,
  deriveDataRequestToken,
} from "@/server/data-request-token";

/**
 * A data request is a capability question, not a form question.
 *
 * Acting on an unverified "delete my data" is itself a way to delete
 * somebody else's, so a submission may only ever create a `pending` row, and
 * the token that proves ownership is treated as a secret: hashed at rest,
 * time-limited, and spent on use.
 */
const SCHEMA = "t_data_requests";
const CURRENT_KEY_ID = "2026-08-current";
const CURRENT_SECRET = "test-only-current-data-request-secret-32-bytes";
const PREVIOUS_KEY_ID = "2026-07-previous";
const PREVIOUS_SECRET = "test-only-previous-data-request-secret-32-bytes";
const INTAKE_ROLE = "t_data_requests_intake";
const MAIL_ROLE = "t_data_requests_mail";
const PURGE_ROLE = "t_data_requests_purge";
let pool: Pool;

beforeAll(async () => {
  pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 6 });
  const migrations = [
    "../db/migrations/0001_attribution.sql",
    "../db/migrations/0002_leads_consents_outbox.sql",
    "../db/migrations/0003_data_request_verification.sql",
  ].map((file) => readFileSync(path.resolve(import.meta.dirname, file), "utf8")).join("\n");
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
});

afterAll(async () => {
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE};
    COMMIT;`);
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE leads, lead_consents, data_requests, event_outbox CASCADE");
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = CURRENT_KEY_ID;
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = CURRENT_SECRET;
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
});

const NOW = new Date("2026-08-19T10:00:00Z");

describe("shared durable mail admission", () => {
  const lead = (id: number): LeadInput => ({
    name: "Admission test", email: `lead-${id}@example.com`, message: "Please contact me.",
    intent: "partnership", locale: "en",
  });
  const request = (id: number) => ({ email: `request-${id}@example.com`, requestType: "access" as const });
  const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
  async function fillRequests(count: number) {
    for (let i = 0; i < count; i += 1) await createDataRequest(pool, request(i), { now: NOW });
  }
  // One mail job per lead (WEB-059 P4); the lead bucket is 40 = 39 instant notes + 1 summary (P4b).
  const INSTANT = LEAD_INSTANT_LIMIT / MAIL_JOBS_PER_LEAD;
  const outboxCount = async (where = "true") =>
    (await pool.query(`SELECT count(*)::int AS n FROM event_outbox WHERE ${where}`)).rows[0].n as number;
  function intakePool() {
    const url = new URL(testDatabaseUrl(SCHEMA));
    url.username = INTAKE_ROLE;
    return new Pool({ connectionString: url.href, max: 3 });
  }

  it("never refuses a lead for the mail budget: 39 instant notes, then stored with the note deferred (restricted-role pools)", async () => {
    const first = intakePool();
    const second = intakePool();
    try {
      expect((await first.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")).rows)
        .toEqual([{ rolsuper: false, rolbypassrls: false }]);
      // 8 attempts beyond the instant budget (39), raced across two pools in waves of BATCH. createLead
      // enforces a 1 s connect/query budget (a production guard), so one big burst measured
      // CPU scheduling on a loaded machine ("lead query deadline exceeded") rather than the cap.
      // Waves keep every wave a real cross-pool race but bound the lock queue a statement waits in.
      const BATCH = 2;
      const DEFERRED = 8;
      const attempts = Array.from({ length: INSTANT + DEFERRED }, (_, i) => () =>
        createLead(i % 2 ? first : second, {
          ...lead(0), email: i % 2 ? " LEAD-0@Example.COM " : "lead-0@example.com",
          message: `Different message ${i}`, intent: i % 2 ? "press" : "partnership",
          locale: i % 2 ? "tr" : "en",
        }, { now: NOW }));
      const outcomes: PromiseSettledResult<{ deferred?: true }>[] = [];
      for (let at = 0; at < attempts.length; at += BATCH) {
        outcomes.push(...(await Promise.allSettled(attempts.slice(at, at + BATCH).map((run) => run()))));
      }
      // Every lead is stored; nothing is refused. The cross-pool race cannot
      // push the instant notes past the budget: exactly INSTANT are instant.
      expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(INSTANT + DEFERRED);
      expect(outcomes.filter((o) => o.status === "fulfilled" && o.value.deferred === true)).toHaveLength(DEFERRED);
      expect((await pool.query("SELECT 1 FROM leads")).rowCount).toBe(INSTANT + DEFERRED);
      expect((await pool.query("SELECT 1 FROM lead_consents")).rowCount).toBe(INSTANT + DEFERRED);
      expect(await outboxCount("payload_json->>'deferred' IS DISTINCT FROM 'true'")).toBe(INSTANT);
      expect(await outboxCount("payload_json->>'deferred' = 'true'")).toBe(DEFERRED);
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  }, 90_000);

  it("preserves an exact retry after the instant budget is full, and keeps the data requests' own 60 places", async () => {
    const original = await createLead(pool, lead(0), { now: NOW });
    for (let i = 1; i < INSTANT + 3; i += 1) await createLead(pool, lead(i), { now: NOW });
    // A retry of a deferred lead gets its own receipt back and stores nothing new.
    const deferred = await createLead(pool, lead(INSTANT + 2), { now: NOW });
    expect(deferred).toMatchObject({ receiptId: expect.stringMatching(/^YL-[0-9A-F]{8}$/) });
    expect((await pool.query("SELECT 1 FROM leads")).rowCount).toBe(INSTANT + 3);
    expect(await createLead(pool, lead(0), { now: NOW })).toEqual(original);
    // Leads cannot spend the data requests' bucket: all 60 still fit instantly;
    // the 61st is NOT lost (WEB-059 P4b): stored, its mail deferred.
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    expect(await outboxCount("event_type = 'data_request_verification' AND payload_json->>'requestDeferred' IS NULL")).toBe(DATA_REQUEST_MAIL_LIMIT);
    await expect(createDataRequest(pool, request(DATA_REQUEST_MAIL_LIMIT), { now: NOW })).resolves.toMatchObject({ deferred: true });
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
    expect(await outboxCount("event_type = 'data_request_verification'")).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
    expect(await outboxCount("payload_json->>'requestDeferred' = 'true'")).toBe(1);
  }, 90_000);

  it("gives the last data-request place to exactly one of two racing data requests; the other is stored and deferred (restricted-role pools)", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT - 1);
    const first = intakePool();
    const second = intakePool();
    try {
      const outcomes = await Promise.allSettled([
        createDataRequest(first, request(900), { now: NOW }),
        createDataRequest(second, request(901), { now: NOW }),
      ]);
      // Neither is lost: one instant, one deferred.
      expect(outcomes.map((o) => o.status)).toEqual(["fulfilled", "fulfilled"]);
      const deferred = outcomes.filter((o) => o.status === "fulfilled" && o.value.deferred === true);
      expect(deferred).toHaveLength(1);
      expect(await outboxCount("event_type = 'data_request_verification'")).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
      expect(await outboxCount("payload_json->>'requestDeferred' = 'true'")).toBe(1);
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  }, 60_000);

  it("lets a lead flood take no data-request place, and a data-request flood refuse no lead", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    for (let i = 0; i < INSTANT + 2; i += 1) {
      await expect(createLead(pool, lead(i), { now: NOW })).resolves.toHaveProperty("receiptId");
    }
    expect(await outboxCount("event_type = 'data_request_verification'")).toBe(DATA_REQUEST_MAIL_LIMIT);
    expect(await outboxCount("event_type = 'lead_internal_route'")).toBe(INSTANT + 2);
  }, 90_000);

  it("reserves pending data-request capacity during a multi-day delivery outage, for jobs that can still be sent", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    // Some attempts spent (a few rejections), none exhausted: still sendable, still reserve a place.
    await pool.query("UPDATE event_outbox SET attempts = 4");
    await expect(createDataRequest(pool, request(900), { now: later(25) })).resolves.toMatchObject({ deferred: true });
    await expect(createDataRequest(pool, request(901), { now: later(49) })).resolves.toMatchObject({ deferred: true });
    // Leads are unaffected by that backlog (their bucket is separate).
    await expect(createLead(pool, lead(0), { now: later(49) })).resolves.toHaveProperty("receiptId");
  }, 60_000);

  it("does not let DEAD rows (attempts exhausted) hold quota or deferred-queue places, and raises the alert for them (review N-1)", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    await pool.query("UPDATE event_outbox SET attempts = 5");
    // 60 dead rows would have blocked the pending quota for their 30-day life; now the next request is instant.
    const next = await createDataRequest(pool, request(900), { now: later(25) });
    expect(next).not.toHaveProperty("deferred");
    // ...and the dead requests are not silent: the alert row is raised (UYARI names them).
    expect(await outboxCount("payload_json->>'alert' = 'true' AND delivered_at IS NULL")).toBe(1);
    // A deferred row that died no longer counts toward the 60-place queue either.
    await pool.query("UPDATE event_outbox SET attempts = 0 WHERE event_type = 'data_request_verification' AND created_at > $1", [later(1)]);
    await pool.query(
      "UPDATE event_outbox SET payload_json = payload_json || '{\"requestDeferred\": true}'::jsonb, attempts = 5 WHERE event_type = 'data_request_verification' AND created_at > $1",
      [later(1)],
    );
    await expect(createDataRequest(pool, request(901), { now: later(25) })).resolves.not.toHaveProperty("deferred");
  }, 60_000);

  it("counts recent data-request source records after delivery or orphan-queue deletion", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    await markPendingVerificationsDelivered();
    await pool.query("UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL");
    // The worker can remove non-pending request jobs; their accepted source
    // records must still spend today's budget.
    await pool.query("DELETE FROM event_outbox");
    await expect(createDataRequest(pool, request(901), { now: later(2) })).resolves.toMatchObject({ deferred: true });
    expect(await outboxCount("event_type = 'data_request_verification'")).toBe(1);
  }, 60_000);

  it("keeps an old undelivered data-request backlog bounded when the admission window expires", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    await expect(createDataRequest(pool, request(901), { now: later(25) })).resolves.toMatchObject({ deferred: true });
    await pool.query("DELETE FROM event_outbox");
    const instant = await createDataRequest(pool, request(902), { now: later(25) });
    expect(instant).toHaveProperty("token");
    expect(instant).not.toHaveProperty("deferred");
  }, 60_000);

  it("holds a new request back while an older deferred one still waits, so it cannot overtake", async () => {
    await createDataRequest(pool, request(0), { now: NOW });
    await pool.query(
      "UPDATE event_outbox SET payload_json = payload_json || '{\"requestDeferred\": true}'::jsonb",
    );
    await expect(createDataRequest(pool, request(1), { now: later(1) })).resolves.toMatchObject({ deferred: true });
  }, 60_000);

  it("stores nothing past the data-request storage ceiling (DataRequestCapacityError), only while 300 sit in the window", async () => {
    await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_queue_expires_at, purge_at, created_at)
       SELECT 'cap-' || i || '@example.com', 'access', 'pending', md5(i::text) || md5((i + 7)::text),
              'k', $1::timestamptz + interval '30 days', $1::timestamptz + interval '30 days', $1::timestamptz
         FROM generate_series(1, $2) i`,
      [NOW, DATA_REQUEST_DAILY_ROW_CAP],
    );
    await expect(createDataRequest(pool, request(1), { now: NOW })).rejects.toMatchObject({ name: "DataRequestCapacityError" });
    // No verification mail row; only the alert row (review O-1).
    expect(await outboxCount("event_type = 'data_request_verification'")).toBe(0);
    expect(await outboxCount("payload_json->>'alert' = 'true'")).toBe(1);
    // CAPACITY BEFORE DUPLICATE (review O-2): an address that already has a
    // request in the window gets the SAME refusal as a new one, so the answer
    // cannot tell a caller that an address has a recent request.
    await expect(createDataRequest(pool, { email: "cap-1@example.com", requestType: "access" }, { now: NOW }))
      .rejects.toMatchObject({ name: "DataRequestCapacityError" });
    await expect(createDataRequest(pool, request(2), { now: later(25) })).resolves.toHaveProperty("token");
  }, 60_000);

  it("bounds the deferred queue at 60 (about a day of sending): past it every request, new or duplicate, is refused", async () => {
    await fillRequests(DATA_REQUEST_MAIL_LIMIT);
    for (let i = 0; i < DATA_REQUEST_DEFERRED_QUEUE_CAP; i += 1) {
      // 2 h later: the hourly global limit (100/h) is not what bounds this test.
      await expect(createDataRequest(pool, request(1000 + i), { now: later(2) })).resolves.toMatchObject({ deferred: true });
    }
    expect(await outboxCount("payload_json->>'requestDeferred' = 'true'")).toBe(DATA_REQUEST_DEFERRED_QUEUE_CAP);
    await expect(createDataRequest(pool, request(2000), { now: later(2) })).rejects.toMatchObject({ name: "DataRequestCapacityError" });
    // A duplicate of a stored request is refused too (no oracle), and nothing is added.
    await expect(createDataRequest(pool, request(1000), { now: later(2) })).rejects.toMatchObject({ name: "DataRequestCapacityError" });
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_MAIL_LIMIT + DATA_REQUEST_DEFERRED_QUEUE_CAP);
    // Deferral and refusal raised exactly one unsent alert row between them.
    expect(await outboxCount("payload_json->>'alert' = 'true' AND delivered_at IS NULL")).toBe(1);
  }, 120_000);

  it("refuses a lead only at the storage ceiling (StorageCapExceededError), and only while 120 sit in the window", async () => {
    await pool.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at)
       SELECT 'Cap', 'cap-' || i || '@example.com', 'partnership', 'filler', 'en', md5(i::text) || md5((i + 7)::text), $1::timestamptz
         FROM generate_series(1, $2) i`,
      [NOW, LEAD_DAILY_ROW_CAP],
    );
    await expect(createLead(pool, lead(1000), { now: NOW })).rejects.toBeInstanceOf(StorageCapExceededError);
    expect((await pool.query("SELECT 1 FROM leads")).rowCount).toBe(LEAD_DAILY_ROW_CAP);
    // Nothing stored, but ONE alert row was committed so the warning mail goes
    // out although no lead was deferred (review O-1); a second refusal adds none.
    expect(await outboxCount("payload_json->>'alert' IS DISTINCT FROM 'true'")).toBe(0);
    expect(await outboxCount("payload_json->>'alert' = 'true' AND delivered_at IS NULL")).toBe(1);
    await expect(createLead(pool, lead(1001), { now: NOW })).rejects.toBeInstanceOf(StorageCapExceededError);
    expect(await outboxCount("payload_json->>'alert' = 'true'")).toBe(1);
    // The window is rolling: a day later the same lead is welcome again.
    await expect(createLead(pool, lead(1000), { now: later(25) })).resolves.toHaveProperty("receiptId");
  });

  it("answers an exact retry even at the storage ceiling (it stores nothing new)", async () => {
    const original = await createLead(pool, lead(1), { now: NOW });
    await pool.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at)
       SELECT 'Cap', 'cap-' || i || '@example.com', 'partnership', 'filler', 'en', md5(i::text) || md5((i + 7)::text), $1::timestamptz
         FROM generate_series(1, $2) i`,
      [NOW, LEAD_DAILY_ROW_CAP],
    );
    expect(await createLead(pool, lead(1), { now: NOW })).toEqual(original);
  });

  it("deduplicates rolling 24-hour retries and accepts a new submission at expiry", async () => {
    const first = await createLead(pool, lead(0), { now: NOW });
    expect(await createLead(pool, lead(0), { now: new Date(later(24).getTime() - 1) })).toEqual(first);
    expect(await createLead(pool, lead(0), { now: later(24) })).not.toEqual(first);
    expect((await pool.query("SELECT 1 FROM leads")).rowCount).toBe(2);
  });
});

async function markPendingVerificationsDelivered() {
  await pool.query(
    `UPDATE data_requests
        SET verification_sent_at = $1,
            verification_expires_at = $1::timestamptz + interval '24 hours'
      WHERE verification_state = 'pending'`,
    [NOW],
  );
}

describe("submitting a request", () => {
  it("creates a pending row and queues a verification message", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "someone@example.com", requestType: "delete" },
      { now: NOW },
    );
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const { rows } = await pool.query("SELECT * FROM data_requests");
    expect(rows).toHaveLength(1);
    expect(rows[0].verification_state).toBe("pending");
    expect(rows[0].completed_at).toBeNull();
    expect(rows[0].verification_token_key_id).toBe(CURRENT_KEY_ID);
    expect(rows[0].verification_sent_at).toBeNull();
    expect(rows[0].verification_expires_at).toBeNull();

    const outbox = await pool.query("SELECT event_type, payload_json FROM event_outbox");
    expect(outbox.rows.map((r) => r.event_type)).toEqual(["data_request_verification"]);
    expect(outbox.rows[0].payload_json).toEqual({
      locale: "tr",
      tokenKeyId: CURRENT_KEY_ID,
    });
  });

  it("never stores the token itself", async () => {
    // The token is a capability: whoever holds it can prove ownership of that
    // address. A database read must not become the ability to verify other
    // people's requests.
    const { token } = await createDataRequest(
      pool,
      { email: "someone@example.com", requestType: "access" },
      { now: NOW },
    );
    const { rows } = await pool.query("SELECT * FROM data_requests");
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(rows[0].verification_token_hash).toBe(hashToken(token));
    expect(token).toBe(deriveDataRequestToken(rows[0].id, "someone@example.com", CURRENT_SECRET));
  });

  it("keeps the token out of the queued payload too", async () => {
    // The outbox row would otherwise be a second copy of the secret, with a
    // different retention and nobody watching it.
    const { token } = await createDataRequest(
      pool,
      { email: "someone@example.com", requestType: "delete" },
      { now: NOW },
    );
    const { rows } = await pool.query("SELECT payload_json FROM event_outbox");
    expect(JSON.stringify(rows[0].payload_json)).not.toContain(token);
  });

  it("does not spend the 24-hour deadline while the request is only queued", async () => {
    await createDataRequest(pool, { email: "a@b.co", requestType: "delete" }, { now: NOW });
    const { rows } = await pool.query(
      "SELECT verification_sent_at, verification_expires_at FROM data_requests",
    );
    expect(rows[0]).toEqual({ verification_sent_at: null, verification_expires_at: null });
  });

  it("parses a bounded current+previous keyring without accepting a retired key", () => {
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV] = PREVIOUS_KEY_ID;
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV] = PREVIOUS_SECRET;
    const keyring = dataRequestTokenKeyring();
    expect(keyring.current).toEqual({ id: CURRENT_KEY_ID, secret: CURRENT_SECRET });
    expect(keyring.previous).toEqual({ id: PREVIOUS_KEY_ID, secret: PREVIOUS_SECRET });
    expect(keyring.byId.get("retired-2026-06")).toBeUndefined();
  });

  it("rejects a half-configured or duplicate-id keyring", () => {
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV] = PREVIOUS_KEY_ID;
    delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
    expect(() => dataRequestTokenKeyring()).toThrow(/keyring/i);

    process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV] = CURRENT_KEY_ID;
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV] = PREVIOUS_SECRET;
    expect(() => dataRequestTokenKeyring()).toThrow(/keyring/i);
  });

  it("durable abuse boundary: deduplicates one normalized recipient and request type across pools", async () => {
    const other = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 2 });
    try {
      await Promise.all([
        createDataRequest(
          pool,
          { email: "  Same.Person@Example.COM ", requestType: "access", locale: "tr" },
          { now: NOW },
        ),
        createDataRequest(
          other,
          { email: "same.person@example.com", requestType: "access", locale: "en" },
          { now: NOW },
        ),
      ]);
    } finally {
      await other.end();
    }

    const requests = await pool.query("SELECT email FROM data_requests");
    const outbox = await pool.query(
      "SELECT payload_json->'repeated' AS repeated FROM event_outbox WHERE event_type = 'data_request_verification' ORDER BY 1 NULLS FIRST",
    );
    expect(requests.rows).toEqual([{ email: "same.person@example.com" }]);
    expect(outbox.rows).toEqual([{ repeated: null }, { repeated: true }]); // One mail, and the place of the other form (YL-092).
  });

  it("does not let an earlier request type suppress another right for the same recipient", async () => {
    await createDataRequest(
      pool,
      { email: "Rights.Holder@Example.com", requestType: "access", locale: "tr" },
      { now: NOW },
    );
    await createDataRequest(
      pool,
      { email: " rights.holder@example.COM ", requestType: "delete", locale: "en" },
      { now: NOW },
    );

    const requests = await pool.query(
      "SELECT email, request_type FROM data_requests ORDER BY request_type",
    );
    expect(requests.rows).toEqual([
      { email: "rights.holder@example.com", request_type: "access" },
      { email: "rights.holder@example.com", request_type: "delete" },
    ]);
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(2);
  });

  it("durable abuse boundary: enforces one atomic global rolling-window quota across pools", async () => {
    for (let index = 0; index < DATA_REQUEST_MAIL_LIMIT - 1; index += 1) {
      await createDataRequest(
        pool,
        { email: `quota-${index}@example.com`, requestType: "access", locale: "tr" },
        { now: NOW },
      );
    }

    const other = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 2 });
    try {
      const settled = await Promise.allSettled([
        createDataRequest(
          pool,
          { email: "quota-last-a@example.com", requestType: "access", locale: "tr" },
          { now: NOW },
        ),
        createDataRequest(
          other,
          { email: "quota-last-b@example.com", requestType: "access", locale: "tr" },
          { now: NOW },
        ),
      ]);
      // Both are stored: exactly one takes the last instant place, the other is deferred.
      expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(2);
      expect(settled.filter((result) => result.status === "fulfilled" && result.value.deferred === true)).toHaveLength(1);
    } finally {
      await other.end();
    }

    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
    expect(
      (await pool.query("SELECT 1 FROM event_outbox WHERE event_type = 'data_request_verification'"))
        .rowCount,
    ).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
  });
});

describe("verifying", () => {
  it("never lets one request capability verify a different request", async () => {
    const first = await createDataRequest(
      pool,
      { email: "first@example.com", requestType: "access" },
      { now: NOW },
    );
    await createDataRequest(
      pool,
      { email: "second@example.com", requestType: "delete" },
      { now: NOW },
    );
    await markPendingVerificationsDelivered();
    expect((await verifyDataRequest(pool, first.token, { now: NOW })).verified).toBe(true);
    const { rows } = await pool.query(
      "SELECT email, verification_state FROM data_requests ORDER BY email",
    );
    expect(rows).toEqual([
      { email: "first@example.com", verification_state: "verified" },
      { email: "second@example.com", verification_state: "pending" },
    ]);
  });

  it("moves a pending request to verified with the right token", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "a@b.co", requestType: "delete" },
      { now: NOW },
    );
    await markPendingVerificationsDelivered();
    const result = await verifyDataRequest(pool, token, { now: NOW });
    expect(result.verified).toBe(true);

    const { rows } = await pool.query("SELECT verification_state FROM data_requests");
    expect(rows[0].verification_state).toBe("verified");
  });

  it("spends the token, so the same link cannot be replayed", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "a@b.co", requestType: "delete" },
      { now: NOW },
    );
    await markPendingVerificationsDelivered();
    await verifyDataRequest(pool, token, { now: NOW });
    const { rows } = await pool.query("SELECT verification_token_hash FROM data_requests");
    expect(rows[0].verification_token_hash).toBeNull();

    const second = await verifyDataRequest(pool, token, { now: NOW });
    expect(second.verified).toBe(false);
  });

  it("lets exactly one concurrent verifier spend the capability", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "race@example.com", requestType: "correct" },
      { now: NOW },
    );
    await markPendingVerificationsDelivered();
    const [first, second] = await Promise.all([
      verifyDataRequest(pool, token, { now: NOW }),
      verifyDataRequest(pool, token, { now: NOW }),
    ]);
    expect([first.verified, second.verified].sort()).toEqual([false, true]);
  });

  it("consumes with one conditional UPDATE RETURNING rather than SELECT then UPDATE", async () => {
    const token = "d".repeat(64);
    // Before 0023; with it the function does the same in the database (tests/data-request-functions.test.ts).
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith("SELECT verify_data_request(")) throw Object.assign(new Error("no such function"), { code: "42883" });
      expect(sql).toMatch(/^\s*(WITH spent AS \(\s*)?UPDATE data_requests/i);
      expect(sql).toMatch(/verification_state\s*=\s*'pending'/i);
      expect(sql).toMatch(/verification_token_hash\s*=\s*\$1/i);
      expect(sql).toMatch(/verification_expires_at\s*>\s*\$2/i);
      expect(sql).toMatch(/RETURNING\s+id/i);
      return { rowCount: 1, rows: [{ id: "11111111-1111-4111-8111-111111111111" }] };
    });

    await expect(
      verifyDataRequest({ query } as never, token, { now: NOW }),
    ).resolves.toEqual({ verified: true });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("creates no row when the server-only token secret is absent", async () => {
    delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV];
    await expect(
      createDataRequest(
        pool,
        { email: "no-secret@example.com", requestType: "delete" },
        { now: NOW },
      ),
    ).rejects.toThrow(/keyring/i);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
  });

  it("refuses a token past its deadline", async () => {
    const { token } = await createDataRequest(
      pool,
      { email: "a@b.co", requestType: "delete" },
      { now: NOW },
    );
    await pool.query(
      "UPDATE data_requests SET verification_sent_at = $1, verification_expires_at = $2",
      [NOW, new Date(NOW.getTime() + 24 * 60 * 60 * 1000)],
    );
    const late = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
    expect((await verifyDataRequest(pool, token, { now: late })).verified).toBe(false);
    const { rows } = await pool.query("SELECT verification_state FROM data_requests");
    expect(rows[0].verification_state).toBe("pending");
  });

  it("refuses an unknown token", async () => {
    await createDataRequest(pool, { email: "a@b.co", requestType: "delete" }, { now: NOW });
    expect((await verifyDataRequest(pool, "f".repeat(64), { now: NOW })).verified).toBe(false);
  });

  it("says the same thing for an unknown token as for a wrong one", async () => {
    // Distinguishing them would turn this endpoint into an oracle for which
    // addresses have requests outstanding.
    const unknown = await verifyDataRequest(pool, "a".repeat(64), { now: NOW });
    const malformed = await verifyDataRequest(pool, "nonsense", { now: NOW });
    expect(unknown).toEqual(malformed);
  });
});

describe("the database refuses impossible states", () => {
  it("will not let a pending request exist without a live token", async () => {
    await expect(
      pool.query(
        `INSERT INTO data_requests (email, request_type, verification_state, verification_token_key_id)
         VALUES ($1,$2,'pending',$3)`,
        ["a@b.co", "delete", CURRENT_KEY_ID],
      ),
    ).rejects.toThrow();
  });

  it("will not keep a token on a request that is no longer pending", async () => {
    await expect(
      pool.query(
        `INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash, verification_token_key_id)
         VALUES ($1,$2,'verified',$3,$4)`,
        ["a@b.co", "delete", "b".repeat(64), CURRENT_KEY_ID],
      ),
    ).rejects.toThrow();
  });

  it("will not complete a request that was never verified", async () => {
    await expect(
      pool.query(
        `INSERT INTO data_requests (
           email, request_type, verification_state, verification_sent_at,
           verification_expires_at, verification_token_hash, verification_token_key_id, completed_at
         ) VALUES ($1,$2,'pending',now(),now()+interval '1 day',$3,$4,now())`,
        ["a@b.co", "delete", "c".repeat(64), CURRENT_KEY_ID],
      ),
    ).rejects.toThrow();
  });

  it("will not store a raw token in the hash column", async () => {
    await expect(
      pool.query(
        `INSERT INTO data_requests (
           email, request_type, verification_state, verification_sent_at,
           verification_expires_at, verification_token_hash, verification_token_key_id
         ) VALUES ($1,$2,'pending',now(),now()+interval '1 day','not-a-hash',$3)`,
        ["a@b.co", "delete", CURRENT_KEY_ID],
      ),
    ).rejects.toThrow();
  });
});

describe("unverified requests do not linger", () => {
  it("expires a pending request whose window has closed and clears its token", async () => {
    await createDataRequest(pool, { email: "a@b.co", requestType: "delete" }, { now: NOW });
    await pool.query(
      "UPDATE data_requests SET verification_sent_at = $1, verification_expires_at = $2",
      [NOW, new Date(NOW.getTime() + 24 * 60 * 60 * 1000)],
    );
    const expired = await purgeExpiredVerifications(
      pool,
      new Date(NOW.getTime() + 25 * 60 * 60 * 1000),
    );
    expect(expired).toBe(1);
    const { rows } = await pool.query(
      "SELECT verification_state, verification_token_hash FROM data_requests",
    );
    expect(rows[0].verification_state).toBe("expired");
    expect(rows[0].verification_token_hash).toBeNull();
  });

  it("leaves a request still inside its window alone", async () => {
    await createDataRequest(pool, { email: "a@b.co", requestType: "delete" }, { now: NOW });
    await pool.query(
      "UPDATE data_requests SET verification_sent_at = $1, verification_expires_at = $2",
      [NOW, new Date(NOW.getTime() + 24 * 60 * 60 * 1000)],
    );
    expect(await purgeExpiredVerifications(pool, NOW)).toBe(0);
  });

  it.each([
    ["verified", "verified"],
    ["expired", "expired"],
    ["never-sent", "pending"],
  ])("removes an outbox-free %s request after retention", async (_label, state) => {
    const purgeAt = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const purgeRun = new Date(purgeAt.getTime() + 1);
    await createDataRequest(
      pool,
      { email: `${_label}@example.com`, requestType: "delete" },
      { now: NOW },
    );
    await pool.query("DELETE FROM event_outbox");
    await pool.query(
      `UPDATE data_requests
          SET verification_state = $1,
              verification_token_hash = CASE WHEN $1 = 'pending' THEN verification_token_hash ELSE NULL END,
              purge_at = $2,
              completed_at = CASE WHEN $1 = 'verified' THEN created_at ELSE NULL END`,
      [state, purgeAt],
    );

    expect(await purgeExpiredVerifications(pool, purgeRun)).toBe(1);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
  });

  it("does not remove a retained request while its verification outbox still exists", async () => {
    const purgeAt = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const purgeRun = new Date(purgeAt.getTime() + 1);
    await createDataRequest(
      pool,
      { email: "retained@example.com", requestType: "delete" },
      { now: NOW },
    );
    await pool.query("UPDATE data_requests SET purge_at = $1", [purgeAt]);

    expect(await purgeExpiredVerifications(pool, purgeRun)).toBe(0);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
  });
});
