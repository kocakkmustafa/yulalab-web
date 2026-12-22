import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, Pool } from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { MAX_ATTEMPTS, drainWithLease } from "@/server/mail";
import { type ClientSource, DRAIN_TIME_BUDGET_MS } from "@/server/mail-budget";
import { BEGIN_BOUNDED, DRAIN_LEASE_MS, releaseDrainLease, renewDrainLease, takeDrainLease } from "@/server/mail-lease";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailLease, transactionPooler } from "./helpers/mail-lease-db";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

installFakeTemplateIds();

// YL-061b / YL-061c on the real temporary PostgreSQL, as the real mail role: each "instance" is its own
// `max: 1` pool, as in production, and every case runs again through an imitated transaction pooler.
const SCHEMA = "t_mail_drain_lease";
const [INTAKE, MAIL, PURGE] = ["t_mdl_intake", "t_mdl_mail", "t_mdl_purge"];
let admin: Pool;
const instances: Pool[] = [];
const mailUrl = (schema: string) => Object.assign(new URL(testDatabaseUrl(schema)), { username: MAIL }).toString();
function direct(schema = SCHEMA): Pool {
  instances.push(new Pool({ connectionString: mailUrl(schema), max: 1 }));
  return instances[instances.length - 1];
}
const kinds = [
  { kind: "direct connection", instance: direct as (schema?: string) => ClientSource },
  { kind: "transaction pooler", instance: (schema = SCHEMA) => transactionPooler(() => new Client({ connectionString: mailUrl(schema) })) },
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
  await applyMailLease(admin, MAIL);
});
afterAll(async () => {
  await Promise.all(instances.map((p) => p.end()));
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox CASCADE");
  await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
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
const lease = async () =>
  (await admin.query("SELECT owner, expires_at > clock_timestamp() AS live FROM mail_drain_lease")).rows[0];
/** What time does to a lease nobody renews. */
const expireLease = () =>
  admin.query("UPDATE mail_drain_lease SET acquired_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute'");
const FREE = { owner: null, live: null };
const BUSY_LINE = "mail drain skipped: another drain holds the consumer lease";
const TAKEOVER_LINE = "mail drain took over an expired lease: an earlier drain ended without releasing it";

describe.each(kinds)("one active consumer ($kind)", ({ instance }) => {
  it("two concurrent drains deliver a message once; the busy one logs it, and the next run can drain", async () => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider({ whileSending: () => new Promise((resolve) => setTimeout(resolve, 150)) });
    const pools = [instance(), instance()];
    const runs = await Promise.all(pools.map((pool) => drainWithLease(pool, provider.transport)));
    expect([provider.deliveredTo(id), provider.lookups]).toEqual([1, [id]]); // the busy run asked and sent nothing
    expect(runs.find((r) => !r.busy)).toMatchObject({ delivered: 1, remaining: 0, aborted: false, leaseTakenOver: false });
    expect(runs.find((r) => r.busy)).toMatchObject({ delivered: 0, failed: 0, remaining: null, aborted: false });
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(BUSY_LINE);
    expect(await lease()).toEqual(FREE);
    await queueLeadNote();
    expect(await drainWithLease(pools[0], provider.transport)).toMatchObject({ busy: false, delivered: 1 });
  });

  it("a crashed run blocks only until its lease expires; the takeover is logged and in the answer", async () => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider();
    expect(await takeDrainLease(instance())).toMatchObject({ takenOver: false }); // and never released
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ busy: true, delivered: 0 });
    await expireLease();
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ busy: false, leaseTakenOver: true, delivered: 1 });
    expect(console.error).toHaveBeenCalledWith(TAKEOVER_LINE);
    expect([provider.deliveredTo(id), await lease()]).toEqual([1, FREE]);
  });

  it("the old holder is fenced: after a takeover it sends nothing more and cannot release the new lease", async () => {
    await queueLeadNote();
    await queueLeadNote();
    const provider = syntheticMailProvider({ withLookup: false });
    const pool = instance();
    let taken: Awaited<ReturnType<typeof takeDrainLease>> | undefined;
    // The run freezes between its first and second mail, long enough for another drain to take over.
    const freezing: ClientSource = {
      connect: async () => {
        if (provider.attempts.length === 1 && !taken) {
          await expireLease();
          taken = await takeDrainLease(instance());
        }
        return pool.connect();
      },
    };
    expect(await drainWithLease(freezing, provider.transport)).toMatchObject({ delivered: 1, aborted: true, busy: false });
    expect(provider.attempts).toHaveLength(1);
    expect(taken).toMatchObject({ takenOver: true });
    expect(await lease()).toEqual({ owner: (taken as { owner: string }).owner, live: true });
  });

  it("the summary mail is fenced too: a takeover right before it sends nothing", async () => {
    const id = await queueLeadNote();
    await admin.query(`UPDATE event_outbox SET payload_json = payload_json || '{"deferred": true}' WHERE id = $1`, [id]);
    const provider = syntheticMailProvider({ withLookup: false });
    const pool = instance();
    let connections = 0; // take, count, empty claim, summary
    const freezing: ClientSource = {
      connect: async () => {
        connections += 1;
        if (connections === 4) { await expireLease(); await takeDrainLease(instance()); }
        return pool.connect();
      },
    };
    expect(await drainWithLease(freezing, provider.transport)).toMatchObject({ delivered: 0, digests: 0, aborted: true });
    expect([provider.attempts.length, (await rowState(id)).delivered_at]).toEqual([0, null]);
    expect(await drainWithLease(pool, provider.transport)).toMatchObject({ busy: true });
    await expireLease();
    expect(await drainWithLease(pool, provider.transport)).toMatchObject({ digests: 1, aborted: false }); // it was due
  });

  it.each([
    ["the row", "SELECT 1 FROM mail_drain_lease FOR UPDATE"],
    ["the table", "LOCK TABLE mail_drain_lease IN ACCESS EXCLUSIVE MODE"],
  ])("a foreign session that keeps %s locked is an error, never a healthy busy", async (_what, sql) => {
    await whileHolding(sql, async () => {
      expect(await drainWithLease(instance(), syntheticMailProvider().transport)).toMatchObject({ busy: false, aborted: true });
    });
    expect(await lease()).toEqual(FREE);
  });

  it("only a live owner renews and only the owner releases", async () => {
    const { owner } = (await takeDrainLease(instance())) as { owner: string };
    await expect(releaseDrainLease(instance(), randomUUID())).rejects.toThrow("mail drain lease lost");
    await renewDrainLease(admin, owner);
    await expireLease();
    await expect(renewDrainLease(admin, owner)).rejects.toThrow("mail drain lease lost");
    await releaseDrainLease(instance(), owner); // its own, expired and not taken over: fine
    expect(await lease()).toEqual(FREE);
  });

  it("no lease table: aborted, not busy, nothing sent", async () => {
    const result = await drainWithLease(instance("t_mail_drain_no_such_schema"), syntheticMailProvider().transport);
    expect(result).toMatchObject({ busy: false, aborted: true, remaining: null });
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith("mail drain aborted: the consumer lease could not be taken");
  });

  it("the time limits hold for the transaction and end with it", async () => {
    const db = await instance().connect();
    const limits = async () => (await db.query(`SELECT current_setting('statement_timeout') AS s, current_setting('lock_timeout') AS l,
      current_setting('idle_in_transaction_session_timeout') AS i`)).rows[0];
    await db.query(BEGIN_BOUNDED);
    expect(await limits()).toEqual({ s: "1s", l: "900ms", i: "15s" });
    await db.query("COMMIT");
    expect(await limits()).toEqual({ s: "0", l: "0", i: "0" });
    db.release();
  });

  it("a run stuck behind a table lock is aborted and leaves no lease", async () => {
    await whileHolding("LOCK TABLE event_outbox IN ACCESS EXCLUSIVE MODE", async () => {
      expect(await drainWithLease(instance(), syntheticMailProvider().transport)).toMatchObject({ busy: false, aborted: true });
      expect(await lease()).toEqual(FREE);
    });
  });
});

describe("migration 0014", () => {
  it("gives the mail role SELECT and three columns, the other roles nothing, and caps a lease at five minutes", async () => {
    const { rows } = await admin.query(`SELECT r, p FROM unnest($1::text[]) r, unnest('{SELECT,INSERT,UPDATE,DELETE,TRUNCATE}'::text[]) p
      WHERE has_table_privilege(r, 'mail_drain_lease', p)`, [[INTAKE, MAIL, PURGE]]);
    expect(rows).toEqual([{ r: MAIL, p: "SELECT" }]);
    const mail = direct();
    await expect(mail.query("UPDATE mail_drain_lease SET name = name")).rejects.toThrow(/permission denied/);
    await expect(mail.query(`UPDATE mail_drain_lease SET owner = gen_random_uuid(), acquired_at = now(),
      expires_at = now() + interval '6 minutes'`)).rejects.toThrow(/mail_drain_lease_is_short/);
    expect(DRAIN_LEASE_MS).toBeGreaterThan(2 * DRAIN_TIME_BUDGET_MS);
  });

  it("runs again without freeing a lease that is held", async () => {
    const { owner } = (await takeDrainLease(direct())) as { owner: string };
    await applyMailLease(admin, MAIL);
    expect(await lease()).toEqual({ owner, live: true });
  });

  it("puts a missing row back when it runs again", async () => {
    await admin.query("DELETE FROM mail_drain_lease");
    await applyMailLease(admin, MAIL);
    expect(await lease()).toEqual(FREE);
  });
});

describe.each(kinds)("a retry after an uncertain provider result ($kind)", ({ instance }) => {
  it.each([
    { withLookup: true, delivered: 1, second: { reconciled: 1, delivered: 0 } },
    // SendGrid today: the known gap, written down as it is, until YL-061c2.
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
  expect(await drainWithLease(direct(), provider.transport)).toMatchObject({ dead: 1, delivered: 0 });
  expect(provider.attempts).toHaveLength(0);
  expect(console.error).toHaveBeenCalledWith("queued mail exhausted its retry limit: operator recovery needed");
});
