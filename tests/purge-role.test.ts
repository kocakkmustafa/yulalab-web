import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/purge/route";
import { purgeDataRequestResidue, VERIFIED_OPEN_REQUEST_MAX_DAYS } from "@/server/data-requests";
import { resetPool } from "@/server/db";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { tolerateServerTermination } from "./helpers/pool-termination";

/**
 * YL-061d: /api/purge as the REAL purge role. Every migration is applied by the repository's own runner, as the
 * table owner, to a database of its own; the purge logs in as the purge role (no superuser, forced row security).
 * Older suites ran the helpers as a superuser and so never saw "permission denied for table event_outbox".
 */
const DB = "t_pr_db";
const SCHEMA = "t_pr";
const [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT] = ["owner", "viewowner", "intake", "mail", "purge", "count"].map((r) => `t_pr_${r}`);
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT];
const DAY = 24 * 60 * 60 * 1000;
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
  await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);
  admin = open(url(), 4);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
    NODE_ENV: "test",
    YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: url(OWNER), YULA_MIGRATE_SCHEMA: SCHEMA,
    YULA_MIGRATE_INTAKE_ROLE: INTAKE, YULA_MIGRATE_MAIL_ROLE: MAIL, YULA_MIGRATE_PURGE_ROLE: PURGE,
    YULA_MIGRATE_COUNT_ROLE: COUNT, YULA_MIGRATE_VIEW_OWNER_ROLE: VIEW_OWNER,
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
  await admin.query("TRUNCATE attributions, leads, data_requests, event_outbox CASCADE");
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
      status: 200, body: { purged: 0, purgedLeads: 1, purgedOutbox: 1, expiredVerifications: 2, purgedDataRequests: 5 },
    });
    expect(await requests()).toEqual([...kept, windowClosed, openRequest].sort());
    // The open request's own mail row went at ITS 30 days (purgedOutbox: 1); the request itself stays.
    expect(await mails()).toEqual([kept[0], kept[2], windowClosed].sort());
    expect((await admin.query("SELECT verification_state AS s, verification_token_hash AS h FROM data_requests WHERE id = $1", [windowClosed])).rows)
      .toEqual([{ s: "expired", h: null }]);
    expect((await admin.query("SELECT message FROM leads")).rows).toEqual([{ message: "new" }]);
    expect((await admin.query("SELECT 1 FROM lead_consents")).rowCount).toBe(1); // by cascade: the role has no right there

    expect(await callRoute()).toEqual({
      status: 200, body: { purged: 0, purgedLeads: 0, purgedOutbox: 0, expiredVerifications: 0, purgedDataRequests: 0 },
    });
    expect(await requests()).toHaveLength(5);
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
    try {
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

describe("a mail with a send marker (0015)", () => {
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
    expect(await purgeDataRequestResidue(purge, new Date())).toEqual({ expired: 1, deleted: 1 });
    expect(await requests()).toEqual([young]);
    expect(await mails()).toEqual([young]);
    expect((await admin.query("SELECT verification_state AS s FROM data_requests")).rows).toEqual([{ s: "pending" }]);
  });

  it("leaving right now (fresh marker, row locked by the drain): mail and request stay, and the whole route does not wait for it", async () => {
    const id = await due("1 second");
    await whileClaimed(id, async () => {
      expect(await callRoute()).toMatchObject({ status: 200, body: { purgedOutbox: 0, expiredVerifications: 0, purgedDataRequests: 0 } });
    });
    expect(await requests()).toEqual([id]);
    expect(await mails()).toEqual([id]);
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
      const running = purgeDataRequestResidue(purge, new Date());
      await vi.waitFor(async () => {
        const waiting = await admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", [PURGE]);
        expect(waiting.rowCount).toBe(1);
      }, { timeout: 4000, interval: 20 });
      for (const sql of writes) await drain.query(sql, [id]);
      await drain.query("COMMIT");
      expect(await running).toEqual({ expired: 0, deleted: 0 });
    });
    expect(await requests()).toEqual([id]);
    expect(await mails()).toEqual([id]);
    expect((await admin.query("SELECT verification_state AS s FROM data_requests")).rows).toEqual([{ s: "pending" }]);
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
      "data_requests DELETE",
      "data_requests SELECT completed_at,created_at,id,purge_at,verification_expires_at,verification_queue_expires_at,verification_sent_at,verification_state",
      "data_requests UPDATE verification_state,verification_token_hash",
      "event_outbox DELETE",
      "event_outbox SELECT aggregate_id,delivered_at,event_type,purge_at,send_started_at",
      "leads DELETE",
      "leads SELECT retention_until",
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
