import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { recordAttribution } from "@/server/attribution";

/**
 * WEB-108: db/migrations/0008 purge_pending_counts is the counting-only path of the retention purge.
 * Real local PostgreSQL. The tables are created and owned by a NON-superuser (so FORCE ROW LEVEL SECURITY
 * really applies to the view owner), the counting role is a dedicated role with SELECT on the view only.
 * Proven here: the view equals purge_expired(dry_run) at the present clock on every data state; the counting
 * role is refused DELETE, UPDATE, INSERT, TRUNCATE, EXECUTE and every table read; the migration fails closed
 * on a weak role and is safe to re-apply.
 */
const SCHEMA = "t_pcv";
const OWNER_ROLE = "t_pcv_owner";
const INTAKE_ROLE = "t_pcv_intake";
const MAIL_ROLE = "t_pcv_mail";
const PURGE_ROLE = "t_pcv_purge";
const COUNT_ROLE = "t_pcv_count";
const BYPASS_ROLE = "t_pcv_bypass";
const MEMBER_ROLE = "t_pcv_member";
const SECRET = "test-secret-not-a-real-one";
const DAY = 24 * 60 * 60 * 1000;
const ROLES = [OWNER_ROLE, INTAKE_ROLE, MAIL_ROLE, PURGE_ROLE, COUNT_ROLE, BYPASS_ROLE, MEMBER_ROLE];

let admin: Pool;
let pool: Pool;

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const stripTx = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

/** Runs 0008 in its own transaction as the table owner, like db/operations/apply-0008-purge-count-view.sql. */
function applyCountView(countRole: string | null, purgeRole: string | null = PURGE_ROLE): string {
  return `BEGIN;
    SET LOCAL ROLE ${OWNER_ROLE};
    SELECT set_config('search_path', '${SCHEMA}', true);
    ${countRole === null ? "" : `SELECT set_config('yulalab.count_role', '${countRole}', true);`}
    ${purgeRole === null ? "" : `SELECT set_config('yulalab.purge_role', '${purgeRole}', true);`}
    ${read("../db/migrations/0008_purge_count_view.sql")}
    COMMIT;`;
}

async function dropRoles() {
  await admin.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);
}

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl("public"), max: 2 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await dropRoles().catch(() => undefined);
  await dropRoles();
  await admin.query(`CREATE ROLE ${OWNER_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  for (const role of [INTAKE_ROLE, MAIL_ROLE, PURGE_ROLE, COUNT_ROLE, MEMBER_ROLE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await admin.query(`CREATE ROLE ${BYPASS_ROLE} LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER_ROLE}`);
  pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 4 });
  const base = ["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]
    .map((f) => read(`../db/migrations/${f}`)).join("\n");
  await pool.query(`BEGIN;
    SET LOCAL ROLE ${OWNER_ROLE};
    SET LOCAL search_path = ${SCHEMA};
    ${base}
    SELECT set_config('yulalab.runtime_role', '${INTAKE_ROLE}', true);
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', true);
    SELECT set_config('yulalab.intake_role', '${INTAKE_ROLE}', true);
    SELECT set_config('yulalab.mail_role', '${MAIL_ROLE}', true);
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', true);
    ${read("../db/migrations/0004_access_boundary.sql")}
    COMMIT;`);
  await pool.query(`BEGIN;
    SET LOCAL ROLE ${OWNER_ROLE};
    SET LOCAL search_path = ${SCHEMA};
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', true);
    ${stripTx(read("../db/migrations/0007_purge_expired_function.sql"))}
    COMMIT;`);
  await pool.query(applyCountView(COUNT_ROLE));
});

afterAll(async () => {
  await pool.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await dropRoles();
  await admin.end();
});

async function seed() {
  const now = new Date();
  await pool.query("TRUNCATE attributions, leads, event_outbox, data_requests CASCADE");
  await recordAttribution(
    pool,
    { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: "a".repeat(32) },
    { now, secret: SECRET },
  );
  await pool.query(
    `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
     VALUES ('Kaan', 'a@b.co', 'studio', 'hello', 'tr', $1)`,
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
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
     VALUES ('lead_receipt', $1, '{}'::jsonb, $2, $3)`,
    [randomUUID(), now, new Date(now.getTime() + 30 * DAY)],
  );
}

/** Moves every row's timestamps into the past (same helper idea as purge-expired-function.test.ts). */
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

const asMap = (rows: { target: string; affected: number }[]) => Object.fromEntries(rows.map((r) => [r.target, r.affected]));
const viewCounts = () =>
  asRole(COUNT_ROLE, async (c) => asMap((await c.query("SELECT target, affected::int AS affected FROM purge_pending_counts")).rows));
const functionCounts = () =>
  asRole(PURGE_ROLE, async (c) => asMap((await c.query("SELECT target, affected::int AS affected FROM purge_expired(true, now())")).rows));

async function snapshot() {
  const q = async (sql: string) => (await pool.query(sql)).rows;
  return {
    attributions: await q("SELECT count(*)::int AS n FROM attributions"),
    leads: await q("SELECT count(*)::int AS n FROM leads"),
    requests: await q("SELECT verification_state AS s, (verification_token_hash IS NULL) AS t FROM data_requests ORDER BY 1, 2"),
    outbox: await q("SELECT event_type AS t, count(*)::int AS n FROM event_outbox GROUP BY 1 ORDER BY 1"),
  };
}

describe("purge_pending_counts equals purge_expired(dry_run) — WEB-108", () => {
  beforeEach(seed);

  it("a fresh seed (nothing due) counts zero, both ways", async () => {
    const zero = { attributions: 0, leads: 0, data_requests_expired: 0, data_requests_deleted: 0, event_outbox: 0 };
    expect(await viewCounts()).toEqual(zero);
    expect(await functionCounts()).toEqual(zero);
  });

  it("equal at every aged state: windows closed, everything expired, mixed", async () => {
    await age("3 days"); // link / queue windows closed, no retention date reached
    const early = await viewCounts();
    expect(early).toEqual({ attributions: 0, leads: 0, data_requests_expired: 2, data_requests_deleted: 0, event_outbox: 0 });
    expect(early).toEqual(await functionCounts());

    await age("397 days"); // cumulative 400 days: everything due
    const late = await viewCounts();
    expect(late).toEqual({ attributions: 1, leads: 1, data_requests_expired: 2, data_requests_deleted: 4, event_outbox: 1 });
    expect(late).toEqual(await functionCounts());
  });

  it("equal on a mixed state (some rows due, some not) and the view always returns the five targets", async () => {
    await pool.query("UPDATE attributions SET created_at = now() - interval '2 seconds', purge_at = now() - interval '1 second'");
    await pool.query("UPDATE data_requests SET purge_at = now() - interval '1 second', created_at = now() - interval '2 seconds' WHERE verification_state = 'verified'");
    await pool.query("UPDATE event_outbox SET purge_at = now() - interval '1 second', created_at = now() - interval '2 seconds' WHERE event_type = 'lead_receipt'");
    const view = await viewCounts();
    expect(Object.keys(view).sort()).toEqual(["attributions", "data_requests_deleted", "data_requests_expired", "event_outbox", "leads"]);
    expect(view.attributions).toBe(1);
    expect(view).toEqual(await functionCounts());
  });

  it("is read-only in effect: reading it changes no row", async () => {
    await age("400 days");
    const before = await snapshot();
    await viewCounts();
    await viewCounts();
    expect(await snapshot()).toEqual(before);
  });
});

describe("the counting role can only SELECT the view — WEB-108", () => {
  beforeEach(seed);

  it("is refused DELETE, UPDATE, INSERT and TRUNCATE on every purge table, and the rows survive", async () => {
    await age("400 days"); // everything is expired for real, so a wrongly allowed DELETE would show
    const before = await snapshot();
    const attempts = [
      "DELETE FROM attributions",
      "DELETE FROM leads",
      "DELETE FROM event_outbox",
      "DELETE FROM data_requests",
      "UPDATE data_requests SET verification_state = 'expired'",
      "UPDATE leads SET message = 'x'",
      "INSERT INTO attributions DEFAULT VALUES",
      "INSERT INTO event_outbox DEFAULT VALUES",
      "TRUNCATE attributions, leads, event_outbox, data_requests CASCADE",
    ];
    for (const sql of attempts) {
      await expect(asRole(COUNT_ROLE, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("is refused every read of the tables and every write through the view", async () => {
    for (const table of ["attributions", "leads", "lead_consents", "event_outbox", "data_requests"]) {
      await expect(asRole(COUNT_ROLE, (c) => c.query(`SELECT count(*) FROM ${table}`)), table).rejects.toThrow(/permission denied/);
    }
    for (const sql of [
      "DELETE FROM purge_pending_counts",
      "UPDATE purge_pending_counts SET affected = 0",
      "INSERT INTO purge_pending_counts (target, affected) VALUES ('x', 1)",
      "TRUNCATE purge_pending_counts",
    ]) {
      await expect(asRole(COUNT_ROLE, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied|cannot (delete|update|insert)|is not a table/);
    }
  });

  it("cannot EXECUTE purge_expired, dry or real, and cannot become the purge or owner role", async () => {
    await age("400 days");
    const before = await snapshot();
    for (const sql of [
      "SELECT * FROM purge_expired(true, now())",
      "SELECT * FROM purge_expired()",
      "SELECT * FROM purge_expired(false, now())",
    ]) {
      await expect(asRole(COUNT_ROLE, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied for function purge_expired/);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("a real login as the counting role reads the view, and cannot become the purge or owner role", async () => {
    // SET ROLE from the superuser test connection proves nothing (a superuser may switch anywhere): log in as the role.
    const url = new URL(testDatabaseUrl(SCHEMA));
    url.username = COUNT_ROLE;
    const login = new Pool({ connectionString: url.toString(), max: 1 });
    try {
      const { rows } = await login.query("SELECT target, affected::int AS affected FROM purge_pending_counts");
      expect(rows).toHaveLength(5);
      for (const role of [PURGE_ROLE, OWNER_ROLE]) {
        await expect(login.query(`SET ROLE ${role}`), role).rejects.toThrow(/permission denied to set role/);
      }
      await expect(login.query("SELECT * FROM purge_expired(true, now())")).rejects.toThrow(/permission denied for function purge_expired/);
      await expect(login.query("DELETE FROM attributions")).rejects.toThrow(/permission denied/);
    } finally {
      await login.end();
    }
  });

  it("holds no privilege beyond SELECT on the view (catalogue check)", async () => {
    const { rows } = await pool.query(
      `SELECT c.relname,
              has_table_privilege($1, c.oid, 'SELECT') AS can_select,
              has_table_privilege($1, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS can_write
         FROM pg_class c WHERE c.relnamespace = $2::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
      [COUNT_ROLE, SCHEMA],
    );
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.can_write, `${row.relname} write`).toBe(false);
      expect(row.can_select, `${row.relname} select`).toBe(row.relname === "purge_pending_counts");
    }
    const fn = await pool.query(
      "SELECT has_function_privilege($1, p.oid, 'EXECUTE') AS can FROM pg_proc p WHERE p.proname = 'purge_expired' AND p.pronamespace = $2::regnamespace",
      [COUNT_ROLE, SCHEMA],
    );
    expect(fn.rows).toEqual([{ can: false }]);
  });

  it("the view is security_barrier, not security_invoker, not updatable, with four owner-only SELECT policies", async () => {
    const view = await pool.query(
      `SELECT c.reloptions, pg_relation_is_updatable(c.oid, false) AS updatable, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c WHERE c.relname = 'purge_pending_counts' AND c.relnamespace = $1::regnamespace`,
      [SCHEMA],
    );
    expect(view.rows[0].reloptions).toEqual(["security_barrier=true"]);
    expect(view.rows[0].updatable).toBe(0);
    expect(view.rows[0].owner).toBe(OWNER_ROLE);
    const policies = await pool.query(
      `SELECT c.relname, pol.polcmd, pg_get_userbyid(pol.polroles[1]) AS role, array_length(pol.polroles, 1) AS n
         FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
        WHERE pol.polname = 'yulalab_count_view_read' ORDER BY c.relname`,
    );
    expect(policies.rows).toEqual(
      ["attributions", "data_requests", "event_outbox", "leads"].map((relname) => ({ relname, polcmd: "r", role: OWNER_ROLE, n: 1 })),
    );
  });
});

describe("the migration fails closed and re-applies — WEB-108", () => {
  it("is safe to apply twice (policies and view rebuilt, postflight passes)", async () => {
    await pool.query(applyCountView(COUNT_ROLE));
    await pool.query(applyCountView(COUNT_ROLE));
    await seed();
    expect(await viewCounts()).toEqual(await functionCounts());
  });

  const refused: [string, string | null, string | null, RegExp][] = [
    ["no count role setting", null, PURGE_ROLE, /yulalab\.count_role must be set/],
    ["no purge role setting", COUNT_ROLE, null, /yulalab\.purge_role must be set/],
    ["a role that does not exist", "t_pcv_nobody", PURGE_ROLE, /does not exist/],
    ["the purge role as counting role", PURGE_ROLE, PURGE_ROLE, /dedicated role/],
    ["the owner as counting role", OWNER_ROLE, PURGE_ROLE, /dedicated role/],
    ["PUBLIC as counting role", "public", PURGE_ROLE, /dedicated role|does not exist/],
    ["a BYPASSRLS role", BYPASS_ROLE, PURGE_ROLE, /must not be superuser, bypassrls/],
  ];
  for (const [label, count, purge, message] of refused) {
    it(`refuses ${label}`, async () => {
      await expect(pool.query(applyCountView(count, purge))).rejects.toThrow(message);
      await pool.query("ROLLBACK").catch(() => undefined);
    });
  }

  it("refuses a role that is a member of another role, and a role holding a table grant", async () => {
    await admin.query(`GRANT ${INTAKE_ROLE} TO ${MEMBER_ROLE}`);
    try {
      await expect(pool.query(applyCountView(MEMBER_ROLE))).rejects.toThrow(/must not be a member of any other role/);
    } finally {
      await admin.query(`REVOKE ${INTAKE_ROLE} FROM ${MEMBER_ROLE}`);
    }
    await pool.query("ROLLBACK").catch(() => undefined);
    // A leftover privilege (here PUBLIC-independent: a direct grant) is caught by the postflight, and nothing commits.
    await admin.query(`GRANT SELECT ON ${SCHEMA}.leads TO ${MEMBER_ROLE}`);
    try {
      await expect(pool.query(applyCountView(MEMBER_ROLE))).rejects.toThrow(/holds a privilege on: .*leads/);
    } finally {
      await admin.query(`REVOKE SELECT ON ${SCHEMA}.leads FROM ${MEMBER_ROLE}`);
    }
    await pool.query("ROLLBACK").catch(() => undefined);
    const stillThere = await pool.query(
      "SELECT has_table_privilege($1, 'purge_pending_counts', 'SELECT') AS ok",
      [MEMBER_ROLE],
    );
    expect(stillThere.rows[0].ok).toBe(false);
  });
});

describe("purge-count.yml is manual, read-only and holds no deleting secret — WEB-108", () => {
  const count = read("../.github/workflows/purge-count.yml");
  const purge = read("../.github/workflows/purge-db.yml");

  it("runs only by hand, with no schedule, push or pull_request, and no permissions", () => {
    expect(count).toMatch(/workflow_dispatch:/);
    for (const forbidden of [/^\s*schedule:/m, /^\s*pull_request/m, /^\s*push:/m, /^\s*workflow_run:/m]) {
      expect(count).not.toMatch(forbidden);
    }
    expect(count).toMatch(/^permissions: \{\}$/m);
  });

  it("reads only YULA_COUNT_DATABASE_URL, skips when it is not set, and the URL reaches the psql step only", () => {
    expect(count).not.toMatch(/YULA_PURGE_DATABASE_URL/);
    expect(count).toMatch(/HAS_SECRET: \$\{\{ secrets\.YULA_COUNT_DATABASE_URL != '' \}\}/);
    expect(count).toMatch(/skipped/);
    const secretLines = count.split("\n").filter((line) => line.includes("secrets.YULA_COUNT_DATABASE_URL"));
    expect(secretLines.filter((line) => /^\s*DATABASE_URL:/.test(line))).toHaveLength(1);
    expect(count.indexOf("DATABASE_URL: ${{ secrets")).toBeGreaterThan(count.indexOf("name: Count rows due"));
    expect(count).not.toMatch(/postgres(ql)?:\/\/[^\s$]*@/);
  });

  it("only SELECTs the view: no purge_expired call and no writing statement", () => {
    const sql = count.slice(count.indexOf("<<'SQL'"));
    expect(sql).toMatch(/SELECT target, affected FROM :"schema"\.purge_pending_counts/);
    const code = count.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
    expect(code).not.toMatch(/purge_expired\s*\(/);
    for (const verb of ["DELETE", "UPDATE", "INSERT", "TRUNCATE", "DROP", "ALTER", "GRANT", "CALL"]) {
      expect(code, verb).not.toMatch(new RegExp(`\\b${verb}\\b`));
    }
  });

  it("the deleting workflow is separate: it never uses the counting secret, and the environment advice is written, not applied", () => {
    expect(purge).not.toMatch(/YULA_COUNT_DATABASE_URL/);
    expect(purge).toMatch(/purge-prod/);
    expect(purge.split("\n").filter((line) => /^\s*environment:/.test(line))).toHaveLength(0);
  });
});
