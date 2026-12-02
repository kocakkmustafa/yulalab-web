import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { recordAttribution } from "@/server/attribution";

/**
 * WEB-059 P2r2: db/migrations/0010 teaches the retention purge the two request-gate tables and the counting
 * view the same two targets, from ONE schedule view (purge_due_schedule). Real local PostgreSQL; tables are
 * owned by a NON-superuser (FORCE ROW LEVEL SECURITY really applies), the view owner is a NOLOGIN role.
 * Proven here: the five original targets keep their numbers; expired counters and two-day-old salts are
 * deleted and nothing live is; the counting view = purge_expired(dry) = what a real run then deletes; the
 * count role gains no right; the migration role stays blind; the flag-open condition (a quiet site's request
 * gate leaves no row behind the retention bound) holds after one scheduled purge.
 */
const SCHEMA = "t_prg";
const OWNER = "t_prg_owner";
const VIEW_OWNER = "t_prg_viewowner";
const INTAKE = "t_prg_intake";
const MAIL = "t_prg_mail";
const PURGE = "t_prg_purge";
const COUNT = "t_prg_count";
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT];
const SECRET = "test-secret-not-a-real-one";
const DAY = 24 * 60 * 60 * 1000;
const UTC_TODAY = "(timezone('utc', now()))::date";
const TARGETS = [
  "attributions", "data_requests_deleted", "data_requests_expired", "event_outbox", "leads",
  "request_gate_buckets", "request_gate_salts",
];

/**
 * The suite has its own database: 0010 refuses a count role that can create temporary tables, which needs
 * REVOKE TEMPORARY ... FROM PUBLIC, and that must not be done on the database the other suites share.
 */
const DB = "t_prg_db";
let root: Pool; // the shared test database: only to create and drop this suite's database and the roles
let admin: Pool; // superuser in this suite's database
let pool: Pool; // superuser, search_path = SCHEMA
let ownerLogin: Pool;

/**
 * A pooled idle client that the server terminates (DROP DATABASE ... WITH (FORCE)) emits "error" on its pool; without a
 * listener vitest reports it as an uncaught exception and fails the run although every test passed. Only the closing phase
 * and only 57P01 (admin_shutdown) are swallowed; any other error, or 57P01 during the tests, is rethrown and fails the run.
 */
let closing = false;
const tolerateServerTermination = (p: Pool): Pool =>
  p.on("error", (error: Error & { code?: string }) => {
    if (closing && error.code === "57P01") return;
    throw error;
  });

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const stripTx = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const dbUrl = (schema: string, user?: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.pathname = `/${DB}`;
  if (user) url.username = user;
  return url.toString();
};
const loginUrl = (role: string) => dbUrl(SCHEMA, role);

const SETTINGS = (over: Partial<Record<"count" | "purge" | "viewOwner", string | null>> = {}) => {
  const pick = (key: "count" | "purge" | "viewOwner", dflt: string) => (key in over ? over[key] : dflt);
  const set = (name: string, value: string | null | undefined) => (value ? `SELECT set_config('${name}', '${value}', true);` : "");
  return `SELECT set_config('search_path', '${SCHEMA}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL}', true);
    ${set("yulalab.purge_role", pick("purge", PURGE))}
    ${set("yulalab.count_role", pick("count", COUNT))}
    ${set("yulalab.view_owner_role", pick("viewOwner", VIEW_OWNER))}`;
};
const applyAs = (file: string, over = {}) => `BEGIN;\n${SETTINGS(over)}\n${read(`../db/migrations/${file}`)}\nCOMMIT;`;

/** The founder's one-time set-up: the migration role may ADMINISTER the view owner, but cannot SET ROLE to it or inherit it. */
const adminOnly = async () => {
  await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
};
/** Every membership row of the view owner: after any run it must be the founder's admin-only row and nothing else. */
const memberships = async () =>
  (await admin.query(
    `SELECT pg_get_userbyid(member) AS member, admin_option, inherit_option, set_option, pg_get_userbyid(grantor) AS grantor
       FROM pg_auth_members WHERE roleid = '${VIEW_OWNER}'::regrole ORDER BY 1, 5`,
  )).rows;
const ADMIN_ONLY_ROW = { member: OWNER, admin_option: true, inherit_option: false, set_option: false };
/** Runs a migration file as a real login of the table owner (rolled back on failure, like psql ON_ERROR_STOP). */
async function run(file: string, over = {}) {
  try {
    return await ownerLogin.query(applyAs(file, over));
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
  }
}
/** 0008 takes and gives back its own SET membership; the founder only gives ADMIN around the run. */
async function apply0008() {
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await run("0008_purge_count_view.sql");
  } finally {
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
}

const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);

beforeAll(async () => {
  root = tolerateServerTermination(new Pool({ connectionString: testDatabaseUrl("public"), max: 1 }));
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles().catch(() => undefined);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  // The set-up step 0010 requires: no temporary tables through PUBLIC.
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
  await root.query(`CREATE ROLE ${OWNER} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await root.query(`CREATE ROLE ${VIEW_OWNER} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  for (const role of [INTAKE, MAIL, PURGE, COUNT]) {
    await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);
  admin = tolerateServerTermination(new Pool({ connectionString: dbUrl("public"), max: 2 }));
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
  pool = tolerateServerTermination(new Pool({ connectionString: dbUrl(SCHEMA), max: 4 }));
  const base = ["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]
    .map((f) => read(`../db/migrations/${f}`)).join("\n");
  await pool.query(`BEGIN;
    SET LOCAL ROLE ${OWNER};
    SET LOCAL search_path = ${SCHEMA};
    ${base}
    SELECT set_config('yulalab.runtime_role', '${INTAKE}', true);
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL}', true);
    SELECT set_config('yulalab.purge_role', '${PURGE}', true);
    ${read("../db/migrations/0004_access_boundary.sql")}
    COMMIT;`);
  ownerLogin = tolerateServerTermination(new Pool({ connectionString: loginUrl(OWNER), max: 1 }));
  await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${stripTx(read("../db/migrations/0007_purge_expired_function.sql"))}\nCOMMIT;`);
  await apply0008();
  await ownerLogin.query(`BEGIN;
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', true);
    ${SETTINGS()}
    ${read("../db/migrations/0009_request_gate.sql")}
    COMMIT;`);
  await adminOnly();
  await run("0010_purge_request_gate.sql");
});

afterAll(async () => {
  closing = true;
  await ownerLogin?.end();
  await pool?.end();
  await admin?.end();
  await root?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root?.end();
});

async function seed() {
  const now = new Date();
  await pool.query("TRUNCATE attributions, leads, event_outbox, data_requests, request_gate_buckets, request_gate_salts CASCADE");
  await recordAttribution(
    pool,
    { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: "a".repeat(32) },
    { now, secret: SECRET },
  );
  await pool.query(
    `INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Kaan', 'a@b.co', 'studio', 'hello', 'tr', $1)`,
    ["c".repeat(64)],
  );
  const mk = async (state: string, sentAt: Date | null, expires: Date | null, queueExpires: Date | null, purgeAt: Date, withOutbox: boolean) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at)
       VALUES ($1, $2, 'access', $3, $4, 'k1', $5, $6, $7, $8, $9)`,
      [id, `${id.slice(0, 8)}@example.test`, state, state === "pending" ? "b".repeat(64) : null, sentAt, expires, queueExpires, purgeAt, now],
    );
    if (withOutbox) {
      await pool.query(
        `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
         VALUES ('data_request_verification', $1, '{}'::jsonb, $2, $3)`,
        [id, now, new Date(now.getTime() + 30 * DAY)],
      );
    }
  };
  await mk("pending", new Date(now.getTime() + 1000), new Date(now.getTime() + 1 * DAY), new Date(now.getTime() + 30 * DAY), new Date(now.getTime() + 30 * DAY), true);
  await mk("pending", null, null, new Date(now.getTime() + 2 * DAY), new Date(now.getTime() + 40 * DAY), true);
  await mk("verified", null, null, null, new Date(now.getTime() + 30 * DAY), true);
  await mk("verified", null, null, null, new Date(now.getTime() + 30 * DAY), false);
  await pool.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at) VALUES ('lead_receipt', $1, '{}'::jsonb, $2, $3)`,
    [randomUUID(), now, new Date(now.getTime() + 30 * DAY)],
  );
}

const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "").slice(0, 64);
/** A counter whose window started startAgo ago and ends endsIn from now (negative = already ended). */
async function bucket(startAgoSec: number, endsInSec: number) {
  await pool.query(
    `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
     VALUES ($1, 't_rule', now() - make_interval(secs => $2), 1, now() + make_interval(secs => $3))`,
    [hex64(), startAgoSec, endsInSec],
  );
}
/** A day salt for the UTC day `daysAgo` days before the database's UTC today. */
const salt = (daysAgo: number) =>
  pool.query(`INSERT INTO request_gate_salts (day, salt) VALUES (${UTC_TODAY} - $1::int, decode(repeat('ab', 32), 'hex'))`, [daysAgo]);
/** Gate state: 2 ended counters, 1 live counter, salts 0, 1, 2 and 5 days old. */
async function seedGate() {
  await bucket(3 * 3600, -3600);
  await bucket(2 * 3600, -60);
  await bucket(60, 3000);
  for (const d of [0, 1, 2, 5]) await salt(d);
}

async function age(interval: string) {
  const i = `interval '${interval}'`;
  await pool.query(`
    UPDATE attributions SET created_at = created_at - ${i}, purge_at = purge_at - ${i};
    UPDATE leads SET created_at = created_at - ${i}, retention_until = retention_until - ${i};
    UPDATE data_requests SET created_at = created_at - ${i}, purge_at = purge_at - ${i},
      verification_sent_at = verification_sent_at - ${i}, verification_expires_at = verification_expires_at - ${i},
      verification_queue_expires_at = verification_queue_expires_at - ${i}, completed_at = completed_at - ${i};
    UPDATE event_outbox SET created_at = created_at - ${i}, purge_at = purge_at - ${i}, delivered_at = delivered_at - ${i};`);
}

async function asRole<T>(role: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET ROLE ${role}`);
    return await fn(client);
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}
type Row = { target: string; affected: number };
const asMap = (rows: Row[]) => Object.fromEntries(rows.map((r) => [r.target, r.affected]));
const viewCounts = () => asRole(COUNT, async (c) => asMap((await c.query("SELECT target, affected::int AS affected FROM purge_pending_counts")).rows));
const dry = (asOf = "now()") =>
  asRole(PURGE, async (c) => asMap((await c.query(`SELECT target, affected::int AS affected FROM purge_expired(true, ${asOf})`)).rows));
const real = () =>
  asRole(PURGE, async (c) => asMap((await c.query("SELECT target, affected::int AS affected FROM purge_expired(false, now())")).rows));
const tableCount = async (table: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

describe("the five original targets keep their numbers — WEB-059 P2r2", () => {
  beforeEach(seed);

  it("fresh seed: nothing due, seven targets, view = function", async () => {
    const zero = Object.fromEntries(TARGETS.map((t) => [t, 0]));
    expect(await viewCounts()).toEqual(zero);
    expect(await dry()).toEqual(zero);
  });

  it("aged states give the numbers the five-target function gave (pinned by 0007/0008 tests), view = function", async () => {
    await age("3 days");
    const early = await viewCounts();
    expect(early).toMatchObject({ attributions: 0, leads: 0, data_requests_expired: 2, data_requests_deleted: 0, event_outbox: 0 });
    expect(early).toEqual(await dry());
    await age("397 days");
    const late = await viewCounts();
    expect(late).toMatchObject({ attributions: 1, leads: 1, data_requests_expired: 2, data_requests_deleted: 4, event_outbox: 1 });
    expect(late).toEqual(await dry());
  });

  it("a real run deletes exactly what the dry run counted, then finds nothing (idempotent)", async () => {
    await age("400 days");
    const counted = await dry();
    const removed = await real();
    expect(removed).toEqual(counted);
    expect(await real()).toEqual(Object.fromEntries(TARGETS.map((t) => [t, 0])));
    expect(await tableCount("attributions") + await tableCount("leads") + await tableCount("data_requests") + await tableCount("event_outbox")).toBe(0);
  });
});

describe("request-gate rows: expired counters and two-day-old salts go, live ones stay — WEB-059 P2r2", () => {
  beforeEach(async () => {
    await seed();
    await seedGate();
  });

  it("counts: 2 ended counters, salts of day-2 and day-5 (not today, not yesterday); view = function", async () => {
    const view = await viewCounts();
    expect(view.request_gate_buckets).toBe(2);
    expect(view.request_gate_salts).toBe(2);
    expect(view).toEqual(await dry());
  });

  it("a real run through the purge role deletes exactly those rows and keeps the live counter and fresh salts", async () => {
    const removed = await real();
    expect(removed.request_gate_buckets).toBe(2);
    expect(removed.request_gate_salts).toBe(2);
    expect(await tableCount("request_gate_buckets")).toBe(1);
    const left = await pool.query(`SELECT (${UTC_TODAY} - day)::int AS age FROM request_gate_salts ORDER BY 1`);
    expect(left.rows.map((r) => r.age)).toEqual([0, 1]);
    const live = await pool.query("SELECT expires_at > now() AS live FROM request_gate_buckets");
    expect(live.rows).toEqual([{ live: true }]);
    expect(await real()).toMatchObject({ request_gate_buckets: 0, request_gate_salts: 0 });
  });

  it("flag-open condition: after one scheduled purge no counter is past its window and no salt is older than the bound", async () => {
    await real();
    const stale = await pool.query(
      `SELECT (SELECT count(*) FROM request_gate_buckets WHERE expires_at < now())::int AS buckets,
              (SELECT count(*) FROM request_gate_salts WHERE day < ${UTC_TODAY} - 1)::int AS salts`,
    );
    expect(stale.rows[0]).toEqual({ buckets: 0, salts: 0 });
  });

  it("the salt bound is UTC midnight of day + 2: one second before it is not due, at it is (dry run, any clock)", async () => {
    await pool.query("TRUNCATE request_gate_salts");
    await pool.query("INSERT INTO request_gate_salts (day, salt) VALUES ('2026-11-20', decode(repeat('cd', 32), 'hex'))");
    expect((await dry("timestamptz '2026-11-21 23:59:59+00'")).request_gate_salts).toBe(0);
    expect((await dry("timestamptz '2026-11-22 00:00:00+00'")).request_gate_salts).toBe(1);
    // the same bound as the intake role's own delete policy (0009): day < utc today - 1
    await pool.query("TRUNCATE request_gate_salts");
    await salt(2);
    await salt(1);
    const intakeDeleted = await asRole(INTAKE, async (c) => (await c.query("DELETE FROM request_gate_salts RETURNING day")).rowCount);
    expect(intakeDeleted).toBe(1);
    await pool.query("TRUNCATE request_gate_salts");
    await salt(2);
    await salt(1);
    expect((await real()).request_gate_salts).toBe(1);
  });

  it("a real run with a future clock is refused for the gate tables too; a dry run with any clock counts", async () => {
    await expect(asRole(PURGE, (c) => c.query("SELECT * FROM purge_expired(false, now() + interval '1 day')"))).rejects.toThrow(/must not be in the future/);
    expect(await tableCount("request_gate_buckets")).toBe(3);
    const far = await dry("now() + interval '10 days'");
    expect(far.request_gate_buckets).toBe(3);
    expect(far.request_gate_salts).toBe(4);
  });
});

describe("no new right for the counting role, the migration role stays blind — WEB-059 P2r2", () => {
  beforeEach(async () => {
    await seed();
    await seedGate();
    await age("400 days");
  });

  it("the count role reads seven rows from purge_pending_counts and nothing else", async () => {
    const view = await viewCounts();
    expect(Object.keys(view).sort()).toEqual(TARGETS);
    for (const sql of [
      "SELECT * FROM purge_due_schedule",
      "SELECT count(*) FROM request_gate_buckets",
      "SELECT count(*) FROM request_gate_salts",
      "DELETE FROM request_gate_buckets",
      "SELECT * FROM purge_expired(true, now())",
    ]) {
      await expect(asRole(COUNT, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    const login = tolerateServerTermination(new Pool({ connectionString: loginUrl(COUNT), max: 1 }));
    try {
      expect((await login.query("SELECT target, affected FROM purge_pending_counts")).rows).toHaveLength(7);
      await expect(login.query(`SET ROLE ${VIEW_OWNER}`)).rejects.toThrow(/permission denied to set role/);
      // Honest limit (runbook): the role-level statement_timeout is a default, the role can change it for its own session.
      await login.query("SET statement_timeout = 0");
      expect((await login.query("SHOW statement_timeout")).rows[0].statement_timeout).toBe("0");
    } finally {
      await login.end();
    }
  });

  it("the schedule view carries only target and two dates, readable by the purge role alone", async () => {
    const cols = await pool.query(
      "SELECT attname FROM pg_attribute WHERE attrelid = 'purge_due_schedule'::regclass AND attnum > 0 ORDER BY attnum",
    );
    expect(cols.rows.map((r) => r.attname)).toEqual(["target", "due_from", "due_until"]);
    expect((await asRole(PURGE, (c) => c.query("SELECT count(*)::int AS n FROM purge_due_schedule"))).rows[0].n).toBeGreaterThan(0);
    for (const role of [INTAKE, MAIL, COUNT]) {
      await expect(asRole(role, (c) => c.query("SELECT 1 FROM purge_due_schedule")), role).rejects.toThrow(/permission denied/);
    }
    await expect(asRole(PURGE, (c) => c.query("DELETE FROM purge_due_schedule"))).rejects.toThrow(/permission denied|cannot delete/);
  });

  it("the migration role still sees no row of any purge or gate table", async () => {
    for (const table of ["attributions", "leads", "event_outbox", "data_requests", "request_gate_buckets", "request_gate_salts"]) {
      expect((await ownerLogin.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.${table}`)).rows[0].n, table).toBe(0);
    }
    expect(await tableCount("request_gate_buckets")).toBe(3);
  });

  it("the purge role still cannot insert or update a counter, and EXECUTE stays with it alone", async () => {
    for (const sql of [
      `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES ('${"a".repeat(64)}', 't_rule', now(), 1, now() + interval '1 hour')`,
      "UPDATE request_gate_buckets SET hits = 99",
      "TRUNCATE request_gate_buckets",
    ]) {
      await expect(asRole(PURGE, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    for (const role of [INTAKE, MAIL, COUNT]) {
      await expect(asRole(role, (c) => c.query("SELECT * FROM purge_expired(true, now())")), role).rejects.toThrow(/permission denied for function purge_expired/);
    }
  });

  it("purge_expired stays SECURITY INVOKER with a pinned search_path", async () => {
    const { rows } = await pool.query("SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'purge_expired' AND pronamespace = $1::regnamespace", [SCHEMA]);
    expect(rows).toEqual([{ prosecdef: false, proconfig: ["search_path=pg_catalog, pg_temp"] }]);
  });
});

describe("0010 fails closed and re-applies — WEB-059 P2r2", () => {
  it("is safe to apply twice, and leaves only the founder's admin-only membership behind (taken and given back in-transaction)", async () => {
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
    await run("0010_purge_request_gate.sql");
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
    await run("0010_purge_request_gate.sql");
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
    await seed();
    await seedGate();
    expect(await viewCounts()).toEqual(await dry());
  });

  it("a failed run leaves no membership behind (the grant is rolled back with the run), at every failing stage", async () => {
    // fails in the early checks, before the membership is taken
    await expect(run("0010_purge_request_gate.sql", { viewOwner: null })).rejects.toThrow(/must be set/);
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
    // fails in the postflight, AFTER the membership was taken and the views were built
    await admin.query(`GRANT INSERT ON ${SCHEMA}.lead_consents TO ${VIEW_OWNER}`);
    try {
      await expect(run("0010_purge_request_gate.sql")).rejects.toThrow(/view owner holds more than SELECT on the six tables: lead_consents/);
    } finally {
      await admin.query(`REVOKE INSERT ON ${SCHEMA}.lead_consents FROM ${VIEW_OWNER}`);
    }
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
    // and the failed run changed nothing: the view still answers with seven rows
    expect(Object.keys(await viewCounts()).sort()).toEqual(TARGETS);
  });

  it("refuses a run that lacks the intake or mail role setting instead of silently skipping their check (D-3)", async () => {
    for (const name of ["intake_role", "mail_role"]) {
      const settings = SETTINGS().replace(new RegExp(`SELECT set_config\\('yulalab\\.${name}'[^;]*;`), "");
      expect(settings).not.toContain(`'yulalab.${name}'`);
      const sql = `BEGIN;\n${settings}\n${read("../db/migrations/0010_purge_request_gate.sql")}\nCOMMIT;`;
      await expect(ownerLogin.query(sql)).rejects.toThrow(/yulalab\.intake_role and yulalab\.mail_role must be set/);
      await ownerLogin.query("ROLLBACK").catch(() => undefined);
    }
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
  });

  it("refuses missing settings and the same role twice", async () => {
    await expect(run("0010_purge_request_gate.sql", { count: null })).rejects.toThrow(/must be set/);
    await expect(run("0010_purge_request_gate.sql", { count: PURGE })).rejects.toThrow(/four different roles/);
  });

  it("refuses without the admin option (the migration role could not take the membership)", async () => {
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
    try {
      await expect(run("0010_purge_request_gate.sql")).rejects.toThrow(/permission denied to grant role/);
    } finally {
      await adminOnly();
    }
  });

  it("refuses a membership that inherits (the migration role would read the tables again), and leaves a founder-made SET membership alone", async () => {
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
    await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH INHERIT TRUE, SET TRUE`);
    try {
      await expect(run("0010_purge_request_gate.sql")).rejects.toThrow(/must not inherit the view owner/);
    } finally {
      await adminOnly();
    }
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
    await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH INHERIT FALSE, SET TRUE`);
    try {
      await run("0010_purge_request_gate.sql"); // already allowed to SET: used as it is, not taken, not revoked
      expect(await memberships()).toEqual([expect.objectContaining({ member: OWNER, inherit_option: false, set_option: true })]);
    } finally {
      await adminOnly();
    }
  });

  it("refuses a count role that can create temporary tables (PUBLIC's database-wide right)", async () => {
    await admin.query(`GRANT TEMPORARY ON DATABASE ${DB} TO PUBLIC`);
    try {
      await expect(run("0010_purge_request_gate.sql")).rejects.toThrow(/the count role can create temporary tables: REVOKE TEMPORARY/);
    } finally {
      await admin.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
    }
    expect(await memberships()).toEqual([expect.objectContaining(ADMIN_ONLY_ROW)]);
    await run("0010_purge_request_gate.sql");
  });

  it("refuses a count role with extra rights, and a function the count role could run", async () => {
    await admin.query(`GRANT SELECT ON ${SCHEMA}.request_gate_salts TO ${COUNT}`);
    try {
      await expect(run("0010_purge_request_gate.sql")).rejects.toThrow(/the count role holds a privilege on: .*request_gate_salts/);
    } finally {
      await admin.query(`REVOKE SELECT ON ${SCHEMA}.request_gate_salts FROM ${COUNT}`);
    }
    await ownerLogin.query(`CREATE FUNCTION ${SCHEMA}.t_prg_later() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
    try {
      await expect(run("0010_purge_request_gate.sql")).rejects.toThrow(/the count role can execute: t_prg_later/);
    } finally {
      await ownerLogin.query(`DROP FUNCTION ${SCHEMA}.t_prg_later()`);
    }
  });
});
