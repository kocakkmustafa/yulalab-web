import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
} from "@/server/data-request-token";
import {
  VERIFIED_OPEN_REQUEST_MAX_DAYS,
  completeDataRequest,
  createDataRequest,
  DATA_REQUEST_GLOBAL_WINDOW_LIMIT,
  DataRequestCapacityError,
  type DataRequestInput,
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
const COMPLETION_ENV = {
  DATA_REQUEST_COMPLETION_SECRET: CREDENTIAL,
  DATA_REQUEST_COMPLETION_EXPIRES_AT: new Date(Date.now() + DAY).toISOString(),
};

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
  await applyMailDrainMigrations(ownerLogin, MAIL); // the purge helpers read the send marker (0015)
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
async function mkRequest(state: "pending" | "verified" | "expired", completed: boolean, withOutbox = true, ageDays = 40) {
  const id = randomUUID();
  const created = new Date(Date.now() - ageDays * DAY);
  await pool.query(
    `INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash,
       verification_token_key_id, verification_sent_at, verification_expires_at, verification_queue_expires_at,
       purge_at, created_at, completed_at)
     VALUES ($1, $2, 'access', $3, $4, 'k1', $5, $6, $7, $8, $9, $10)`,
    [
      id, `${id.slice(0, 8)}@example.test`, state, state === "pending" ? "b".repeat(64) : null,
      new Date(created.getTime() + 1000), new Date(created.getTime() + DAY), new Date(created.getTime() + 30 * DAY),
      new Date(created.getTime() + 30 * DAY), created, completed ? new Date(created.getTime() + 2 * DAY) : null,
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
        if (sql.startsWith("SELECT verify_data_request(")) throw Object.assign(new Error("no such function"), { code: "42883" }); // before 0023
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
  const env = COMPLETION_ENV;
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  });

  it("refuses a wrong, empty or unconfigured credential and writes nothing", async () => {
    const id = await mkRequest("verified", false, false);
    const now = new Date();
    for (const [credential, e] of [["wrong", env], ["", env], [CREDENTIAL, {}], ["", {}]] as const) {
      await expect(completeDataRequest(pool, { requestId: id, assignedTo: "staff-1", product: null, credential }, { now, env: e }))
        .rejects.toBeInstanceOf(DataRequestUnauthorizedError);
    }
    const row = await pool.query("SELECT completed_at, assigned_to FROM data_requests WHERE id = $1", [id]);
    expect(row.rows[0]).toEqual({ completed_at: null, assigned_to: null });
  });

  it("an authorised call writes completed_at and assigned_to once; a pending request is not completed", async () => {
    const id = await mkRequest("verified", false, false);
    const pending = await mkRequest("pending", false, false);
    const now = new Date();
    expect(await completeDataRequest(pool, { requestId: id, assignedTo: "staff-1", product: null, credential: CREDENTIAL }, { now, env })).toBe(true);
    const row = await pool.query("SELECT completed_at, assigned_to FROM data_requests WHERE id = $1", [id]);
    expect(row.rows[0].assigned_to).toBe("staff-1");
    expect(row.rows[0].completed_at.getTime()).toBe(now.getTime());
    expect(await completeDataRequest(pool, { requestId: id, assignedTo: "staff-2", product: null, credential: CREDENTIAL }, { now: new Date(), env })).toBe(false);
    expect((await pool.query("SELECT assigned_to FROM data_requests WHERE id = $1", [id])).rows[0].assigned_to).toBe("staff-1");
    expect(await completeDataRequest(pool, { requestId: pending, assignedTo: "staff-1", product: null, credential: CREDENTIAL }, { now, env })).toBe(false);
    await expect(completeDataRequest(pool, { requestId: id, assignedTo: "a@b.co", product: null, credential: CREDENTIAL }, { now, env })).rejects.toBeInstanceOf(RangeError);
  });
});

/** A pending request whose verification link is live, plus its token. */
async function pendingWithLiveToken() {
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

describe("WEB-206: the retention ceiling of an open verified request (0013 and the TypeScript helpers)", () => {
  const ceiling = VERIFIED_OPEN_REQUEST_MAX_DAYS;
  const inside = ceiling - 1;
  const past = ceiling + 1;
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  });

  it("the TypeScript constant is 90 and equals the number in 0013 (one line each)", () => {
    expect(ceiling).toBe(90);
    const match = /open_request_max_days int := (\d+);/.exec(read("../db/migrations/0013_open_request_ceiling.sql"));
    expect(match?.[1]).toBe(String(ceiling));
  });

  it("the TypeScript helpers delete an open verified request past the ceiling and keep one inside it", async () => {
    const keep = await mkRequest("verified", false, true, inside);
    const keepOrphan = await mkRequest("verified", false, false, inside);
    const gone = await mkRequest("verified", false, true, past);
    const goneOrphan = await mkRequest("verified", false, false, past);
    const residue = await purgeDataRequestResidue(pool, new Date());
    expect(residue.deleted).toBe(2);
    expect(await exists(keep)).toBe(true);
    expect(await outboxOf(keep)).toBe(1);
    expect(await exists(keepOrphan)).toBe(true);
    expect(await exists(gone)).toBe(false);
    expect(await outboxOf(gone)).toBe(0);
    expect(await exists(goneOrphan)).toBe(false);

    const orphanInside = await mkRequest("verified", false, false, inside);
    const orphanPast = await mkRequest("verified", false, false, past);
    await purgeExpiredVerifications(pool, new Date());
    expect(await exists(orphanInside)).toBe(true);
    expect(await exists(orphanPast)).toBe(false);
  });

  it("0013 applies twice, then purge_expired and the counting view delete past the ceiling only; dry = real = view", async () => {
    await adminOnly();
    await run("0013_open_request_ceiling.sql");
    await run("0013_open_request_ceiling.sql");
    const marker = await pool.query("SELECT obj_description('purge_expired(boolean, timestamptz)'::regprocedure, 'pg_proc') AS c");
    expect(marker.rows[0].c).toBe("yulalab:migration=0013:purge-expired-open-request-ceiling");
    const keep = await mkRequest("verified", false, true, inside);
    const gone = await mkRequest("verified", false, true, past);
    const view = await pool.query("SELECT target, affected::int FROM purge_pending_counts WHERE target = 'data_requests_deleted'");
    const dry = Object.fromEntries((await pool.query("SELECT target, affected::int FROM purge_expired(true)")).rows.map((r) => [r.target, r.affected]));
    expect(dry.data_requests_deleted).toBe(1);
    expect(view.rows[0].affected).toBe(1);
    const real = Object.fromEntries((await pool.query("SELECT target, affected::int FROM purge_expired(false)")).rows.map((r) => [r.target, r.affected]));
    expect(real.data_requests_deleted).toBe(1);
    expect(await exists(keep)).toBe(true);
    expect(await exists(gone)).toBe(false);
    expect(await outboxOf(gone)).toBe(0);
    // seen from ten days later the kept one is past the ceiling too, and the dry run says so
    const later = new Date(Date.now() + 10 * DAY);
    const dryLater = await pool.query("SELECT affected::int FROM purge_expired(true, $1) WHERE target = 'data_requests_deleted'", [later]);
    expect(dryLater.rows[0].affected).toBe(1);
  });
});

describe("WEB-206: the staff notice and the completion under the intake role and row-level security", () => {
  let intake: Pool;
  let mail: Pool;
  beforeAll(() => {
    intake = tolerant(new Pool({ connectionString: dbUrl(SCHEMA, INTAKE), max: 2 }));
    mail = tolerant(new Pool({ connectionString: dbUrl(SCHEMA, MAIL), max: 1 }));
  });
  afterAll(async () => {
    await intake?.end();
    await mail?.end();
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  });

  it("the intake role is a plain login and both tables are under forced row-level security", async () => {
    const who = await intake.query("SELECT current_user AS u, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user");
    expect(who.rows[0]).toEqual({ u: INTAKE, rolsuper: false, rolbypassrls: false });
    const rls = await admin.query(
      "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ANY(ARRAY[$1::regclass, $2::regclass]) ORDER BY relname",
      [`${SCHEMA}.data_requests`, `${SCHEMA}.event_outbox`],
    );
    expect(rls.rows).toEqual([
      { relname: "data_requests", relrowsecurity: true, relforcerowsecurity: true },
      { relname: "event_outbox", relrowsecurity: true, relforcerowsecurity: true },
    ]);
  });

  it("verification as the intake role writes exactly one staff notice, with no address in it", async () => {
    const { id, token } = await pendingWithLiveToken();
    expect(await verifyDataRequest(intake, token, { now: new Date() })).toEqual({ verified: true });
    const rows = await pool.query("SELECT payload_json, aggregate_id FROM event_outbox WHERE event_type = $1", [STAFF_NOTICE_EVENT]);
    expect(rows.rows).toEqual([{ payload_json: {}, aggregate_id: id }]);
    expect(await verifyDataRequest(intake, token, { now: new Date() })).toEqual({ verified: false });
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE event_type = $1", [STAFF_NOTICE_EVENT])).rowCount).toBe(1);
  });

  it("the mail role cannot write the notice (negative control: the row above comes from the intake grant)", async () => {
    const { id } = await pendingWithLiveToken();
    await expect(
      mail.query("INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ($1, $2, '{}')", [STAFF_NOTICE_EVENT, id]),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("completion as the intake role writes completed_at and assigned_to under RLS", async () => {
    const id = await mkRequest("verified", false, false);
    const now = new Date();
    expect(await completeDataRequest(intake, { requestId: id, assignedTo: "staff-1", product: null, credential: CREDENTIAL }, { now, env: COMPLETION_ENV })).toBe(true);
    const row = await pool.query("SELECT assigned_to FROM data_requests WHERE id = $1", [id]);
    expect(row.rows[0].assigned_to).toBe("staff-1");
  });

  it("the fallback to the old schema leaves one structured warning and no secret", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const calls: string[] = [];
      const fake = {
        query: async (sql: string) => {
          if (sql.startsWith("SELECT verify_data_request(")) throw Object.assign(new Error("no such function"), { code: "42883" }); // before 0023
          calls.push(sql);
          if (calls.length === 1) throw Object.assign(new Error("check"), { code: "23514" });
          return { rowCount: 1, rows: [{ id: "x" }] };
        },
      };
      const token = "a".repeat(64);
      expect(await verifyDataRequest(fake as never, token, { now: new Date() })).toEqual({ verified: true });
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(JSON.parse(line)).toMatchObject({ event: "data_request_staff_notice_skipped", code: "23514" });
      expect(line).not.toContain(token);
      expect(line).not.toContain(hashToken(token));
    } finally {
      warn.mockRestore();
    }
  });
});

describe("YL-064: POST /api/data-request/complete against the real tables, as the intake role", () => {
  const HOUR = 60 * 60 * 1000;
  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
  type Body = { requestId: string; assignedTo?: string; product?: string | null };
  type Answer = { status: number; json: unknown };
  type Route = (body: Body, credential?: string | null) => Promise<Answer>;
  const closers: Array<() => Promise<void>> = [];
  let logged: unknown[][];

  /** A fresh copy of the route with its own pool: two of them are two server instances. */
  async function instance(): Promise<Route> {
    vi.resetModules();
    const { resetPool } = await import("@/server/db");
    const { POST } = await import("@/app/api/data-request/complete/route");
    closers.push(() => resetPool("intake"));
    return async ({ requestId, assignedTo = "staff-1", product = null }, credential = CREDENTIAL) => {
      const res = await POST(new Request("https://yulalab.com/api/data-request/complete", {
        method: "POST",
        headers: credential === null ? {} : { authorization: `Bearer ${credential}` },
        body: JSON.stringify({ requestId, assignedTo, product }),
      }));
      return { status: res.status, json: await res.json() };
    };
  }
  async function open(product: string | null = null) {
    const id = await mkRequest("verified", false);
    await pool.query("UPDATE data_requests SET product = $2 WHERE id = $1", [id, product]);
    return id;
  }
  const snapshot = async () => ({
    requests: (await pool.query("SELECT * FROM data_requests ORDER BY id")).rows,
    outbox: (await pool.query("SELECT * FROM event_outbox ORDER BY id")).rows,
  });
  /** Waits until `count` statements of the intake role are blocked on a row lock. */
  const blocked = (count: number) => vi.waitFor(async () => {
    const waiting = await admin.query(
      "SELECT pid FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", [INTAKE]);
    expect(waiting.rowCount).toBe(count);
    return waiting.rows.map((row) => row.pid as number);
  }, { timeout: 5000, interval: 20 });
  /** Holds the row lock of one request while `during` runs, then lets it go. */
  async function holding(id: string, during: () => Promise<void>) {
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM data_requests WHERE id = $1 FOR UPDATE", [id]);
      await during();
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  }

  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
    vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", dbUrl(SCHEMA, INTAKE));
    vi.stubEnv("YULA_MAIL_DATABASE_URL", "");
    vi.stubEnv("YULA_PURGE_DATABASE_URL", "");
    vi.stubEnv("DATA_REQUEST_COMPLETION_SECRET", CREDENTIAL);
    vi.stubEnv("DATA_REQUEST_COMPLETION_EXPIRES_AT", inHours(1));
    logged = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args); });
    }
  });
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("closes exactly the named open record and changes only its two completion columns", async () => {
    const id = await open("lifeos");
    for (const other of ["lifeos", "motion", null]) await open(other);
    const before = await snapshot();
    expect(await (await instance())({ requestId: id, product: "lifeos" })).toEqual({ status: 200, json: { completed: true } });
    const after = await snapshot();
    expect(after.outbox).toEqual(before.outbox);
    expect(after.requests).toEqual(before.requests.map((row) =>
      row.id === id ? { ...row, completed_at: expect.any(Date), assigned_to: "staff-1" } : row));
    expect(logged).toEqual([]);
  });

  it("without a valid permission every record looks the same: 401, one body, no write, no log line", async () => {
    const ids = [
      await open(), await mkRequest("verified", true), await mkRequest("pending", false),
      await mkRequest("expired", false), randomUUID(),
    ];
    const before = await snapshot();
    const post = await instance();
    for (const requestId of ids) {
      for (const credential of [null, "", "wrong", "x".repeat(CREDENTIAL.length), `${CREDENTIAL}x`]) {
        expect(await post({ requestId }, credential)).toEqual({ status: 401, json: { error: "unauthorized" } });
      }
    }
    expect(await snapshot()).toEqual(before);
    expect(logged).toEqual([]);
  });

  it.each([
    ["past", () => inHours(-1)],
    ["not set", () => ""],
    ["not a time", () => "never"],
    ["without a time zone", () => inHours(48).slice(0, 19)],
  ])("the right secret with an expiry that is %s is refused like a wrong one", async (_name, expiry) => {
    const id = await open();
    const before = await snapshot();
    vi.stubEnv("DATA_REQUEST_COMPLETION_EXPIRES_AT", expiry());
    expect(await (await instance())({ requestId: id })).toEqual({ status: 401, json: { error: "unauthorized" } });
    expect(await snapshot()).toEqual(before);
    expect(logged).toEqual([]);
  });

  it("the wrong product closes nothing, in every direction; the right one then does", async () => {
    const products = ["lifeos", "motion", null];
    const post = await instance();
    for (const actual of products) {
      const id = await open(actual);
      const before = await snapshot();
      for (const claimed of products.filter((product) => product !== actual)) {
        expect(await post({ requestId: id, product: claimed })).toEqual({ status: 200, json: { completed: false } });
      }
      expect(await snapshot()).toEqual(before);
      expect(await post({ requestId: id, product: actual })).toEqual({ status: 200, json: { completed: true } });
    }
  });

  it("a second use on the same record, and a pending, expired or unknown record, answer false and write nothing", async () => {
    const post = await instance();
    const id = await open();
    expect((await post({ requestId: id })).json).toEqual({ completed: true });
    const ids = [id, await mkRequest("pending", false), await mkRequest("expired", false), randomUUID()];
    const before = await snapshot();
    for (const requestId of ids) {
      expect(await post({ requestId, assignedTo: "staff-2" })).toEqual({ status: 200, json: { completed: false } });
    }
    expect(await snapshot()).toEqual(before);
  });

  it("two requests at the same moment on two instances: one closes, the other is told false", async () => {
    const id = await open();
    const first = await instance();
    const second = await instance();
    let answers: Promise<Answer[]> | undefined;
    await holding(id, async () => {
      answers = Promise.all([
        first({ requestId: id, assignedTo: "staff-1" }),
        second({ requestId: id, assignedTo: "staff-2" }),
      ]);
      await blocked(2);
    });
    const results = await answers!;
    const winner = results.findIndex((r) => (r.json as { completed?: boolean }).completed);
    expect(results[winner]).toEqual({ status: 200, json: { completed: true } });
    expect(results[1 - winner]).toEqual({ status: 200, json: { completed: false } });
    const row = await pool.query("SELECT assigned_to FROM data_requests WHERE id = $1", [id]);
    expect(row.rows[0].assigned_to).toBe(["staff-1", "staff-2"][winner]);
  });

  it("a database error after the write leaves the record open, and neither answer nor log quotes the row", async () => {
    const id = await open();
    const before = await snapshot();
    await admin.query(`CREATE FUNCTION ${SCHEMA}.yl064_fail() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'failing row contains %, %', NEW.id, NEW.email; END $$`);
    try {
      await admin.query(`CREATE TRIGGER yl064_fail AFTER UPDATE ON ${SCHEMA}.data_requests
        FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.yl064_fail()`);
      expect(await (await instance())({ requestId: id })).toEqual({ status: 503, json: { error: "temporarily_unavailable" } });
    } finally {
      await admin.query(`DROP FUNCTION ${SCHEMA}.yl064_fail() CASCADE`);
    }
    expect(await snapshot()).toEqual(before);
    expect(logged).toEqual([["data request completion failed", "error"]]);
  });

  it("a connection lost in the middle leaves the record open; the same instance can then close it", async () => {
    const id = await open();
    const before = await snapshot();
    const post = await instance();
    await holding(id, async () => {
      const answer = post({ requestId: id });
      const [pid] = await blocked(1);
      await admin.query("SELECT pg_terminate_backend($1)", [pid]);
      expect(await answer).toEqual({ status: 503, json: { error: "temporarily_unavailable" } });
    });
    expect(await snapshot()).toEqual(before);
    expect(logged).toEqual([["data request completion failed", "error"]]);
    expect(await post({ requestId: id })).toEqual({ status: 200, json: { completed: true } });
  });
});

describe("YL-064b: only an open request with the same person, kind and scope is a duplicate (intake role)", () => {
  type Scope = DataRequestInput["product"];
  const EMAIL = "same@example.test";
  const HOUR = 60 * 60 * 1000;
  let one: Pool;
  let two: Pool;
  beforeAll(() => {
    one = tolerant(new Pool({ connectionString: dbUrl(SCHEMA, INTAKE), max: 1 }));
    two = tolerant(new Pool({ connectionString: dbUrl(SCHEMA, INTAKE), max: 1 }));
  });
  afterAll(async () => {
    await one?.end();
    await two?.end();
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "k1");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-data-request-secret-32-bytes");
  });
  afterEach(() => vi.unstubAllEnvs());

  const file = (product?: Scope, over: Partial<DataRequestInput> = {}, now = new Date(), db = one) => {
    filed += 1;
    return createDataRequest(db, { email: EMAIL, requestType: "delete", ...(product ? { product } : {}), ...over }, { now });
  };
  let filed = 0;
  beforeEach(() => { filed = 0; });
  /** Stored requests and queued verification mails; they must always be equal. Every other form left its place only (YL-092). */
  const stored = async () => {
    const { rows } = await pool.query(`SELECT (SELECT count(*) FROM data_requests)::int AS requests,
      (SELECT count(*) FROM event_outbox JOIN data_requests AS r ON r.id = aggregate_id WHERE event_type = 'data_request_verification')::int AS mails,
      (SELECT count(*) FROM event_outbox WHERE payload_json = '{"repeated": true}')::int AS repeated,
      (SELECT count(*) FROM event_outbox WHERE event_type = 'data_request_verification')::int AS taken`);
    expect(rows[0].mails).toBe(rows[0].requests);
    expect([rows[0].taken, rows[0].mails + rows[0].repeated]).toEqual([filed, filed]);
    return rows[0].requests as number;
  };
  const markSent = (token: string) => pool.query(
    `UPDATE data_requests SET verification_sent_at = created_at, verification_expires_at = created_at + interval '24 hours'
      WHERE verification_token_hash = $1 RETURNING id`, [hashToken(token)]);
  /** The real path: mail sent, link used, staff closes it. */
  async function close(token: string, product: Scope) {
    const id = (await markSent(token)).rows[0].id as string;
    expect(await verifyDataRequest(one, token, { now: new Date() })).toEqual({ verified: true });
    expect(await completeDataRequest(one, { requestId: id, assignedTo: "staff-1", product: product ?? null, credential: CREDENTIAL },
      { now: new Date(), env: COMPLETION_ENV })).toBe(true);
  }

  it.each([undefined, "lifeos", "motion"] as const)("a request filed again after the first was closed is stored (%s)", async (product) => {
    const first = await file(product);
    await close(first.token, product);
    const again = await file(product);
    expect(await stored()).toBe(2);
    expect(again.token).not.toBe(first.token);
    // The new one is open, so a third is its duplicate, not the closed one's.
    expect((await file(product)).token).toBe(again.token);
    expect(await stored()).toBe(2);
  });

  it.each([
    [[undefined, "lifeos", "motion"]], [["lifeos", undefined, "motion"]], [["lifeos", "motion", undefined]],
  ] as const)("general, LifeOS and Motion are three requests in any order (%j); each again is a duplicate of itself", async (order) => {
    const tokens: string[] = [];
    for (const product of order) tokens.push((await file(product)).token);
    expect(await stored()).toBe(3);
    for (const [i, product] of order.entries()) expect((await file(product)).token).toBe(tokens[i]);
    expect(await stored()).toBe(3);
  });

  it("an open general request is found behind a newer product one", async () => {
    const start = new Date(Date.now() - 2 * HOUR);
    const general = await file(undefined, {}, start);
    await file("lifeos", {}, new Date(start.getTime() + HOUR));
    expect((await file()).token).toBe(general.token);
    expect(await stored()).toBe(2);
  });

  it.each([
    ["mail still queued", "verification_state = verification_state", 1],
    ["link sent and usable", "verification_sent_at = now(), verification_expires_at = now() + interval '1 hour'", 1],
    ["link used, not completed", "verification_state = 'verified', verification_token_hash = NULL, verification_sent_at = now() - interval '2 hours', verification_expires_at = now() - interval '1 hour'", 1],
    ["link run out, not swept yet", "verification_sent_at = now() - interval '2 hours', verification_expires_at = now() - interval '1 hour'", 2],
    ["expired", "verification_state = 'expired', verification_token_hash = NULL", 2],
  ])("earlier request in state: %s", async (_name, change, expected) => {
    await file();
    await pool.query(`UPDATE data_requests SET ${change}`);
    await file();
    expect(await stored()).toBe(expected);
  });

  it("one address gets at most 5 requests with one mail each stored in 24 h; only a closure by staff frees one more", async () => {
    const start = Date.now();
    const all: Array<[Scope, Partial<DataRequestInput>]> = [
      [undefined, {}], ["lifeos", {}], ["motion", {}], [undefined, { requestType: "access" }], [undefined, { requestType: "correct" }],
    ];
    const tokens: string[] = [];
    for (const [product, over] of all) tokens.push((await file(product, over)).token);
    const again = async () => {
      for (const email of [EMAIL, "  SAME@Example.TEST "]) {
        for (const locale of ["tr", "en"] as const) {
          for (const [product, over] of all) await file(product, { ...over, email, locale }, new Date(start + filed * 1000));
        }
      }
    };
    await again();
    expect(await stored()).toBe(5);
    await close(tokens[0], undefined);
    await again();
    expect(await stored()).toBe(6);
  });

  it("closed requests still count toward the hourly limit", async () => {
    await pool.query(
      `INSERT INTO data_requests (id, email, request_type, verification_state, created_at, completed_at)
       SELECT gen_random_uuid(), $1, 'delete', 'verified', now(), now() FROM generate_series(1, $2)`,
      [EMAIL, DATA_REQUEST_GLOBAL_WINDOW_LIMIT]);
    await expect(file(undefined, {}, new Date(Date.now() + 1000))).rejects.toBeInstanceOf(DataRequestCapacityError);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_GLOBAL_WINDOW_LIMIT);
  });

  it("two at the same moment on two instances: one row after a closure, two rows for two scopes", async () => {
    await close((await file()).token, undefined);
    const holder = await pool.connect();
    const together = async (...calls: Array<() => Promise<{ token: string }>>) => {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('yulalab:mail-admission:global', 0))");
      const running = Promise.all(calls.map((call) => call()));
      try {
        await vi.waitFor(async () => expect((await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND wait_event = 'advisory'", [INTAKE])).rowCount).toBe(calls.length),
        { timeout: 5000, interval: 20 });
      } finally {
        await holder.query("COMMIT");
      }
      return running;
    };
    try {
      const [a, b] = await together(() => file(), () => file(undefined, {}, new Date(), two));
      expect(a.token).toBe(b.token);
      expect(await stored()).toBe(2);
      await together(() => file("lifeos"), () => file("motion", {}, new Date(), two));
      expect(await stored()).toBe(4);
    } finally {
      holder.release();
    }
  });
});
