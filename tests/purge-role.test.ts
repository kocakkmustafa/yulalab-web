import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/purge/route";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, deriveDataRequestToken } from "@/server/data-request-token";
import { hashToken, purgeDataRequestResidue, VERIFIED_OPEN_REQUEST_MAX_DAYS } from "@/server/data-requests";
import { resetPool } from "@/server/db";
import { drainWithLease } from "@/server/mail";
import { claimOnce } from "@/server/once-claim";
import { GATE_PURGE_MARGIN_MINUTES, purgeRequestGate } from "@/server/purge-request-gate";
import { consumeRequestGate, GATE_RULES, resetRequestGateCache } from "@/server/request-gate";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { tolerateServerTermination } from "./helpers/pool-termination";

/**
 * YL-061d: /api/purge as the REAL purge role. Every migration is applied by the repository's own runner, as the
 * table owner, to a database of its own; the purge logs in as the purge role (no superuser, forced row security).
 * Older suites ran the helpers as a superuser and so never saw "permission denied for table event_outbox".
 */
const DB = "t_pr_db";
const SCHEMA = "t_pr";
const [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT, TALLY] = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"].map((r) => `t_pr_${r}`);
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT, TALLY];
const DAY = 24 * 60 * 60 * 1000;
/** They add a target each to the purge function and its views, so a test that goes back to an older text applies them again. */
const COUNT_TABLES = ["0021_mail_quota_hours.sql", "0022_field_speed_counts.sql", "0025_data_request_proofs.sql"];
const migration = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8");
const SECRET = "test-cron-secret-not-real";

let root: Pool;
let admin: Pool;
let purge: Pool;
let mail: Pool;
let closing = false;

const url = (user?: string, schema?: string) => {
  const parsed = new URL(testDatabaseUrl(schema ?? SCHEMA));
  parsed.pathname = `/${DB}`;
  if (!schema && user === OWNER) parsed.searchParams.delete("options");
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
const open = (connectionString: string, max: number) =>
  tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);

beforeAll(async () => {
  root = open(testDatabaseUrl("public"), 1);
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
  for (const role of ROLES) {
    await root.query(`CREATE ROLE ${role} ${role === VIEW_OWNER ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${TALLY} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);
  admin = open(url(), 4);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
    NODE_ENV: "test",
    YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: url(OWNER), YULA_MIGRATE_SCHEMA: SCHEMA,
    YULA_MIGRATE_INTAKE_ROLE: INTAKE, YULA_MIGRATE_MAIL_ROLE: MAIL, YULA_MIGRATE_PURGE_ROLE: PURGE,
    YULA_MIGRATE_COUNT_ROLE: COUNT, YULA_MIGRATE_TALLY_ROLE: TALLY, YULA_MIGRATE_VIEW_OWNER_ROLE: VIEW_OWNER,
  };
  await promisify(execFile)(process.execPath,
    [path.resolve(import.meta.dirname, "../scripts/db/migrate.mjs"), "apply", "--throwaway-db", DB], { env });
  purge = open(url(PURGE), 6);
  mail = open(url(MAIL), 2);
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("MAIL_CRON_SECRET", "");
  vi.stubEnv("YULA_PURGE_ENABLED", "1"); // in this test process only
  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", "");
  vi.stubEnv("YULA_MAIL_DATABASE_URL", "");
  vi.stubEnv("YULA_PURGE_DATABASE_URL", url(PURGE));
}, 180_000);

afterAll(async () => {
  await resetPool("purge");
  vi.unstubAllEnvs();
  closing = true;
  for (const pool of [purge, mail, admin]) await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
});

beforeEach(async () => {
  await admin.query("TRUNCATE attributions, leads, data_requests, event_outbox, request_gate_buckets, request_gate_salts CASCADE");
});

type Seed = { state?: "pending" | "verified" | "expired"; created: Date; completed?: boolean; outbox?: "sent" | "waiting" | "none"; marker?: string };
/** A request as the site leaves it: retention 30 days after creation, its mail sent one second after it. */
async function seed({ state = "verified", created, completed = false, outbox = "sent", marker }: Seed): Promise<string> {
  const id = randomUUID();
  const at = (ms: number) => new Date(created.getTime() + ms);
  const sent = outbox !== "waiting";
  await admin.query(
    `INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash, verification_token_key_id,
       verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at, completed_at)
     VALUES ($1, $2, 'delete', $3, $4, 'k1', $5, $6, $7, $7, $8, $9)`,
    [id, `${id.slice(0, 8)}@example.test`, state, state === "pending" ? "b".repeat(64) : null, sent ? at(1000) : null,
      sent ? at(DAY) : null, at(30 * DAY), created, completed ? at(2 * DAY) : null],
  );
  if (outbox !== "none") {
    await admin.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at, send_started_at)
       VALUES ('data_request_verification', $1, '{}'::jsonb, $2, $3, now() - $4::interval)`,
      [id, created, sent ? at(1000) : null, marker ?? null],
    );
  }
  return id;
}
const ago = (days: number, now = Date.now()) => new Date(now - days * DAY);
const requests = async () => (await admin.query<{ id: string }>("SELECT id FROM data_requests")).rows.map((r) => r.id).sort();
const mails = async () =>
  (await admin.query<{ id: string }>("SELECT aggregate_id AS id FROM event_outbox WHERE event_type = 'data_request_verification'")).rows.map((r) => r.id).sort();
const callRoute = async () => {
  const response = await GET(new Request("http://localhost/api/purge", { headers: { authorization: `Bearer ${SECRET}` } }));
  return { status: response.status, body: await response.json() };
};

/** The manual path, as purge-db.yml calls it: every target with its count. */
const manual = async (dryRun: boolean): Promise<Record<string, number>> =>
  Object.fromEntries((await purge.query("SELECT target, affected::int AS n FROM purge_expired($1)", [dryRun])).rows.map((r) => [r.target, r.n]));
/** Both ways to purge, as a real run, with the counts they share. */
const byRoute = async () => {
  const { status, body } = await callRoute();
  expect(status).toBe(200);
  return { leads: body.purgedLeads, mails: body.purgedOutbox, expired: body.expiredVerifications, deleted: body.purgedDataRequests };
};
const byHand = async () => {
  const n = await manual(false);
  return { leads: n.leads, mails: n.event_outbox, expired: n.data_requests_expired, deleted: n.data_requests_deleted };
};
const lockWaiters = (count: number) => vi.waitFor(async () => {
  const waiting = await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", [PURGE]);
  expect(waiting.rowCount).toBe(count);
}, { timeout: 4000, interval: 20 });
async function oldLead() {
  await admin.query("INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Ada', 'a@b.co', 'studio', 'old', 'tr', repeat('a', 64))");
  await admin.query("UPDATE leads SET created_at = created_at - interval '900 days', retention_until = now() - interval '1 second'");
}

describe("the purge role does its work", () => {
  it("GET /api/purge as the purge role deletes everything that is due, and only that; a second run finds nothing", async () => {
    await seed({ created: ago(31), completed: true });
    await seed({ created: ago(31), completed: true, outbox: "none" });
    await seed({ created: ago(31), state: "expired" });
    await seed({ created: ago(31), state: "pending", outbox: "waiting" });
    await seed({ created: ago(91) });
    const kept = [
      await seed({ created: ago(29), completed: true }),
      await seed({ created: ago(29), completed: true, outbox: "none" }),
      await seed({ created: ago(0), state: "pending", outbox: "waiting" }),
    ];
    const windowClosed = await seed({ created: ago(3), state: "pending" });
    const openRequest = await seed({ created: ago(60) });
    await admin.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Ada', 'a@b.co', 'studio', 'old', 'tr', repeat('a', 64)), ('Bob', 'b@b.co', 'studio', 'new', 'tr', repeat('b', 64))`);
    await admin.query("UPDATE leads SET created_at = created_at - interval '900 days', retention_until = now() - interval '1 second' WHERE message = 'old'");
    await admin.query("INSERT INTO lead_consents (lead_id, notice_version, lawful_basis) SELECT id, '2026-01-01', 'consent' FROM leads");

    expect(await callRoute()).toEqual({
      status: 200, body: { purged: 0, purgedLeads: 1, purgedOutbox: 1, expiredVerifications: 2, purgedDataRequests: 5, gate: { deleted: 0, salts: 0, overdue: 0, remaining: 0 }, mailCounts: 0, speedCounts: 0, requestProofs: 0 },
    });
    expect(await requests()).toEqual([...kept, windowClosed, openRequest].sort());
    // The open request's own mail row went at ITS 30 days (purgedOutbox: 1); the request itself stays.
    expect(await mails()).toEqual([kept[0], kept[2], windowClosed].sort());
    expect((await admin.query("SELECT verification_state AS s, verification_token_hash AS h FROM data_requests WHERE id = $1", [windowClosed])).rows)
      .toEqual([{ s: "expired", h: null }]);
    expect((await admin.query("SELECT message FROM leads")).rows).toEqual([{ message: "new" }]);
    expect((await admin.query("SELECT 1 FROM lead_consents")).rowCount).toBe(1); // by cascade: the role has no right there

    expect(await callRoute()).toEqual({
      status: 200, body: { purged: 0, purgedLeads: 0, purgedOutbox: 0, expiredVerifications: 0, purgedDataRequests: 0, gate: { deleted: 0, salts: 0, overdue: 0, remaining: 0 }, mailCounts: 0, speedCounts: 0, requestProofs: 0 },
    });
    expect(await requests()).toHaveLength(5);
  });

  it("the hourly mail counts go after 62 days (YL-062), not an hour earlier", async () => {
    await admin.query(`INSERT INTO mail_quota_hours SELECT date_trunc('hour', now(), 'UTC') - interval '1 hour' * h, 1, 2 FROM unnest(ARRAY[0, 1486, 1489, 2000]) h`);
    const old = async () => (await admin.query("SELECT 1 FROM mail_quota_hours WHERE hour < now() - interval '1488 hours'")).rowCount;
    expect(await old()).toBe(2);
    expect(await callRoute()).toMatchObject({ status: 200, body: { mailCounts: 2 } });
    expect([await old(), (await admin.query("DELETE FROM mail_quota_hours")).rowCount]).toEqual([0, 2]);
  });

  it("a request that ends without ever having got its mail is one fixed log line; one that got it is none", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await seed({ created: ago(3), state: "pending" });
    expect((await callRoute()).body).toMatchObject({ expiredVerifications: 1 });
    expect(log).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i += 1) await seed({ created: ago(31), state: "pending", outbox: "waiting" });
    expect((await callRoute()).body).toMatchObject({ expiredVerifications: 2 });
    expect(log.mock.calls).toEqual([["data requests expired without a recorded verification mail: legal requests nobody could confirm"]]);
    log.mockRestore();
  });

  it("the edges, 90 days for an open and 30 for a completed request: one millisecond earlier it stays, exactly then it goes", async () => {
    const now = new Date();
    const kept: string[] = [];
    for (const [days, completed] of [[VERIFIED_OPEN_REQUEST_MAX_DAYS, false], [30, true]] as const) {
      for (const outbox of ["sent", "none"] as const) {
        kept.push(await seed({ created: new Date(ago(days, now.getTime()).getTime() + 1), completed, outbox }));
        await seed({ created: ago(days, now.getTime()), completed, outbox });
      }
    }
    const dry = await purge.query("SELECT affected::int AS n FROM purge_expired(true, $1) WHERE target = 'data_requests_deleted'", [now]);
    expect(dry.rows).toEqual([{ n: 4 }]); // the SQL function agrees
    expect(await purgeDataRequestResidue(purge, now)).toEqual({ expired: 0, deleted: 4 });
    expect(await requests()).toEqual(kept.sort());
    expect(await mails()).toHaveLength(2);
  });

  it("purge_expired(false), the manual path, still works with the narrower rights of 0016", async () => {
    await seed({ created: ago(31), completed: true });
    await seed({ created: ago(91) });
    const stays = [await seed({ created: ago(3), state: "pending" }), await seed({ created: ago(60), outbox: "none" })].sort();
    const { rows } = await purge.query("SELECT target, affected::int AS n FROM purge_expired(false) WHERE affected > 0 ORDER BY target");
    expect(rows).toEqual([{ target: "data_requests_deleted", n: 2 }, { target: "data_requests_expired", n: 1 }]);
    expect(await requests()).toEqual(stays);
  });

  it("six parallel runs delete every due request once and nothing else", async () => {
    for (let i = 0; i < 40; i += 1) await seed({ created: ago(31 + (i % 7)), completed: true, outbox: i % 3 ? "sent" : "none" });
    const stays = await seed({ created: ago(60) });
    const runs = await Promise.all(Array.from({ length: 6 }, () => purgeDataRequestResidue(purge, new Date())));
    expect(runs.reduce((sum, run) => sum + run.deleted, 0)).toBe(40);
    expect(await requests()).toEqual([stays]);
    expect(await mails()).toEqual([stays]);
  });

  it("an error in the middle undoes the whole step; the next run completes it", async () => {
    const ids = [await seed({ created: ago(31), completed: true }), await seed({ created: ago(32), state: "pending" })].sort();
    await admin.query(`CREATE FUNCTION t_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
      CREATE TRIGGER t_boom BEFORE DELETE ON data_requests FOR EACH ROW EXECUTE FUNCTION t_boom()`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await oldLead();
    try {
      await expect(manual(false)).rejects.toThrow("boom"); // one transaction: the lead comes back too
      expect((await admin.query("SELECT 1 FROM leads")).rowCount).toBe(1);
      expect([await requests(), await mails()]).toEqual([ids, ids]);
      await expect(purgeDataRequestResidue(purge, new Date())).rejects.toThrow("boom");
      expect(await requests()).toEqual(ids);
      expect(await mails()).toEqual(ids);
      expect((await admin.query("SELECT 1 FROM data_requests WHERE verification_state = 'pending'")).rowCount).toBe(1);
      expect(await callRoute()).toMatchObject({ status: 503, body: { failed: ["verifications"], purgedDataRequests: null } });
    } finally {
      log.mockRestore();
      await admin.query("DROP TRIGGER t_boom ON data_requests; DROP FUNCTION t_boom()");
    }
    expect((await callRoute()).status).toBe(200);
    expect(await requests()).toEqual([]);
  });
});

describe.each([["/api/purge", byRoute], ["purge_expired(false)", byHand]])("a mail with a send marker (0015), %s", (_path, run) => {
  const nothing = { leads: 0, mails: 0, expired: 0, deleted: 0 };
  const due = (marker?: string) => seed({ created: ago(31), state: "pending", outbox: "waiting", marker });
  /** Runs `work` while the mail role holds the row lock of the request's mail, as the drain does. */
  async function whileClaimed(id: string, work: (drain: PoolClient) => Promise<void>) {
    const drain = await mail.connect();
    try {
      await drain.query("BEGIN");
      await drain.query("SELECT id FROM event_outbox WHERE aggregate_id = $1 FOR UPDATE", [id]);
      await work(drain);
    } finally {
      await drain.query("ROLLBACK");
      drain.release();
    }
  }

  it("held (marker older than two minutes): goes with its request at 30 days, not earlier", async () => {
    await due("5 days");
    const young = await seed({ created: ago(29), state: "pending", outbox: "waiting", marker: "5 days" });
    expect(await run()).toEqual({ ...nothing, expired: 1, deleted: 1 });
    expect(await requests()).toEqual([young]);
    expect(await mails()).toEqual([young]);
    expect((await admin.query("SELECT verification_state AS s FROM data_requests")).rows).toEqual([{ s: "pending" }]);
  });

  it("leaving right now (fresh marker, row locked by the drain): mail and request stay, and the run does not wait for it", async () => {
    const id = await due("1 second");
    await whileClaimed(id, async () => {
      expect(await run()).toEqual(nothing);
    });
    expect(await requests()).toEqual([id]);
    expect(await mails()).toEqual([id]);
  });

  it("a real drain is sending the mail of a due request: the run leaves both, and the delivery is recorded", async () => {
    const id = await due();
    const secret = "s".repeat(48);
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "k1");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, secret);
    installFakeTemplateIds();
    for (const [name, value] of Object.entries(FAKE_TEMPLATE_IDS)) vi.stubEnv(name, value);
    await admin.query("UPDATE data_requests SET verification_token_hash = $2, verification_queue_expires_at = now() + interval '1 hour' WHERE id = $1",
      [id, hashToken(deriveDataRequestToken(id, (await admin.query("SELECT email FROM data_requests WHERE id = $1", [id])).rows[0].email, secret))]);
    await admin.query(`UPDATE event_outbox SET payload_json = '{"locale": "tr", "tokenKeyId": "k1"}'`);
    const during: unknown[] = [];
    const sent = await drainWithLease(mail, { configured: true, send: async () => { during.push(await run()); } });
    expect(during).toEqual([nothing]);
    expect(sent).toMatchObject({ delivered: 1, aborted: false, held: 0 });
    expect(await run()).toEqual(nothing); // delivered now: both rows were given 24 hours more
    expect([await requests(), await mails()]).toEqual([[id], [id]]);
  });

  const extended = "purge_at = now() + interval '24 hours'";
  it.each([
    ["the marker", ["UPDATE event_outbox SET send_started_at = now() WHERE aggregate_id = $1"]],
    ["the delivery and the longer retention", [
      `UPDATE data_requests SET verification_sent_at = now(), verification_expires_at = now() + interval '24 hours', ${extended} WHERE id = $1`,
      `UPDATE event_outbox SET delivered_at = now(), ${extended} WHERE aggregate_id = $1`,
    ]],
  ])("claimed by the drain: the purge waits for its commit and then sees %s", async (_, writes) => {
    const id = await due();
    await whileClaimed(id, async (drain) => {
      const running = run();
      running.catch(() => {}); // awaited below; a deadlock may end it earlier
      await lockWaiters(1);
      for (const sql of writes) await drain.query(sql, [id]);
      await drain.query("COMMIT");
      expect(await running).toEqual(nothing);
    });
    expect(await requests()).toEqual([id]);
    expect(await mails()).toEqual([id]);
    expect((await admin.query("SELECT verification_state AS s FROM data_requests")).rows).toEqual([{ s: "pending" }]);
  });
});

describe("the manual purge_expired() and /api/purge (0017)", () => {
  /** One row of every kind the two paths can meet; returns id -> name. */
  async function seedEveryKind(): Promise<Map<string, string>> {
    const kinds: Record<string, Seed> = {
      completed: { created: ago(31), completed: true },
      completedNoMail: { created: ago(31), completed: true, outbox: "none" },
      expired: { created: ago(31), state: "expired" },
      waiting: { created: ago(31), state: "pending", outbox: "waiting" },
      leaving: { created: ago(31), state: "pending", outbox: "waiting", marker: "100 seconds" },
      held: { created: ago(31), state: "pending", outbox: "waiting", marker: "121 seconds" },
      deliveredWithMarker: { created: ago(31), completed: true, marker: "1 second" },
      windowClosed: { created: ago(3), state: "pending" },
      open60: { created: ago(60) },
      open91: { created: ago(91) },
      mailKept: { created: ago(31), completed: true },
      requestKept: { created: ago(31), state: "pending" },
      noPurgeDate: { created: ago(91) },
      young: { created: ago(0), state: "pending", outbox: "waiting" },
      dueSoon: { created: ago(30 - 2 / 1440), completed: true }, // due in two minutes: only the clock 4 minutes ahead takes it
    };
    const names = new Map<string, string>();
    for (const [name, kind] of Object.entries(kinds)) names.set(await seed(kind), name);
    const id = (name: string) => [...names].find(([, n]) => n === name)![0];
    await admin.query("UPDATE event_outbox SET purge_at = now() + interval '1 hour' WHERE aggregate_id = $1", [id("mailKept")]);
    await admin.query("UPDATE data_requests SET purge_at = now() + interval '1 hour' WHERE id = $1", [id("requestKept")]);
    await admin.query("UPDATE data_requests SET purge_at = NULL WHERE id = $1", [id("noPurgeDate")]);
    for (const [type, marker] of [["lead_internal_route", null], ["lead_internal_route", "1 second"], ["data_request_verification", null]]) {
      const other = randomUUID(); // the last one is a mail whose request is gone
      names.set(other, `${type} ${marker}`);
      await admin.query(
        `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, send_started_at)
         VALUES ($1, $2, '{}'::jsonb, $3, now() - $4::interval)`, [type, other, ago(31), marker]);
    }
    await oldLead();
    return names;
  }
  const left = async (names: Map<string, string>) => ({
    requests: (await admin.query("SELECT id, verification_state AS s FROM data_requests")).rows.map((r) => `${names.get(r.id)} ${r.s}`).sort(),
    mails: (await admin.query("SELECT aggregate_id AS id FROM event_outbox")).rows.map((r) => names.get(r.id)).sort(),
    leads: (await admin.query("SELECT 1 FROM leads")).rowCount,
  });

  it("both delete the same rows and count the same; the dry run counts exactly what the real run does; a second run finds nothing", async () => {
    const forRoute = await seedEveryKind();
    const routeCounts = await byRoute();
    const afterRoute = await left(forRoute);
    await admin.query("TRUNCATE leads, data_requests, event_outbox CASCADE");
    const names = await seedEveryKind();

    // Each pair in one transaction (one now()), rolled back; clocks behind, at and just ahead of the database's.
    const client = await purge.connect();
    try {
      for (const shift of ["-2 days", "-3 minutes", "0", "4 minutes"]) {
        await client.query("BEGIN");
        const [dry, real] = [true, false].map((d) => client.query("SELECT * FROM purge_expired($1, now() + $2::interval)", [d, shift]));
        expect((await real).rows, shift).toEqual((await dry).rows);
        if (shift === "4 minutes") expect((await dry).rows).toContainEqual({ target: "data_requests_deleted", affected: "8" });
        await client.query("ROLLBACK");
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    const dry = await manual(true);
    const view = await admin.query("SELECT target, affected::int AS n FROM purge_pending_counts");
    expect(Object.fromEntries(view.rows.map((r) => [r.target, r.n]))).toEqual(dry);
    expect(dry).toMatchObject({ leads: 1, event_outbox: 5, data_requests_expired: 4, data_requests_deleted: 7 });
    expect(await byHand()).toEqual(routeCounts);
    expect(routeCounts).toEqual({ leads: 1, mails: 5, expired: 4, deleted: 7 });
    expect(await left(names)).toEqual(afterRoute);
    expect(afterRoute).toEqual({
      requests: ["dueSoon verified", "leaving pending", "mailKept verified", "noPurgeDate verified", "open60 verified", "requestKept expired", "windowClosed expired", "young pending"],
      mails: ["dueSoon", "lead_internal_route 1 second", "leaving", "mailKept", "windowClosed", "young"],
      leads: 0,
    });
    for (const again of [await manual(true), await manual(false)]) expect(Object.values(again)).toEqual(Array(10).fill(0));
  });

  it.each([["the route", byRoute, byHand], ["the manual run", byHand, byRoute]])(
    "%s has deleted the mail and not yet its request when the other one starts: no deadlock, the row goes once", async (_, first, second) => {
      await seed({ created: ago(31), state: "pending", outbox: "waiting" });
      // Whoever deletes mails stops right after it until the test lets go: the same interleaving every time.
      await admin.query(`CREATE FUNCTION t_pause() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(61); RETURN NULL; END $$;
        CREATE TRIGGER t_pause AFTER DELETE ON event_outbox FOR EACH STATEMENT EXECUTE FUNCTION t_pause()`);
      const gate = await admin.connect();
      try {
        await gate.query("SELECT pg_advisory_lock(61)");
        const running = [first()];
        await lockWaiters(1);
        running.push(second());
        const settled = Promise.allSettled(running);
        await lockWaiters(2);
        // The second one waits at the shared advisory lock, before it holds any row.
        expect((await admin.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid <> 61")).rowCount).toBe(1);
        await gate.query("SELECT pg_advisory_unlock(61)");
        expect((await settled).map((r) => (r.status === "fulfilled" ? r.value.deleted : String(r.reason)))).toEqual([1, 0]);
      } finally {
        await gate.query("SELECT pg_advisory_unlock_all()");
        gate.release();
        await admin.query("DROP TRIGGER t_pause ON event_outbox; DROP FUNCTION t_pause()");
      }
      expect(await requests()).toEqual([]);
    });

  it("three manual runs against the route's one connection, five times over: every due request goes once, nothing fails", async () => {
    for (let round = 0; round < 5; round += 1) {
      for (let i = 0; i < 24; i += 1) {
        await seed({ created: ago(31 + (i % 7)), completed: i % 2 === 0, state: i % 2 ? "pending" : "verified", outbox: i % 3 ? "sent" : "none" });
      }
      const runs = await Promise.all([byRoute(), byHand(), byRoute(), byHand(), byRoute(), byHand()]);
      expect(runs.reduce((sum, run) => sum + run.deleted, 0)).toBe(24);
      expect([await requests(), await mails()]).toEqual([[], []]);
    }
  });

  it("0017 carries the number of 0013 and the site, runs again safely, and rolls back by running 0013", async () => {
    const [before, file] = ["0013_open_request_ceiling.sql", "0017_manual_purge_send_marker.sql"].map((name) =>
      readFileSync(path.resolve(import.meta.dirname, "../db/migrations", name), "utf8"));
    for (const text of [before, file]) expect(/open_request_max_days int := (\d+);/.exec(text)?.[1]).toBe(String(VERIFIED_OPEN_REQUEST_MAX_DAYS));
    const catalog = async () => (await admin.query(
      `SELECT p.proacl::text AS f, c.relacl::text AS v, obj_description(p.oid, 'pg_proc') AS fm, obj_description(c.oid, 'pg_class') AS vm,
              (SELECT json_agg(m ORDER BY m.member) FROM pg_auth_members m WHERE m.roleid = $1::regrole)::text AS members
         FROM pg_proc p, pg_class c WHERE p.proname = 'purge_expired' AND c.oid = 'purge_due_schedule'::regclass`, [VIEW_OWNER])).rows[0];
    const later = ["0018_purge_ended_gate_rows.sql", ...COUNT_TABLES].map(migration);
    const latest = await catalog();
    const applied = { ...latest, fm: "yulalab:migration=0017:purge-expired-send-marker", vm: "yulalab:migration=0017:purge-due-schedule" };
    expect(applied).toMatchObject({ fm: expect.stringContaining("=0017:"), vm: expect.stringContaining("=0017:") });
    const ownerPool = open(url(OWNER, SCHEMA), 1);
    const owner = await ownerPool.connect(); // one session: a pool drops the connection, and its settings, after an error
    const settings = (purgeRole: string) => owner.query(
      `SELECT set_config('yulalab.intake_role', $1, false), set_config('yulalab.mail_role', $2, false), set_config('yulalab.purge_role', $3, false),
              set_config('yulalab.count_role', $4, false), set_config('yulalab.view_owner_role', $5, false)`, [INTAKE, MAIL, purgeRole, COUNT, VIEW_OWNER]);
    try {
      await settings(INTAKE);
      await expect(owner.query(file)).rejects.toThrow("does not name the purge role");
      await settings(PURGE);
      await owner.query(file);
      expect(await catalog()).toEqual(applied);

      await seed({ created: ago(31), state: "pending", outbox: "waiting", marker: "1 second" });
      expect((await manual(true)).data_requests_deleted).toBe(0);
      await owner.query(before);
      expect(await catalog()).toMatchObject({ f: applied.f, v: applied.v, members: applied.members, fm: expect.stringContaining("=0013:") });
      expect((await manual(true)).data_requests_deleted).toBe(1);

      // The runbook's way back when the purge role lost EXECUTE: 0017 refuses, 0013 gives it back, then 0017.
      await owner.query(file);
      await owner.query(`REVOKE EXECUTE ON FUNCTION purge_expired(boolean, timestamptz) FROM ${PURGE}`);
      await expect(owner.query(file)).rejects.toThrow("no EXECUTE");
      await owner.query(before);
      await owner.query(file);
      expect(await catalog()).toEqual(applied);

      const dropMarker = "ALTER TABLE event_outbox DROP COLUMN send_started_at"; // the rollback of 0015: 0017 goes first
      await expect(owner.query(dropMarker)).rejects.toThrow("other objects depend on it");
      await owner.query(before);
      await owner.query(`BEGIN; ${dropMarker}`);
      await expect(owner.query(file)).rejects.toThrow("apply 0015 before 0017");
    } finally {
      await owner.query("ROLLBACK");
      await owner.query(file);
      for (const text of later) await owner.query(text);
      owner.release();
      await ownerPool.end();
    }
    expect(await catalog()).toEqual(latest);
    expect((await manual(true)).data_requests_deleted).toBe(0);
  });
});

/** YL-061f: request counts, spent proofs and day salts. Real roles; the rows of a form are written by the site's own code. */
describe("the request counter and the spent proofs (0018)", () => {
  const MARGIN = GATE_PURGE_MARGIN_MINUTES * 60_000;
  const HOUR = 60 * 60 * 1000;
  let forms: Pool;
  let n = 0;
  beforeAll(() => { forms = open(url(INTAKE), 12); });
  afterAll(async () => { await forms.end(); });
  beforeEach(resetRequestGateCache);

  /** A row that ended (or will end) at `end`; returns its key. */
  async function row(end: Date, scope = "t_hour"): Promise<string> {
    const key = (n += 1).toString(16).padStart(64, "0");
    await admin.query("INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES ($1, $2, $3, 3, $4)",
      [key, scope, new Date(end.getTime() - HOUR), end]);
    return key;
  }
  const salt = (daysAgo: number) =>
    admin.query("INSERT INTO request_gate_salts (day, salt) VALUES ((now() AT TIME ZONE 'UTC')::date - $1::int, decode(repeat('ab', 32), 'hex'))", [daysAgo]);
  const keys = async () => (await admin.query<{ key: string }>("SELECT key FROM request_gate_buckets ORDER BY key")).rows.map((r) => r.key);
  const saltAges = async () =>
    (await admin.query<{ age: number }>("SELECT (now() AT TIME ZONE 'UTC')::date - day AS age FROM request_gate_salts ORDER BY 1")).rows.map((r) => r.age);
  const databaseNow = async (): Promise<Date> => (await admin.query("SELECT now() AS t")).rows[0].t;
  const byFunction = async (dry: boolean, asOf: Date) => {
    const { rows } = await purge.query("SELECT affected::int AS n FROM purge_expired($1, $2) WHERE target LIKE 'request_gate%' ORDER BY target", [dry, asOf]);
    return rows.map((r) => r.n);
  };
  const bySite = async (_dry: boolean, asOf: Date) => {
    const { deleted, salts } = await purgeRequestGate(purge, asOf);
    return [deleted, salts];
  };
  const ways = [["the site", bySite], ["purge_expired(false)", byFunction]] as const;

  it("the daily route deletes what has ended, keeps the rest, says how many, and finds nothing the second time", async () => {
    const now = Date.now();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    await row(new Date(now - MARGIN - 1000));
    await row(new Date(now - MARGIN - 1000), "altcha_used");
    const kept = [await row(new Date(now - MARGIN + 60_000)), await row(new Date(now + HOUR), "altcha_used")];
    for (const days of [0, 1, 2]) await salt(days);
    expect((await callRoute()).body.gate).toEqual({ deleted: 2, salts: 1, overdue: 0, remaining: 2 });
    expect(info.mock.calls).toEqual([["request gate purge:", '{"deleted":2,"salts":1,"overdue":0,"remaining":2}']]);
    expect([await keys(), await saltAges()]).toEqual([kept, [0, 1]]);
    expect(await callRoute()).toMatchObject({ status: 200, body: { gate: { deleted: 0, salts: 0, overdue: 0, remaining: 2 } } });
    expect(log).not.toHaveBeenCalled();

    // A run was missed: a daily count falls due at 00:30, so it is only 24.5 hours late at the next 01:00. The salt is a day late too.
    await row(new Date(now - MARGIN - 24.5 * HOUR));
    await row(new Date(now - MARGIN - 24 * HOUR)); // yesterday's run was a moment too early for this one: no alarm
    await salt(4);
    expect((await callRoute()).body.gate).toEqual({ deleted: 2, salts: 1, overdue: 2, remaining: 2 });
    expect(log.mock.calls).toEqual([["request gate purge: rows an earlier run should have deleted:", 2]]);
    log.mockRestore();
    info.mockRestore();
  });

  it.each(ways)("%s: a row goes exactly 15 minutes after its end, not a millisecond earlier; the dry run says the same number", async (_name, run) => {
    const asOf = new Date(Date.now() - 5000);
    await row(new Date(asOf.getTime() - MARGIN));
    const kept = await row(new Date(asOf.getTime() - MARGIN + 1));
    expect(await byFunction(true, asOf)).toEqual([1, 0]);
    expect(await run(false, asOf)).toEqual([1, 0]);
    expect(await keys()).toEqual([kept]);
    expect(await byFunction(true, asOf)).toEqual([0, 0]);
  });

  it.each(ways)("%s: a caller's clock that runs ahead deletes nothing early, one that runs behind only deletes later", async (name, run) => {
    const now = (await databaseNow()).getTime();
    const kept = await row(new Date(now - MARGIN + 60_000));
    const due = await row(new Date(now - MARGIN - 60_000));
    for (const days of [1, 2]) await salt(days);
    const behind = new Date(now - 15 * 60_000);
    expect((await run(false, behind))[0]).toBe(0);
    expect(await keys()).toEqual([kept, due]);
    // The manual function refuses a clock more than five minutes ahead; the site's clock is set back however far it is.
    const ahead = new Date(now + (name === "the site" ? 15 : 4) * 60_000);
    const expected = await byFunction(true, new Date(now + 4 * 60_000));
    expect(await run(false, ahead)).toEqual(expected);
    expect(expected[0]).toBe(1);
    expect([await keys(), (await saltAges()).includes(1)]).toEqual([[kept], true]);
  });

  it.each(ways)("%s, with a database 15 minutes ahead of the web server: a count still limits and a used proof stays used", async (_name, run) => {
    const web = new Date((await databaseNow()).getTime() - 15 * 60_000);
    const rule = { scope: "t_short", limit: 1, windowSeconds: 60 };
    const opened = new Date(Math.max(web.getTime() - 10_000, new Date(web).setUTCHours(0, 0, 0, 0))); // one UTC day, one key
    const hit = (at: Date) => consumeRequestGate(forms, "198.51.100.7", [rule], { now: at, timeoutMs: 10_000 });
    expect((await hit(opened)).allowed).toBe(true); // ends in 50 s or more by the web clock
    // A proof used when it was issued: good for 300 s, its row for 900 s more (altcha.ts). Its last usable moment is now.
    const spend = (at: Date, seconds: number) => claimOnce(forms, "altcha_used", "signature", seconds + 900, { now: at, timeoutMs: 10_000 });
    expect(await spend(new Date(web.getTime() - 300_000), 300)).toBe(true);
    expect(await run(false, new Date())).toEqual([0, 0]);
    expect((await hit(web)).allowed).toBe(false);
    expect(await spend(web, 1)).toBe(false);
  });

  it("the database holds the purge role to the rule, whatever the statement says", async () => {
    await row(new Date(Date.now() - MARGIN - 1000));
    const kept = [await row(new Date(Date.now() - MARGIN + 60_000)), await row(new Date(Date.now() + HOUR))];
    for (const days of [0, 1, 2]) await salt(days);
    expect((await purge.query("DELETE FROM request_gate_buckets")).rowCount).toBe(1);
    expect((await purge.query("DELETE FROM request_gate_salts")).rowCount).toBe(1);
    expect([await keys(), await saltAges()]).toEqual([kept, [0, 1]]);
  });

  it.each(ways)("%s waits for a form that renews an ended count, then sees the new end and leaves it", async (_name, run) => {
    const key = await row(new Date(Date.now() - 2 * HOUR));
    const form = await forms.connect();
    try {
      await form.query("BEGIN");
      await form.query("UPDATE request_gate_buckets SET hits = 1, window_start = now(), expires_at = now() + interval '1 hour' WHERE key = $1", [key]);
      const running = run(false, new Date());
      running.catch(() => {});
      await lockWaiters(1);
      await form.query("COMMIT");
      expect(await running).toEqual([0, 0]);
    } finally {
      await form.query("ROLLBACK");
      form.release();
    }
    expect(await keys()).toEqual([key]);
  });

  it("a row renewed in the middle of a step does not end the run: every other due row still goes", async () => {
    const key = await row(new Date(Date.now() - 3 * HOUR));
    for (let i = 0; i < 9; i += 1) await row(new Date(Date.now() - 2 * HOUR + i));
    const form = await forms.connect();
    try {
      await form.query("BEGIN");
      await form.query("UPDATE request_gate_buckets SET hits = 1, window_start = now(), expires_at = now() + interval '1 hour' WHERE key = $1", [key]);
      const running = purgeRequestGate(purge, new Date(), { stepRows: 3 });
      running.catch(() => {});
      await lockWaiters(1);
      await form.query("COMMIT");
      expect(await running).toMatchObject({ deleted: 9, remaining: 1 });
    } finally {
      await form.query("ROLLBACK");
      form.release();
    }
    expect(await keys()).toEqual([key]);
  });

  it("purges of both kinds next to forms that are being sent: no deadlock, no refusal by fault, no lost count", async () => {
    const rules = [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay];
    const at = new Date();
    const clients = Array.from({ length: 40 }, (_, i) => `198.51.100.${i + 1}`);
    const send = () => Promise.all(clients.map((ip) => consumeRequestGate(forms, ip, rules, { now: at, timeoutMs: 20_000 })));
    for (let round = 0; round < 4; round += 1) {
      await admin.query("TRUNCATE request_gate_buckets");
      await send();
      // The hour is over for everyone and due; the day is still counting.
      await admin.query("UPDATE request_gate_buckets SET window_start = now() - interval '3 hours', expires_at = now() - interval '2 hours' WHERE scope = 'lead_ip_hour'");
      await Promise.all([send(), purgeRequestGate(purge, new Date(), { stepRows: 3 }), send(), manual(false), purgeRequestGate(purge, new Date(), { stepRows: 5 })]);
      const { rows } = await admin.query("SELECT scope, hits, count(*)::int AS n FROM request_gate_buckets GROUP BY 1, 2 ORDER BY 1");
      expect(rows).toEqual([{ scope: "lead_ip_day", hits: 3, n: 40 }, { scope: "lead_ip_hour", hits: 2, n: 40 }]);
    }
  });

  it("small steps: an error in the middle keeps what is done, is reported, and the next run finishes; the manual run undoes all", async () => {
    const end = Date.now() - 2 * HOUR;
    const all: string[] = [];
    for (let i = 0; i < 7; i += 1) all.push(await row(new Date(end + i)));
    await admin.query(`CREATE FUNCTION t_gate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.key = '${all[4]}' THEN RAISE EXCEPTION 'boom'; END IF; RETURN OLD; END $$;
      CREATE TRIGGER t_gate BEFORE DELETE ON request_gate_buckets FOR EACH ROW EXECUTE FUNCTION t_gate()`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(manual(false)).rejects.toThrow("boom");
      expect(await keys()).toEqual(all);
      expect(await callRoute()).toMatchObject({ status: 503, body: { gate: null, failed: ["gate"], purged: 0, purgedOutbox: 0 } });
      expect(await keys()).toEqual(all); // one step of 1,000 holds them all
      await expect(purgeRequestGate(purge, new Date(), { stepRows: 2 })).rejects.toThrow("boom");
      expect(await keys()).toEqual(all.slice(4));
      expect(JSON.stringify(log.mock.calls)).not.toContain("boom");
    } finally {
      log.mockRestore();
      await admin.query("DROP TRIGGER t_gate ON request_gate_buckets; DROP FUNCTION t_gate()");
    }
    expect(await purgeRequestGate(purge, new Date(), { stepRows: 2, maxSteps: 1 })).toMatchObject({ deleted: 2, remaining: 1 }); // the limit of a run
    expect(await purgeRequestGate(purge, new Date(), { stepRows: 2 })).toMatchObject({ deleted: 1, remaining: 0 });
  });

  it("0018 gives nobody a new right, runs again safely, stops at an unknown definition, and rolls back by its own text", async () => {
    const [f17, f18] = ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql"].map((name) =>
      readFileSync(path.resolve(import.meta.dirname, "../db/migrations", name), "utf8"));
    const state = async () => (await admin.query(
      `SELECT p.proacl::text AS f, p.prosrc, c.relacl::text AS v, pg_get_viewdef(c.oid) AS def, obj_description(p.oid, 'pg_proc') AS fm, obj_description(c.oid, 'pg_class') AS vm,
              (SELECT json_agg(m ORDER BY m.member) FROM pg_auth_members m WHERE m.roleid = $1::regrole)::text AS members,
              (SELECT count(*)::int FROM pg_policy WHERE polname = 'yulalab_purge_ended_only') AS policies
         FROM pg_proc p, pg_class c WHERE p.proname = 'purge_expired' AND c.oid = 'purge_due_schedule'::regclass`, [VIEW_OWNER])).rows[0];
    const latest = await state();
    let applied: Awaited<ReturnType<typeof state>>;
    const drops = f18.match(/DROP POLICY yulalab_purge_ended_only ON request_gate_\w+;/g)!;
    expect(drops).toHaveLength(2);
    const ownerPool = open(url(OWNER, SCHEMA), 1);
    const owner = await ownerPool.connect();
    try {
      await owner.query(
        `SELECT set_config('yulalab.intake_role', $1, false), set_config('yulalab.mail_role', $2, false), set_config('yulalab.purge_role', $3, false),
                set_config('yulalab.count_role', $4, false), set_config('yulalab.view_owner_role', $5, false)`, [INTAKE, MAIL, PURGE, COUNT, VIEW_OWNER]);
      await expect(owner.query(f18)).rejects.toThrow("apply 0017 before 0018"); // after 0021 only right behind 0017
      await owner.query("ROLLBACK");
      await owner.query(f17);
      await owner.query(f18);
      applied = await state();
      expect(applied).toMatchObject({ fm: expect.stringContaining("=0018:"), policies: 2 });
      await owner.query(f18);
      expect(await state()).toEqual(applied);
      await owner.query(f17);
      for (const drop of drops) await owner.query(drop);
      const before = await state();
      expect(before).toMatchObject({ f: applied.f, v: applied.v, members: applied.members, fm: expect.stringContaining("=0017:"), policies: 0 });
      await owner.query(`REVOKE DELETE ON request_gate_buckets FROM ${PURGE}; GRANT DELETE, SELECT ON request_gate_buckets TO ${PURGE}`);
      await expect(owner.query(f18)).rejects.toThrow("apply 0016 before 0018");
      await owner.query("ROLLBACK");
      await owner.query(`REVOKE SELECT ON request_gate_buckets FROM ${PURGE}; GRANT SELECT (expires_at) ON request_gate_buckets TO ${PURGE}`);
      await expect(owner.query(f18.replace("AND d.due_from <= as_of'", "AND d.due_from < as_of'"))).rejects.toThrow("is not the function of 0017");
      await owner.query("ROLLBACK");
      // Statement by statement, as psql does without --single-transaction: it stops before it changes anything.
      await owner.query("SELECT set_config('yulalab.one_transaction_0018', 'on', true)");
      await expect(owner.query(f18.slice(f18.indexOf("DO $mig$")))).rejects.toThrow("in one transaction");
      expect(await state()).toEqual(before); // nothing half applied
      await owner.query("COMMENT ON FUNCTION purge_expired(boolean, timestamptz) IS 'yulalab:migration=0018:x'"); // the stamp without the rule
      await expect(owner.query(f18)).rejects.toThrow("does not carry the rule");
      await owner.query("COMMENT ON FUNCTION purge_expired(boolean, timestamptz) IS 'yulalab:migration=0017:x'");
    } finally {
      await owner.query("ROLLBACK");
      await owner.query(f18);
      const again = await state();
      for (const file of COUNT_TABLES) await owner.query(migration(file));
      owner.release();
      await ownerPool.end();
      expect(again).toEqual(applied);
    }
    expect(await state()).toEqual(latest);
  });
});

describe("the purge role can do nothing else", () => {
  it("holds exactly these rights in the whole database (catalog), and no role membership", async () => {
    const { rows } = await admin.query<{ right: string }>(
      `SELECT c.relname || ' ' || acl.privilege_type AS right
         FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
        WHERE acl.grantee = $1::regrole
       UNION ALL
       SELECT c.relname || ' ' || acl.privilege_type || ' ' || string_agg(a.attname, ',' ORDER BY a.attname)
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid CROSS JOIN LATERAL aclexplode(a.attacl) acl
        WHERE acl.grantee = $1::regrole GROUP BY c.relname, acl.privilege_type
       UNION ALL
       SELECT p.proname || '()' FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) acl WHERE acl.grantee = $1::regrole`,
      [PURGE],
    );
    expect(rows.map((r) => r.right).sort()).toEqual([
      "attributions DELETE",
      "attributions SELECT purge_at",
      "data_request_proofs DELETE",
      "data_request_proofs SELECT closed_on",
      "data_requests DELETE",
      "data_requests SELECT completed_at,created_at,id,purge_at,verification_expires_at,verification_queue_expires_at,verification_sent_at,verification_state",
      "data_requests UPDATE verification_state,verification_token_hash",
      "event_outbox DELETE",
      "event_outbox SELECT aggregate_id,delivered_at,event_type,purge_at,send_started_at",
      "field_speed_counts DELETE",
      "field_speed_counts SELECT week",
      "leads DELETE",
      "leads SELECT retention_until",
      "mail_quota_hours DELETE",
      "mail_quota_hours SELECT hour",
      "purge_due_schedule SELECT",
      "purge_expired()",
      "request_gate_buckets DELETE",
      "request_gate_buckets SELECT expires_at",
      "request_gate_salts DELETE",
      "request_gate_salts SELECT day",
    ]);
    expect((await admin.query("SELECT 1 FROM pg_auth_members WHERE member = $1::regrole", [PURGE])).rowCount).toBe(0);
  });

  it("0016 refuses another role's name, and its written rollback and a rerun both work", async () => {
    const file = readFileSync(path.resolve(import.meta.dirname, "../db/migrations/0016_purge_role_columns.sql"), "utf8");
    const rollback = /`(GRANT SELECT ON[^`]+)`/.exec(file)![1].replaceAll("\n--", "").replaceAll("<purge role>", PURGE);
    const owner = open(url(OWNER, SCHEMA), 1);
    const reads = async () => (await admin.query("SELECT has_table_privilege($1, 'data_requests', 'SELECT') AS ok", [PURGE])).rows[0].ok;
    try {
      await owner.query("SELECT set_config('yulalab.purge_role', $1, false)", [INTAKE]);
      await expect(owner.query(file)).rejects.toThrow("does not name the purge role");
      await owner.query("SELECT set_config('yulalab.purge_role', $1, false)", [PURGE]);
      await owner.query(rollback);
      expect(await reads()).toBe(true);
      await owner.query(file);
      await owner.query(file);
      expect(await reads()).toBe(false);
    } finally {
      await owner.end();
    }
  });

  it("is refused when it reads a person's data or changes anything but the expiry of a request", async () => {
    const verified = await seed({ created: ago(1) });
    await seed({ created: ago(1), state: "pending" });
    for (const sql of [
      "UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL",
      "UPDATE data_requests SET verification_token_hash = repeat('c', 64)",
      "SELECT salt FROM request_gate_salts", "SELECT key FROM request_gate_buckets",
      "SELECT email FROM data_requests", "SELECT * FROM data_requests", "SELECT verification_token_hash FROM data_requests",
      "SELECT name, email, message FROM leads", "SELECT * FROM lead_consents", "SELECT payload_json FROM event_outbox",
      "SELECT session_id_hash FROM attributions", "SELECT * FROM mail_drain_lease", "SELECT * FROM purge_pending_counts",
      "UPDATE data_requests SET email = 'x@example.test'", "UPDATE data_requests SET completed_at = now()",
      "UPDATE data_requests SET purge_at = now()", "UPDATE event_outbox SET send_started_at = NULL",
      "UPDATE leads SET message = 'x'", "SELECT id FROM event_outbox FOR UPDATE", "TRUNCATE event_outbox",
      "DELETE FROM lead_consents", "DELETE FROM mail_drain_lease", "CREATE TABLE t_x (x int)",
      "INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ('lead_receipt', gen_random_uuid(), '{}')",
    ]) {
      await expect(purge.query(sql), sql).rejects.toMatchObject({ code: "42501" });
    }
    // A proven request cannot be set back either: the policy shows the role only pending ones to update.
    expect((await purge.query("UPDATE data_requests SET verification_state = 'expired', verification_token_hash = NULL")).rowCount).toBe(1);
    expect((await admin.query("SELECT verification_state AS s FROM data_requests WHERE id = $1", [verified])).rows).toEqual([{ s: "verified" }]);
  });
});
