import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { testDatabaseUrl } from "./helpers/attribution-db";
import {
  completeDataRequest,
  DataRequestUnauthorizedError,
  hashToken,
  purgeDataRequestResidue,
  purgeExpiredVerifications,
  STAFF_NOTICE_EVENT,
  verifyDataRequest,
} from "@/server/data-requests";

/**
 * WEB-064: migration 0012. A verified request that is not completed (completed_at IS NULL) is never deleted
 * by the purge (SQL function, counting view and the two TypeScript helpers the route uses), a completed or
 * unverified one is; a verified request queues exactly one staff notice; completion is a server function that
 * refuses an unauthorised caller. Real local PostgreSQL, tables owned by a non-superuser (RLS really applies).
 */
const SCHEMA = "t_lc";
const OWNER = "t_lc_owner";
const VIEW_OWNER = "t_lc_viewowner";
const INTAKE = "t_lc_intake";
const MAIL = "t_lc_mail";
const PURGE = "t_lc_purge";
const COUNT = "t_lc_count";
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT];
const DAY = 24 * 60 * 60 * 1000;
const DB = "t_lc_db";
const CREDENTIAL = "test-completion-credential-not-real";

let root: Pool;
let admin: Pool;
let pool: Pool;
let ownerLogin: Pool;
let closing = false;
const tolerant = (p: Pool): Pool => tolerateServerTermination(p, () => closing);

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const stripTx = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const dbUrl = (schema: string, user?: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.pathname = `/${DB}`;
  if (user) url.username = user;
  return url.toString();
};
const SETTINGS = () => `SELECT set_config('search_path', '${SCHEMA}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL}', true);
    SELECT set_config('yulalab.purge_role', '${PURGE}', true);
    SELECT set_config('yulalab.count_role', '${COUNT}', true);
    SELECT set_config('yulalab.view_owner_role', '${VIEW_OWNER}', true);`;
const adminOnly = async () => {
  await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
};
async function run(file: string) {
  try {
    return await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${read(`../db/migrations/${file}`)}\nCOMMIT;`);
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
  }
}
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);

beforeAll(async () => {
  root = tolerant(new Pool({ connectionString: testDatabaseUrl("public"), max: 1 }));
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles().catch(() => undefined);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
  await root.query(`CREATE ROLE ${OWNER} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await root.query(`CREATE ROLE ${VIEW_OWNER} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  for (const role of [INTAKE, MAIL, PURGE, COUNT]) {
    await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);
  admin = tolerant(new Pool({ connectionString: dbUrl("public"), max: 2 }));
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
  pool = tolerant(new Pool({ connectionString: dbUrl(SCHEMA), max: 4 }));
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
  ownerLogin = tolerant(new Pool({ connectionString: dbUrl(SCHEMA, OWNER), max: 1 }));
  await ownerLogin.query(`BEGIN;\n${SETTINGS()}\n${stripTx(read("../db/migrations/0007_purge_expired_function.sql"))}\nCOMMIT;`);
  await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  try {
    await run("0008_purge_count_view.sql");
  } finally {
    await admin.query(`REVOKE ${VIEW_OWNER} FROM ${OWNER}`);
  }
  await ownerLogin.query(`BEGIN;
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', true);
    ${SETTINGS()}
    ${read("../db/migrations/0009_request_gate.sql")}
    COMMIT;`);
  await adminOnly();
  await run("0010_purge_request_gate.sql");
  await ownerLogin.query(`SELECT set_config('search_path', '${SCHEMA}', false)`);
  await ownerLogin.query(read("../db/migrations/0011_data_request_product.sql"));
});

afterAll(async () => {
  await ownerLogin?.end();
  await pool?.end();
  await admin?.end();
  closing = true;
  await root?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root?.end();
});

/** Past-due request: created 40 days ago, purge_at 10 days ago. */
async function mkRequest(state: "pending" | "verified" | "expired", completed: boolean, withOutbox = true) {
  const id = randomUUID();
  const created = new Date(Date.now() - 40 * DAY);
  await pool.query(
    `INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash,
       verification_token_key_id, verification_sent_at, verification_expires_at, verification_queue_expires_at,
       purge_at, created_at, completed_at)
     VALUES ($1, $2, 'access', $3, $4, 'k1', $5, $6, $7, $8, $9, $10)`,
    [
      id, `${id.slice(0, 8)}@example.test`, state, state === "pending" ? "b".repeat(64) : null,
      new Date(created.getTime() + 1000), new Date(created.getTime() + DAY), new Date(created.getTime() + 30 * DAY),
      new Date(Date.now() - 10 * DAY), created, completed ? new Date(created.getTime() + 2 * DAY) : null,
    ],
  );
  if (withOutbox) {
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
       VALUES ('data_request_verification', $1, '{}'::jsonb, $2, $3)`,
      [id, created, new Date(Date.now() + 5 * DAY)],
    );
  }
  return id;
}
const exists = async (id: string) => (await pool.query("SELECT 1 FROM data_requests WHERE id = $1", [id])).rowCount === 1;
const outboxOf = async (id: string) =>
  (await pool.query("SELECT 1 FROM event_outbox WHERE aggregate_id = $1 AND event_type = 'data_request_verification'", [id])).rowCount;

describe("0012 forward application", () => {
  it("applies on 0001-0011, adds assigned_to, is safe to re-run, and deletes nothing", async () => {
    const open = await (async () => {
      await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
      return mkRequest("verified", false);
    })();
    await adminOnly();
    await run("0012_data_request_lifecycle.sql");
    await run("0012_data_request_lifecycle.sql");
    expect(await exists(open)).toBe(true);
    expect(await outboxOf(open)).toBe(1);
    const col = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'data_requests' AND column_name = 'assigned_to'",
      [SCHEMA],
    );
    expect(col.rowCount).toBe(1);
    const grants = await pool.query(
      `SELECT has_column_privilege('${MAIL}', '${SCHEMA}.data_requests', 'assigned_to', 'UPDATE') AS mail,
              has_column_privilege('${INTAKE}', '${SCHEMA}.data_requests', 'assigned_to', 'UPDATE') AS intake`,
    );
    expect(grants.rows[0]).toEqual({ mail: false, intake: true });
    // no membership left over
    const members = await admin.query(`SELECT set_option FROM pg_auth_members WHERE roleid = '${VIEW_OWNER}'::regrole`);
    expect(members.rows).toEqual([{ set_option: false }]);
  });

  it("refuses an assigned_to that looks like an address or a name", async () => {
    const id = await mkRequest("verified", false, false);
    await expect(pool.query("UPDATE data_requests SET assigned_to = 'a@b.co' WHERE id = $1", [id])).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query("UPDATE data_requests SET assigned_to = 'Ada Lovelace' WHERE id = $1", [id])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("the purge keeps an open verified request", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  });

  it("purge_expired (dry run, real run, counting view): open stays, completed and unverified go; dry = real", async () => {
    const open = await mkRequest("verified", false);
    const done = await mkRequest("verified", true);
    const pending = await mkRequest("pending", false);
    const expired = await mkRequest("expired", false);

    const view = await pool.query("SELECT target, affected::int FROM purge_pending_counts WHERE target IN ('data_requests_deleted', 'event_outbox')");
    const viewCounts = Object.fromEntries(view.rows.map((r) => [r.target, r.affected]));
    const dry = Object.fromEntries((await pool.query("SELECT target, affected::int FROM purge_expired(true)")).rows.map((r) => [r.target, r.affected]));
    expect(dry.data_requests_deleted).toBe(3);
    expect(viewCounts.data_requests_deleted).toBe(3);

    const real = Object.fromEntries((await pool.query("SELECT target, affected::int FROM purge_expired(false)")).rows.map((r) => [r.target, r.affected]));
    expect(real.data_requests_deleted).toBe(3);
    expect(await exists(open)).toBe(true);
    // (its verification outbox row falls to the outbox's own purge_at, set by the trigger to created_at + 30 days)
    for (const id of [done, pending, expired]) expect(await exists(id)).toBe(false);
    for (const id of [done, pending, expired]) expect(await outboxOf(id)).toBe(0);
    // idempotent: a second run touches nothing more
    const again = Object.fromEntries((await pool.query("SELECT target, affected::int FROM purge_expired(false)")).rows.map((r) => [r.target, r.affected]));
    expect(again.data_requests_deleted).toBe(0);
    expect(await exists(open)).toBe(true);

    // once completed it is deleted by the next run
    await pool.query("UPDATE data_requests SET completed_at = created_at + interval '1 day' WHERE id = $1", [open]);
    await pool.query("SELECT * FROM purge_expired(false)");
    expect(await exists(open)).toBe(false);
  });

  it("the /api/purge helpers (purgeDataRequestResidue, purgeExpiredVerifications) keep it too", async () => {
    const open = await mkRequest("verified", false);
    const done = await mkRequest("verified", true);
    const orphanOpen = await mkRequest("verified", false, false);
    const orphanDone = await mkRequest("verified", true, false);
    const residue = await purgeDataRequestResidue(pool, new Date());
    expect(residue.deleted).toBe(2);
    expect(await exists(open)).toBe(true);
    expect(await outboxOf(open)).toBe(1);
    expect(await exists(orphanOpen)).toBe(true);
    expect(await exists(done)).toBe(false);
    expect(await exists(orphanDone)).toBe(false);

    await purgeExpiredVerifications(pool, new Date());
    expect(await exists(orphanOpen)).toBe(true);
    await pool.query("UPDATE data_requests SET completed_at = created_at + interval '1 day' WHERE id = $1", [orphanOpen]);
    await purgeExpiredVerifications(pool, new Date());
    expect(await exists(orphanOpen)).toBe(false);
  });
});

describe("verification queues one staff notice", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  });

  async function pendingWithToken() {
    const token = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    const id = randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at)
       VALUES ($1, $2, 'delete', 'pending', $3, 'k1', $4, $5, $6, $7, $8)`,
      [id, `${id.slice(0, 8)}@example.test`, hashToken(token), new Date(now.getTime() - 1000), new Date(now.getTime() + DAY),
       new Date(now.getTime() + 30 * DAY), new Date(now.getTime() + 30 * DAY), new Date(now.getTime() - 2000)],
    );
    return { id, token };
  }

  it("first verification queues exactly one notice; a replay verifies nothing and queues nothing", async () => {
    const { id, token } = await pendingWithToken();
    expect(await verifyDataRequest(pool, token, { now: new Date() })).toEqual({ verified: true });
    expect(await verifyDataRequest(pool, token, { now: new Date() })).toEqual({ verified: false });
    const rows = await pool.query("SELECT payload_json FROM event_outbox WHERE aggregate_id = $1 AND event_type = $2", [id, STAFF_NOTICE_EVENT]);
    expect(rows.rows).toEqual([{ payload_json: {} }]);
    await expect(
      pool.query("INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at) VALUES ($1, $2, '{}', now(), now() + interval '1 day')", [STAFF_NOTICE_EVENT, id]),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("an unknown token queues nothing", async () => {
    await pendingWithToken();
    expect(await verifyDataRequest(pool, "f".repeat(64), { now: new Date() })).toEqual({ verified: false });
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE event_type = $1", [STAFF_NOTICE_EVENT])).rowCount).toBe(0);
  });

  it("before 0012 (CHECK refuses the type, 23514) verification still works", async () => {
    const calls: string[] = [];
    const fake = {
      query: async (sql: string) => {
        calls.push(sql);
        if (calls.length === 1) throw Object.assign(new Error("check"), { code: "23514" });
        return { rowCount: 1, rows: [{ id: "x" }] };
      },
    };
    expect(await verifyDataRequest(fake as never, "a".repeat(64), { now: new Date() })).toEqual({ verified: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toContain("event_outbox");
  });
});

describe("completeDataRequest", () => {
  const env = { DATA_REQUEST_COMPLETION_SECRET: CREDENTIAL };
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  });

  it("refuses a wrong, empty or unconfigured credential and writes nothing", async () => {
    const id = await mkRequest("verified", false, false);
    const now = new Date();
    for (const [credential, e] of [["wrong", env], ["", env], [CREDENTIAL, {}], ["", {}]] as const) {
      await expect(completeDataRequest(pool, { requestId: id, assignedTo: "staff-1", credential }, { now, env: e }))
        .rejects.toBeInstanceOf(DataRequestUnauthorizedError);
    }
    const row = await pool.query("SELECT completed_at, assigned_to FROM data_requests WHERE id = $1", [id]);
    expect(row.rows[0]).toEqual({ completed_at: null, assigned_to: null });
  });

  it("an authorised call writes completed_at and assigned_to once; a pending request is not completed", async () => {
    const id = await mkRequest("verified", false, false);
    const pending = await mkRequest("pending", false, false);
    const now = new Date();
    expect(await completeDataRequest(pool, { requestId: id, assignedTo: "staff-1", credential: CREDENTIAL }, { now, env })).toBe(true);
    const row = await pool.query("SELECT completed_at, assigned_to FROM data_requests WHERE id = $1", [id]);
    expect(row.rows[0].assigned_to).toBe("staff-1");
    expect(row.rows[0].completed_at.getTime()).toBe(now.getTime());
    expect(await completeDataRequest(pool, { requestId: id, assignedTo: "staff-2", credential: CREDENTIAL }, { now: new Date(), env })).toBe(false);
    expect((await pool.query("SELECT assigned_to FROM data_requests WHERE id = $1", [id])).rows[0].assigned_to).toBe("staff-1");
    expect(await completeDataRequest(pool, { requestId: pending, assignedTo: "staff-1", credential: CREDENTIAL }, { now, env })).toBe(false);
    await expect(completeDataRequest(pool, { requestId: id, assignedTo: "a@b.co", credential: CREDENTIAL }, { now, env })).rejects.toBeInstanceOf(RangeError);
  });
});
