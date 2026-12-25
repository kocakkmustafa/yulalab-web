import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema } from "./helpers/attribution-db";
import { DATA_REQUEST_MAIL_LIMIT } from "@/server/mail-admission";
import { drainOutbox, MAX_ATTEMPTS, DATA_REQUEST_STALE_HOURS } from "@/server/mail";
import type { MailMessage, MailTransport } from "@/server/mail";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";

installFakeTemplateIds();

// WEB-075 slice 4: digest warning lines, the alert-only summary and the
// drain/digest failure paths that the main mail.test.ts does not reach.
const SCHEMA = "t_mail_digest_warnings";
let pool: Pool;

function okTransport(): MailTransport & { sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return { sent, configured: true, async send(m) { sent.push(m); } };
}

function setEnv(): void {
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
  process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-data-request-secret-at-least-32-bytes";
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
}

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  for (const file of [
    "../db/migrations/0002_leads_consents_outbox.sql",
    "../db/migrations/0003_data_request_verification.sql",
  ]) {
    await pool.query(readFileSync(path.resolve(import.meta.dirname, file), "utf8"));
  }
  await applyMailDrainMigrations(pool);
});
afterAll(async () => { await dropSchema(pool, SCHEMA); });
afterEach(() => { vi.restoreAllMocks(); });

describe("digest warning lines (database)", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
    setEnv();
  });

  /** The alert row raiseAlert writes: a reason to send the summary, with no lead behind it. */
  const queueAlert = () => pool.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
     VALUES ('lead_internal_route', gen_random_uuid(), '{"deferred":true,"alert":true}'::jsonb)`,
  );
  const queueRequestMail = (extra: string) => pool.query(
    `WITH req AS (
       INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at)
       VALUES ('dsr@example.com', 'access', repeat('a', 64), now() + interval '1 hour') RETURNING id)
     INSERT INTO event_outbox (event_type, aggregate_id, payload_json, ${extra}`,
  );

  it("an alert row alone sends a summary that says no lead is deferred, and stamps the alert", async () => {
    await queueAlert();
    const transport = okTransport();
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0].data).toMatchObject({ digest: true, count: "0" });
    expect(String(transport.sent[0].data.intent)).toContain("uyarı özeti (ertelenmiş başvuru yok)");
    expect(transport.sent[0].data).not.toHaveProperty("warning");
    expect(result).toMatchObject({ digests: 1, delivered: 1, aborted: false });
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE delivered_at IS NULL")).rowCount).toBe(0);
  });

  it("names a data request that waited longer than the stale window", async () => {
    await queueAlert();
    await queueRequestMail(`created_at)
       SELECT 'data_request_verification', id, '{"locale":"tr","tokenKeyId":"unknown-key"}'::jsonb,
              now() - interval '${DATA_REQUEST_STALE_HOURS + 1} hours' FROM req`);
    const transport = okTransport();
    await drainOutbox(pool, transport);
    expect(String(transport.sent[0].data.warning)).toContain(
      `${DATA_REQUEST_STALE_HOURS} saatten uzun bekleyen veri talebi: 1`,
    );
  });

  it("names a data request whose attempts ran out, and logs the fixed floor line", async () => {
    await queueAlert();
    await queueRequestMail(`attempts)
       SELECT 'data_request_verification', id, '{"locale":"tr","tokenKeyId":"unknown-key"}'::jsonb, ${MAX_ATTEMPTS} FROM req`);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const transport = okTransport();
    const result = await drainOutbox(pool, transport);
    expect(String(transport.sent[0].data.warning)).toContain("deneme hakkı bitti) veri talebi: 1");
    expect(result.dead).toBe(1);
    expect(error).toHaveBeenCalledWith("data requests could not be mailed within the retry limit");
  });

  it("counts people who wait, not how often they sent the form", async () => {
    await queueAlert();
    // No mail place left today: what waits, waits on.
    await pool.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json, delivered_at, attempts)
      SELECT 'data_request_verification', gen_random_uuid(), '{"locale":"tr","tokenKeyId":"k1"}', now(), 1 FROM generate_series(1, $1)`, [DATA_REQUEST_MAIL_LIMIT]);
    const long = `now() - interval '${DATA_REQUEST_STALE_HOURS + 1} hours'`;
    await queueRequestMail(`created_at)
       SELECT 'data_request_verification', id, '{"locale":"tr","tokenKeyId":"k1","requestDeferred":true}'::jsonb, ${long} FROM req`);
    await pool.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, attempts)
      SELECT 'data_request_verification', gen_random_uuid(), '{"repeated":true,"requestDeferred":true}', ${long}, n FROM unnest(ARRAY[0, 0, 0, ${MAX_ATTEMPTS}]) AS n`);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const transport = okTransport();
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(1);
    const warning = String(transport.sent[0].data.warning);
    expect(warning).toContain("ertelenmiş veri talebi: 1");
    expect(warning).toContain(`${DATA_REQUEST_STALE_HOURS} saatten uzun bekleyen veri talebi: 1`);
    expect(warning).not.toContain("deneme hakkı bitti");
    expect(result).toMatchObject({ deferredRequests: 1, dead: 1 }); // The row itself is not hidden from the operator.
    expect(error).not.toHaveBeenCalledWith("data requests could not be mailed within the retry limit");
  });

  it("names a request that expired in the queue before any mail was sent", async () => {
    await queueAlert();
    await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_state)
       VALUES ('gone@example.com', 'access', 'expired')`,
    );
    const transport = okTransport();
    await drainOutbox(pool, transport);
    expect(String(transport.sent[0].data.warning)).toContain("süresi dolan veri talebi: 1");
  });

  it("sends nothing and changes nothing while another worker holds the digest lock", async () => {
    await queueAlert();
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT pg_advisory_xact_lock(hashtextextended('yulalab:lead-digest', 0))");
      const transport = okTransport();
      const result = await drainOutbox(pool, transport);
      expect(transport.sent).toHaveLength(0);
      expect(result).toMatchObject({ digests: 0, delivered: 0, aborted: false, deferred: 0 });
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE delivered_at IS NULL")).rowCount).toBe(1);
  });

  it("does not send a summary for an alert row that already spent every attempt", async () => {
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, attempts)
       VALUES ('lead_internal_route', gen_random_uuid(), '{"deferred":true,"alert":true}'::jsonb, ${MAX_ATTEMPTS})`,
    );
    const transport = okTransport();
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result).toMatchObject({ digests: 0, dead: 1 });
  });
});

describe("drain failure paths (scripted connection, no database)", () => {
  beforeEach(setEnv);

  /** A pool whose single client answers by SQL text; `script` may throw. */
  function scripted(script: (sql: string, n: number) => unknown) {
    const calls: string[] = [];
    const release = vi.fn();
    const client = {
      release,
      query: vi.fn(async (sql: string) => {
        calls.push(sql.trim().split(/\s+/)[0]);
        return script(sql, calls.length);
      }),
    } as unknown as PoolClient;
    const scriptedPool = { connect: vi.fn(async () => client) } as unknown as Pool;
    return { scriptedPool, calls, release };
  }
  const counts = (over: Record<string, number> = {}) => ({
    rows: [{ deliverable: 1, unaddressable: 0, dead: 0, deferred: 0, alerts: 0, deferred_requests: 0, dead_requests: 0, ...over }],
    rowCount: 1,
  });

  it("an empty opening count aborts the run and reports the backlog as unknown", async () => {
    const { scriptedPool } = scripted(() => ({ rows: [], rowCount: 0 }));
    const result = await drainOutbox(scriptedPool, okTransport());
    expect(result).toMatchObject({ aborted: true, delivered: 0, remaining: null, dead: null });
  });

  it("a non-Error thrown mid-claim is logged as 'unknown', rolled back and aborts without a send", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { scriptedPool, calls, release } = scripted((sql) => {
      if (sql.includes("FILTER")) return counts();
      if (sql.includes("FOR UPDATE SKIP LOCKED")) throw "boom"; // eslint-disable-line no-throw-literal
      return { rows: [], rowCount: 0 };
    });
    const transport = okTransport();
    const result = await drainOutbox(scriptedPool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(calls).toContain("ROLLBACK");
    expect(error).toHaveBeenCalledWith("outbox drain aborted", "unknown");
    expect(result.aborted).toBe(true);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it("a failed ROLLBACK poisons the connection: it is released with the destroy flag", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { scriptedPool, release } = scripted((sql) => {
      if (sql.includes("FILTER")) return counts();
      if (sql === "ROLLBACK") throw new Error("lost connection");
      if (sql.includes("FOR UPDATE SKIP LOCKED")) throw new Error("claim failed");
      return { rows: [], rowCount: 0 };
    });
    const result = await drainOutbox(scriptedPool, okTransport());
    expect(result.aborted).toBe(true);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("a digest that fails on a non-Error is logged as 'unknown', rolled back, and marks the run aborted", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { scriptedPool, calls } = scripted((sql) => {
      if (sql.includes("FILTER")) return counts({ deliverable: 0, deferred: 1 });
      if (sql.includes("FOR UPDATE SKIP LOCKED")) return { rows: [], rowCount: 0 };
      if (sql.includes("pg_try_advisory_xact_lock")) throw "boom"; // eslint-disable-line no-throw-literal
      return { rows: [], rowCount: 0 };
    });
    const transport = okTransport();
    const result = await drainOutbox(scriptedPool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(calls.filter((c) => c === "ROLLBACK")).toHaveLength(1);
    expect(error).toHaveBeenCalledWith("lead summary aborted", "unknown");
    expect(result).toMatchObject({ aborted: true, digests: 0 });
  });

  it("a digest that cannot get a connection aborts instead of throwing", async () => {
    let connects = 0;
    const base = scripted((sql) => (sql.includes("FILTER") ? counts({ deliverable: 0, deferred: 1 }) : { rows: [], rowCount: 0 }));
    const flaky = {
      connect: vi.fn(async () => {
        connects += 1;
        // opening count, empty claim, closing count would be 1, 2, 4: refuse the digest's (3rd) connection
        if (connects === 3) throw new Error("pool exhausted");
        return base.scriptedPool.connect();
      }),
    } as unknown as Pool;
    const result = await drainOutbox(flaky, okTransport());
    expect(result.aborted).toBe(true);
    expect(result.digests).toBe(0);
  });
});
