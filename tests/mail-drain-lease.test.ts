import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, Pool } from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { MAX_ATTEMPTS, MailProviderRejectionError, drainWithLease, sendgridTransport, unconfiguredTransport } from "@/server/mail";
import { type ClientSource, DRAIN_TIME_BUDGET_MS } from "@/server/mail-budget";
import { BEGIN_BOUNDED, DRAIN_LEASE_MS, releaseDrainLease, renewDrainLease, takeDrainLease } from "@/server/mail-lease";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV, resolveMailIdentity } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations, transactionPooler } from "./helpers/mail-lease-db";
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
  await applyMailDrainMigrations(admin, MAIL);
  // A COMMIT that waits for a busy disk is played below, where it is meant; the disk of the test machine has no say in it.
  await admin.query(`ALTER ROLE ${MAIL} SET synchronous_commit = off`);
});
afterAll(async () => {
  await Promise.all(instances.map((p) => p.end()));
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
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
const HELD_LINE = "queued mail is held: a send was started and its outcome is unknown, operator check needed";
const TAKEOVER_LINE = "mail drain took over an expired lease: an earlier drain ended without releasing it";

describe.each(kinds)("one active consumer ($kind)", ({ instance }) => {
  it("two concurrent drains deliver a message once; the busy one logs it, and the next run can drain", async () => {
    const id = await queueLeadNote();
    // The provider keeps its answer back until `answer` is called; `sending` resolves when a mail has reached it.
    let answer!: () => void;
    let reached!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const sending = new Promise<void>((resolve) => { reached = resolve; });
    const provider = syntheticMailProvider({ whileSending: () => { reached(); return answered; } });
    const pools = [instance(), instance()];
    // The first run is inside the provider call for as long as the second one asks.
    const first = drainWithLease(pools[0], provider.transport);
    await Promise.race([sending, first]);
    const second = await drainWithLease(pools[1], provider.transport).finally(answer);
    expect(await first).toMatchObject({ busy: false, delivered: 1, remaining: 0, aborted: false, leaseTakenOver: false });
    expect(second).toMatchObject({ busy: true, delivered: 0, failed: 0, remaining: null, aborted: false });
    expect([provider.deliveredTo(id), provider.lookups]).toEqual([1, [id]]); // the busy run asked and sent nothing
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

  // The COMMIT waits for the disk of the database: it is done, but the answer comes after the second one step may take.
  const slowDisk = (match: RegExp, times: number, stored: "at once" | "late"): ClientSource => {
    let left = times;
    const wait = () => new Promise((resolve) => setTimeout(resolve, 1_300));
    return { connect: async () => {
      const db = await instance().connect();
      let writing: Promise<unknown> = Promise.resolve();
      let last = "";
      return {
        // PostgreSQL finishes a COMMIT it has begun, also when nobody waits for it any more.
        release: (e?: boolean) => { void writing.catch(() => {}).then(() => db.release(e)); },
        query: async (sql: string, values?: unknown[]) => {
          const slow = left > 0 && match.test(`${last} ${sql}`);
          last = sql;
          if (!slow) return db.query(sql, values);
          left -= 1;
          const answer = stored === "at once" ? db.query(sql, values).then(async (a) => { await wait(); return a; }) : wait().then(() => db.query(sql, values));
          writing = answer;
          return answer;
        },
      } as unknown as typeof db;
    } };
  };
  const TAKING = /SET owner = \$1[^]* COMMIT$/, RELEASING = /SET owner = NULL/;

  it.each([["taking", "at once", TAKING], ["taking", "late", TAKING], ["giving back", "at once", RELEASING], ["giving back", "late", RELEASING]] as const)(
    "%s the lease, stored %s, answered too late: the run goes on, sends once and leaves no lease", async (_what, stored, match) => {
      const id = await queueLeadNote();
      const provider = syntheticMailProvider();
      expect(await drainWithLease(slowDisk(match, 1, stored), provider.transport)).toMatchObject({ busy: false, aborted: false, delivered: 1, leaseTakenOver: false });
      expect([provider.deliveredTo(id), await lease()]).toEqual([1, FREE]);
      expect(console.error).not.toHaveBeenCalled();
    });

  it("two runs with slow answers at the same moment: one holds the lease, the other is busy, one mail", async () => {
    const id = await queueLeadNote();
    // The one that got the lease is inside its send until the other one has given its answer.
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const provider = syntheticMailProvider({ whileSending: () => answered });
    const both = (["at once", "late"] as const).map((stored) => drainWithLease(slowDisk(TAKING, 1, stored), provider.transport));
    await Promise.race(both).finally(answer);
    const runs = await Promise.all(both);
    expect(runs.map((run) => [run.busy, run.delivered]).sort()).toEqual([[false, 1], [true, 0]]);
    expect([provider.attempts.length, provider.deliveredTo(id)]).toEqual([1, 1]);
  }, 20_000);

  it("the lock of its own last try is not another run, and a takeover stays one", async () => {
    await admin.query("UPDATE mail_drain_lease SET owner = gen_random_uuid(), acquired_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute'");
    // The COMMIT of the first try ends while the run asks who holds the row.
    let first: (() => void) | undefined;
    const pool: ClientSource = { connect: async () => {
      const db = await instance().connect();
      let last = "";
      return { release: (e?: boolean) => { if (!first || last !== "COMMIT?") db.release(e); }, query: async (sql: string, values?: unknown[]) => {
        if (sql === "COMMIT" && last.includes("SET owner = $1") && !first) {
          last = "COMMIT?";
          first = () => { void db.query("COMMIT").then(() => db.release()); };
          return new Promise(() => {});
        }
        if (sql.startsWith("SELECT coalesce(expires_at") && first) { first(); await vi.waitFor(async () => expect((await lease()).live).toBe(true), 5_000); }
        last = sql;
        return db.query(sql, values);
      } } as unknown as typeof db;
    } };
    const id = await queueLeadNote();
    const provider = syntheticMailProvider();
    expect(await drainWithLease(pool, provider.transport)).toMatchObject({ busy: false, aborted: false, delivered: 1, leaseTakenOver: true });
    expect([provider.deliveredTo(id), await lease()]).toEqual([1, FREE]);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(TAKEOVER_LINE);
  });

  it("a database that never answers in time is still an error", async () => {
    expect(await drainWithLease(slowDisk(/SELECT owner IS NOT NULL/, 99, "late"), syntheticMailProvider().transport)).toMatchObject({ busy: false, aborted: true });
    expect(await lease()).toEqual(FREE);
  }, 20_000);

  it("a lease that went to another run while the answer was missing is not given back", async () => {
    const { owner } = (await takeDrainLease(instance())) as { owner: string };
    const slow = slowDisk(RELEASING, 1, "at once");
    let other: string | undefined;
    const overtaken: ClientSource = { connect: async () => {
      if ((await lease()).owner === null) other = ((await takeDrainLease(instance())) as { owner: string }).owner;
      return slow.connect();
    } };
    await expect(releaseDrainLease(overtaken, owner)).rejects.toThrow("mail drain lease lost");
    expect(other).toBeDefined();
    expect(await lease()).toEqual({ owner: other, live: true });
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
    await applyMailDrainMigrations(admin, MAIL);
    expect(await lease()).toEqual({ owner, live: true });
  });

  it("puts a missing row back when it runs again", async () => {
    await admin.query("DELETE FROM mail_drain_lease");
    await applyMailDrainMigrations(admin, MAIL);
    expect(await lease()).toEqual(FREE);
  });
});

describe.each(kinds)("a retry after an uncertain provider result ($kind)", ({ instance }) => {
  it.each([
    { withLookup: true, delivered: 1, second: { reconciled: 1, delivered: 0 } },
    // SendGrid today: nobody can be asked, so the row is held (YL-061c2).
    { withLookup: false, delivered: 1, second: { reconciled: 0, delivered: 0, held: 1 } },
  ])("provider lookup $withLookup: the message is delivered once", async ({ withLookup, delivered, second }) => {
    const id = await queueLeadNote();
    const provider = syntheticMailProvider({ withLookup });
    provider.state.loseNextResponse = true;
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 1, aborted: true, delivered: 0 });
    expect(await rowState(id)).toMatchObject({ attempts: 1, delivered_at: null });
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ ...second, remaining: 0, aborted: false });
    expect(provider.deliveredTo(id)).toBe(delivered);
    expect(provider.lookups).toEqual(withLookup ? [id, id] : []);
    expect((await rowState(id)).delivered_at === null).toBe(!withLookup);
    if (!withLookup) expect(console.error).toHaveBeenCalledWith(HELD_LINE);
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

/** The operator's own statements, read from the runbook, for the given ids. */
function runbookSql(start: string, ids: string[]): string {
  const doc = readFileSync(path.resolve(import.meta.dirname, "../docs/operations/mail-recovery.md"), "utf8");
  const block = [...doc.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1].trim()).find((sql) => sql.startsWith(start));
  if (!block) throw new Error(`no runbook block: ${start}`);
  return block.replaceAll("yulalab_private.", `${SCHEMA}.`).replaceAll("<checked ids>", ids.join(","));
}
const RELEASE = "UPDATE yulalab_private.event_outbox SET send_started_at = NULL";
const ageMarkers = () => admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '3 minutes'");
const held = async () => (await admin.query("SELECT id FROM event_outbox WHERE delivered_at IS NULL AND send_started_at IS NOT NULL")).rows.map((r) => r.id);

describe.each(kinds)("the send marker ($kind)", ({ instance }) => {
  /** A connection that dies when the drain wants to run `match`: the run crashed there. */
  const crashingAt = (match: RegExp): ClientSource => {
    const pool = instance();
    return { connect: async () => {
      const db = await pool.connect();
      return { release: (e?: boolean) => db.release(e), query: (sql: string, values?: unknown[]) =>
        match.test(sql) ? Promise.reject(new Error("connection lost")) : db.query(sql, values) } as unknown as typeof db;
    } };
  };

  it("is committed before the provider is called, and a crash after acceptance sends nothing again", async () => {
    const id = await queueLeadNote();
    let duringSend: string[] = [];
    const provider = syntheticMailProvider({ withLookup: false, whileSending: async () => { duringSend = await held(); } });
    expect(await drainWithLease(crashingAt(/SET delivered_at/), provider.transport)).toMatchObject({ delivered: 0, uncertain: 1, held: 1, aborted: true });
    expect(duringSend).toEqual([id]);
    for (let run = 0; run < 2; run += 1) {
      expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ delivered: 0, held: 1, remaining: 0, dead: 0, aborted: false });
    }
    expect(provider.deliveredTo(id)).toBe(1);
    expect(console.error).toHaveBeenCalledWith(HELD_LINE);
  });

  it.each([["one mail", ""], ["the summary", `payload_json || '{"deferred": true}'`]])(
    "a live run that fails between the marker and the send frees the row again (%s)", async (_what, payload) => {
      await queueLeadNote();
      if (payload) await admin.query(`UPDATE event_outbox SET payload_json = ${payload}`);
      const provider = syntheticMailProvider({ withLookup: false });
      const failing = crashingAt(/^SELECT id FROM event_outbox WHERE id = ANY/);
      expect(await drainWithLease(failing, provider.transport)).toMatchObject({ held: 0, aborted: true });
      expect(provider.attempts).toHaveLength(0);
      expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ delivered: 1 });
    });

  it.each([[400, 1], [503, 0]])("a clear refusal (%i) clears it: the next run sends", async (status, attempts) => {
    const id = await queueLeadNote();
    const refusing = { configured: true, send: async () => { throw new MailProviderRejectionError(status); } };
    expect(await drainWithLease(instance(), refusing)).toMatchObject({ failed: 1, uncertain: 0, held: 0 });
    expect([await rowState(id), await held()]).toEqual([{ attempts, delivered_at: null }, []]);
    expect(await drainWithLease(instance(), syntheticMailProvider({ withLookup: false }).transport)).toMatchObject({ delivered: 1 });
  });

  it.each([502, 504, 408])("a gateway answer (%i) is no refusal: the row is held", async (status) => {
    await queueLeadNote();
    let sends = 0;
    const gateway = { configured: true, send: async () => { sends += 1; throw new MailProviderRejectionError(status); } };
    expect(await drainWithLease(instance(), gateway)).toMatchObject({ uncertain: 1, transient: 0, held: 1 });
    expect([await drainWithLease(instance(), gateway), sends]).toMatchObject([{ held: 1, failed: 0 }, 1]);
  });

  it("a request that never left is not held: bad key, no connection", async () => {
    await queueLeadNote();
    const identity = resolveMailIdentity().transport;
    if (!identity.ready) throw new Error("fixture identity");
    const offline = vi.fn(async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); });
    for (const key of ["fake\nkey", "fake-key"]) {
      expect(await drainWithLease(instance(), sendgridTransport(key, identity.value, offline)))
        .toMatchObject({ failed: 1, transient: 1, uncertain: 0, held: 0, remaining: 1 });
    }
    expect(offline).toHaveBeenCalledTimes(1);
  });

  it("a summary mail with a lost answer holds all its rows, and no second summary follows", async () => {
    const ids = [await queueLeadNote(), await queueLeadNote()];
    await admin.query(`UPDATE event_outbox SET payload_json = payload_json || '{"deferred": true}'`);
    const provider = syntheticMailProvider({ withLookup: false });
    provider.state.loseNextResponse = true;
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ uncertain: 1, held: 2, deferred: 0 });
    const later = await queueLeadNote();
    await admin.query(`UPDATE event_outbox SET payload_json = payload_json || '{"deferred": true}' WHERE id = $1`, [later]);
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ digests: 0, held: 2, deferred: 1 });
    expect([provider.attempts.length, (await held()).sort()]).toEqual([1, ids.sort()]);
    // A day later the next summary is due: it reports the new lead only.
    await admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '25 hours'");
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ digests: 1, held: 2, deferred: 0 });
    expect(provider.attempts[1].data).toMatchObject({ count: "1" });
  });

  it("no provider secret: nothing is sent or changed, and the held row stays counted", async () => {
    const id = await queueLeadNote();
    await queueLeadNote();
    await admin.query("UPDATE event_outbox SET send_started_at = now() WHERE id = $1", [id]);
    expect(await drainWithLease(instance(), unconfiguredTransport())).toMatchObject({ skipped: 1, held: 1, delivered: 0 });
    expect(await held()).toEqual([id]);
  });

  it("the operator, as the mail role, releases one held row and marks the other sent", async () => {
    const [lost, arrived] = [await queueLeadNote(), await queueLeadNote()];
    await admin.query("UPDATE event_outbox SET send_started_at = now()");
    const mail = direct();
    await mail.query(runbookSql(RELEASE, [lost]));
    expect(await held()).toHaveLength(2); // a send that may still be running is left alone
    await ageMarkers();
    await mail.query(runbookSql(RELEASE, [lost]));
    await mail.query(runbookSql("UPDATE yulalab_private.event_outbox SET delivered_at", [arrived]));
    const provider = syntheticMailProvider({ withLookup: false });
    expect(await drainWithLease(instance(), provider.transport)).toMatchObject({ delivered: 1, held: 0, aborted: false });
    expect([provider.deliveredTo(lost), provider.deliveredTo(arrived)]).toEqual([1, 0]);
  });
});

it("migration 0015: waiting rows stay claimable, only the mail role may set the marker", async () => {
  await queueLeadNote();
  await applyMailDrainMigrations(admin, MAIL);
  expect(await held()).toEqual([]);
  const { rows } = await admin.query(`SELECT r FROM unnest($1::text[]) r
    WHERE has_column_privilege(r, 'event_outbox', 'send_started_at', 'UPDATE')`, [[INTAKE, MAIL, PURGE]]);
  expect(rows).toEqual([{ r: MAIL }]);
});

it("a row past the retry limit is counted dead and logged, and nothing tries it", async () => {
  await queueLeadNote(MAX_ATTEMPTS);
  const provider = syntheticMailProvider();
  expect(await drainWithLease(direct(), provider.transport)).toMatchObject({ dead: 1, delivered: 0 });
  expect(provider.attempts).toHaveLength(0);
  expect(console.error).toHaveBeenCalledWith("queued mail exhausted its retry limit: operator recovery needed");
});
