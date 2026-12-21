import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { MAX_ATTEMPTS, drainWithLease } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

installFakeTemplateIds();

// YL-061b on the real temporary PostgreSQL: each "instance" is its own `max: 1` pool, as in production.
const SCHEMA = "t_mail_drain_lease";
let admin: Pool;
const instances: Pool[] = [];
function instance(schema = SCHEMA): Pool {
  const pool = new Pool({ connectionString: testDatabaseUrl(schema), max: 1 });
  instances.push(pool);
  return pool;
}

beforeAll(async () => {
  admin = await createIsolatedSchema(SCHEMA);
  await admin.query(readFileSync(path.resolve(import.meta.dirname, "../db/migrations/0002_leads_consents_outbox.sql"), "utf8"));
});
afterAll(async () => {
  await Promise.all(instances.map((p) => p.end()));
  await dropSchema(admin, SCHEMA);
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox CASCADE");
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) {
    process.env[MAIL_IDENTITY_ENV[key]] = APPROVED_MAIL_IDENTITY[key];
  }
  process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

async function queueLeadNote(attempts = 0): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `WITH lead AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
       VALUES ('Ada', 'a@example.com', 'studio', 'hello', 'tr', md5(random()::text) || md5(random()::text)) RETURNING id)
     INSERT INTO event_outbox (event_type, aggregate_id, payload_json, attempts)
     SELECT 'lead_internal_route', id, '{"receiptId":"YL-1","route":"studio","intent":"studio"}'::jsonb, $1 FROM lead
     RETURNING id`, [attempts]);
  return rows[0].id;
}
const rowState = async (id: string) =>
  (await admin.query("SELECT attempts, delivered_at FROM event_outbox WHERE id = $1", [id])).rows[0];
const LEASE = "hashtextextended('yulalab:mail-drain:' || current_schema(), 0)";
/** Runs `work` while another session sits in a transaction that ran `sql`. */
async function whileHolding<T>(sql: string, work: () => Promise<T>): Promise<T> {
  const other = await admin.connect();
  try {
    await other.query("BEGIN");
    await other.query(sql);
    return await work();
  } finally {
    await other.query("ROLLBACK");
    other.release();
  }
}
/** Whether some session holds this schema's drain lease (the probe's own lock ends with its statement). */
const leaseHeld = async () =>
  !(await admin.query<{ got: boolean }>(`SELECT pg_try_advisory_xact_lock(${LEASE}) AS got`)).rows[0].got;

describe("one active consumer", () => {
  it("two concurrent drains deliver a message once; the busy one logs it, and the next run can drain", async () => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider({ whileSending: () => new Promise((resolve) => setTimeout(resolve, 150)) });
    const pools = [instance(), instance()];
    const runs = await Promise.all(pools.map((pool) => drainWithLease(pool, provider.transport)));
    expect([provider.deliveredTo(id), provider.lookups]).toEqual([1, [id]]); // the busy run asked and sent nothing
    expect(runs.find((r) => !r.busy)).toMatchObject({ delivered: 1, remaining: 0, aborted: false });
    expect(runs.find((r) => r.busy)).toMatchObject({ delivered: 0, failed: 0, remaining: null, aborted: false });
    expect(console.warn).toHaveBeenCalledExactlyOnceWith("mail drain skipped: another drain holds the consumer lease");
    expect(await leaseHeld()).toBe(false);
    await queueLeadNote();
    expect(await drainWithLease(pools[0], provider.transport)).toMatchObject({ busy: false, delivered: 1 });
  });

  it("a NULL lock answer (the schema does not resolve) is aborted, not busy", async () => {
    const pool = instance("t_mail_drain_no_such_schema");
    const result = await drainWithLease(pool, syntheticMailProvider().transport);
    expect(result).toMatchObject({ busy: false, aborted: true, remaining: null });
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith("mail drain aborted: the consumer lease could not be taken");
    expect(pool.totalCount).toBe(0);
  });

  it("an unlock that answers false destroys the connection and marks the run aborted", async () => {
    const id = await queueLeadNote();
    const pool = instance();
    let session!: PoolClient;
    pool.on("acquire", (client) => { session = client; });
    const provider = syntheticMailProvider({ whileSending: () => session.query("SELECT pg_advisory_unlock_all()") });
    expect(await drainWithLease(pool, provider.transport)).toMatchObject({ delivered: 1, busy: false, aborted: true });
    expect((await rowState(id)).delivered_at).not.toBeNull();
    expect(pool.totalCount).toBe(0);
  });

  it("the server ends a statement stuck behind a table lock, so the lease is not left behind", async () => {
    const pool = instance();
    await whileHolding("LOCK TABLE event_outbox IN ACCESS EXCLUSIVE MODE", async () => {
      expect(await drainWithLease(pool, syntheticMailProvider().transport)).toMatchObject({ busy: false, aborted: true });
      await vi.waitFor(async () => expect(await leaseHeld()).toBe(false), { timeout: 1_000 });
    });
    await drainWithLease(pool, syntheticMailProvider().transport);
    const { rows } = await pool.query("SELECT current_setting('statement_timeout') AS s, current_setting('lock_timeout') AS l");
    expect(rows).toEqual([{ s: "1s", l: "900ms" }]);
  });
});

describe("a retry after an uncertain provider result", () => {
  it.each([
    { withLookup: true, delivered: 1, second: { reconciled: 1, delivered: 0 } },
    // SendGrid today: the known gap, written down as it is, until YL-061c.
    { withLookup: false, delivered: 2, second: { reconciled: 0, delivered: 1 } },
  ])("provider lookup $withLookup: the message is delivered $delivered time(s)", async ({ withLookup, delivered, second }) => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider({ withLookup });
    provider.state.loseNextResponse = true;
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 1, aborted: true, delivered: 0 });
    expect(await rowState(id)).toMatchObject({ attempts: 1, delivered_at: null });
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ ...second, remaining: 0, aborted: false });
    expect(provider.deliveredTo(id)).toBe(delivered);
    expect(provider.lookups).toEqual(withLookup ? [id, id] : []);
    expect((await rowState(id)).delivered_at).not.toBeNull();
  });

  it("a provider that cannot answer the lookup: nothing is sent, no attempt is spent, the run is red", async () => {
    const id = await queueLeadNote(1);
    const provider = syntheticMailProvider();
    provider.state.lookupFails = true;
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 1, aborted: true, delivered: 0 });
    expect(provider.attempts).toHaveLength(0);
    expect(await rowState(id)).toMatchObject({ attempts: 1, delivered_at: null });
  });
});

it("a row past the retry limit is counted dead and logged, and nothing tries it", async () => {
  await queueLeadNote(MAX_ATTEMPTS);
  const provider = syntheticMailProvider();
  expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ dead: 1, delivered: 0 });
  expect(provider.attempts).toHaveLength(0);
  expect(console.error).toHaveBeenCalledWith("queued mail exhausted its retry limit: operator recovery needed");
});
