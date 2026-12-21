import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { MAX_ATTEMPTS, drainWithLease } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

installFakeTemplateIds();

/*
 * YL-061b: one active consumer and no second delivery, on the real temporary
 * PostgreSQL the CI provides. Each "instance" is its own pool with `max: 1`,
 * as in production (src/server/db.ts), so two triggers in the same minute are
 * two independent connections racing for the same queue.
 */
const SCHEMA = "t_mail_drain_lease";
let admin: Pool;
const instances: Pool[] = [];
function instance(): Pool {
  const pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 1 });
  instances.push(pool);
  return pool;
}

beforeAll(async () => {
  admin = await createIsolatedSchema(SCHEMA);
  for (const file of ["0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]) {
    await admin.query(readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8"));
  }
  await admin.query(`ALTER TABLE data_requests
    ADD COLUMN verification_token_key_id text, ADD COLUMN verification_queue_expires_at timestamptz`);
});
afterAll(async () => {
  await Promise.all(instances.map((p) => p.end()));
  await dropSchema(admin, SCHEMA);
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
  process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

async function queueLeadNote(attempts = 0): Promise<string> {
  const lead = await admin.query<{ id: string }>(
    `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
     VALUES ('Ada', 'a@example.com', 'studio', 'hello', 'tr', md5(random()::text) || md5(random()::text))
     RETURNING id`,
  );
  const row = await admin.query<{ id: string }>(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, attempts)
     VALUES ('lead_internal_route', $1, '{"receiptId":"YL-1","route":"studio","intent":"studio"}'::jsonb, $2)
     RETURNING id`,
    [lead.rows[0].id, attempts],
  );
  return row.rows[0].id;
}
const rowState = async (id: string) =>
  (await admin.query("SELECT attempts, delivered_at FROM event_outbox WHERE id = $1", [id])).rows[0];
const LEASE = "hashtextextended('yulalab:mail-drain:' || current_schema(), 0)";
/** 1 while some session holds this schema's drain lease, else 0 (probed by taking and dropping it). */
async function leaseHeld(): Promise<number> {
  const probe = await admin.connect();
  try {
    const { rows } = await probe.query<{ got: boolean }>(`SELECT pg_try_advisory_lock(${LEASE}) AS got`);
    if (rows[0].got) await probe.query(`SELECT pg_advisory_unlock(${LEASE})`);
    return rows[0].got ? 0 : 1;
  } finally {
    probe.release();
  }
}

describe("one active consumer", () => {
  it("two concurrent drains deliver a message once: the second one is busy and touches nothing", async () => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider({ sendDelayMs: 150 });
    const [a, b] = await Promise.all([
      drainWithLease(instance(), provider.transport),
      drainWithLease(instance(), provider.transport),
    ]);
    expect(provider.deliveredTo(id)).toBe(1);
    expect([a.busy, b.busy].sort()).toEqual([false, true]);
    const winner = a.busy ? b : a;
    const loser = a.busy ? a : b;
    expect(winner).toMatchObject({ delivered: 1, remaining: 0, aborted: false });
    expect(loser).toMatchObject({ delivered: 0, failed: 0, remaining: null, aborted: false });
    expect((await rowState(id)).delivered_at).not.toBeNull();
    expect(await leaseHeld()).toBe(0);
  });

  it("a drain that finds the lease held elsewhere sends nothing and claims nothing", async () => {
    const id = await queueLeadNote();
    const other = await admin.connect();
    try {
      await other.query(`SELECT pg_advisory_lock(${LEASE})`);
      const provider = syntheticMailProvider();
      const result = await drainWithLease(instance(), provider.transport);
      expect(result.busy).toBe(true);
      expect(provider.attempts).toHaveLength(0);
      expect(provider.lookups).toHaveLength(0);
      expect(await rowState(id)).toMatchObject({ attempts: 0, delivered_at: null });
    } finally {
      await other.query("SELECT pg_advisory_unlock_all()");
      other.release();
    }
  });

  it("releases the lease after every run, so the next trigger can drain", async () => {
    const pool = instance();
    const provider = syntheticMailProvider();
    await queueLeadNote();
    expect((await drainWithLease(pool, provider.transport)).busy).toBe(false);
    await queueLeadNote();
    const second = await drainWithLease(pool, provider.transport);
    expect(second).toMatchObject({ busy: false, delivered: 1 });
    expect(await leaseHeld()).toBe(0);
  });
});

describe("a retry after an uncertain provider result reconciles first", () => {
  it("accepted-but-unanswered: the next run stamps the row and never mails it again", async () => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider();
    provider.state.loseNextResponse = true;
    const first = await drainWithLease(instance(), provider.transport);
    expect(first).toMatchObject({ uncertain: 1, aborted: true, delivered: 0 });
    expect(await rowState(id)).toMatchObject({ attempts: 1, delivered_at: null });

    const retry = await drainWithLease(instance(), provider.transport);
    expect(retry).toMatchObject({ reconciled: 1, delivered: 0, remaining: 0, aborted: false });
    expect(provider.lookups).toEqual([id, id]);
    expect(provider.attempts).toHaveLength(1);
    expect(provider.deliveredTo(id)).toBe(1);
    expect((await rowState(id)).delivered_at).not.toBeNull();
  });

  it("not accepted: the retry sends with the same job id", async () => {
    const id = await queueLeadNote(1);
    const provider = syntheticMailProvider();
    const result = await drainWithLease(instance(), provider.transport);
    expect(result).toMatchObject({ delivered: 1, reconciled: 0 });
    expect(provider.attempts.map((m) => m.outboxId)).toEqual([id]);
    expect(provider.deliveredTo(id)).toBe(1);
  });

  it("a provider that cannot answer the lookup: nothing is sent, no attempt is spent, the run is red", async () => {
    const id = await queueLeadNote(1);
    const provider = syntheticMailProvider();
    provider.state.lookupFails = true;
    const result = await drainWithLease(instance(), provider.transport);
    expect(result).toMatchObject({ uncertain: 1, aborted: true, delivered: 0 });
    expect(provider.attempts).toHaveLength(0);
    expect(await rowState(id)).toMatchObject({ attempts: 1, delivered_at: null });
    expect(await leaseHeld()).toBe(0);
  });

  it("a duplicate trigger during the uncertain window cannot resend: busy while the first run holds the row", async () => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider({ sendDelayMs: 150 });
    provider.state.loseNextResponse = true;
    const [a, b] = await Promise.all([
      drainWithLease(instance(), provider.transport),
      drainWithLease(instance(), provider.transport),
    ]);
    expect([a.busy, b.busy].sort()).toEqual([false, true]);
    expect(provider.deliveredTo(id)).toBe(1);
    const later = await drainWithLease(instance(), provider.transport);
    expect(later.reconciled).toBe(1);
    expect(provider.deliveredTo(id)).toBe(1);
  });

  it("without a provider lookup (SendGrid today) the retry is at-least-once, as documented", async () => {
    const id = await queueLeadNote(1);
    const provider = syntheticMailProvider({ withLookup: false });
    const result = await drainWithLease(instance(), provider.transport);
    expect(result).toMatchObject({ delivered: 1, reconciled: 0 });
    expect(provider.lookups).toHaveLength(0);
    expect(provider.deliveredTo(id)).toBe(1);
  });
});

describe("exhausted retries are never silent", () => {
  it("a row past the retry limit is counted dead and logged, and nothing tries it", async () => {
    const id = await queueLeadNote(MAX_ATTEMPTS);
    const provider = syntheticMailProvider();
    const result = await drainWithLease(instance(), provider.transport);
    expect(result).toMatchObject({ dead: 1, delivered: 0 });
    expect(provider.attempts).toHaveLength(0);
    expect(console.error).toHaveBeenCalledWith("queued mail exhausted its retry limit: operator recovery needed");
    expect(await rowState(id)).toMatchObject({ attempts: MAX_ATTEMPTS, delivered_at: null });
  });
});
