import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readdirSync, readFileSync } from "node:fs";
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
const VIEW_OWNER_ROLE = "t_pcv_viewowner";
const BYPASS_ROLE = "t_pcv_bypass";
const MEMBER_ROLE = "t_pcv_member";
const SECRET = "test-secret-not-a-real-one";
const DAY = 24 * 60 * 60 * 1000;
const ROLES = [OWNER_ROLE, INTAKE_ROLE, MAIL_ROLE, PURGE_ROLE, COUNT_ROLE, BYPASS_ROLE, MEMBER_ROLE, VIEW_OWNER_ROLE];

let admin: Pool;
let pool: Pool;
let ownerLogin: Pool;

const loginUrl = (role: string) => {
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = role;
  return url.toString();
};

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const stripTx = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

/**
 * Runs 0008 in its own transaction on a REAL login of the table owner (so SET ROLE and membership rules are the
 * production ones), like db/operations/apply-0008-purge-count-view.sql.
 */
function applyCountView(countRole: string | null, purgeRole: string | null = PURGE_ROLE, viewOwner: string | null = VIEW_OWNER_ROLE): string {
  return `BEGIN;
    SELECT set_config('search_path', '${SCHEMA}', true);
    ${countRole === null ? "" : `SELECT set_config('yulalab.count_role', '${countRole}', true);`}
    ${purgeRole === null ? "" : `SELECT set_config('yulalab.purge_role', '${purgeRole}', true);`}
    ${viewOwner === null ? "" : `SELECT set_config('yulalab.view_owner_role', '${viewOwner}', true);`}
    ${read("../db/migrations/0008_purge_count_view.sql")}
    COMMIT;`;
}

const apply = (...args: Parameters<typeof applyCountView>) => ownerLogin.query(applyCountView(...args));

/** The founder's temporary membership around the run: SET, never INHERIT. */
const grantViewOwner = () => admin.query(`GRANT ${VIEW_OWNER_ROLE} TO ${OWNER_ROLE} WITH INHERIT FALSE, SET TRUE`);
const revokeViewOwner = () => admin.query(`REVOKE ${VIEW_OWNER_ROLE} FROM ${OWNER_ROLE}`);
/** Applies 0008 inside the founder's grant/revoke window. */
async function applyWindow(...args: Parameters<typeof applyCountView>) {
  await grantViewOwner();
  try {
    return await apply(...args);
  } finally {
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
    await revokeViewOwner();
  }
}

async function dropRoles() {
  await admin.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);
}

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl("public"), max: 2 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await dropRoles().catch(() => undefined);
  await dropRoles();
  await admin.query(`CREATE ROLE ${OWNER_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await admin.query(`CREATE ROLE ${VIEW_OWNER_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  for (const role of [INTAKE_ROLE, MAIL_ROLE, PURGE_ROLE, COUNT_ROLE, MEMBER_ROLE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await admin.query(`CREATE ROLE ${BYPASS_ROLE} LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  // Count role set-up text (apply-0008 header): connection limit and a role-level statement_timeout.
  for (const role of [COUNT_ROLE, MEMBER_ROLE, BYPASS_ROLE]) {
    await admin.query(`ALTER ROLE ${role} CONNECTION LIMIT 2`);
    await admin.query(`ALTER ROLE ${role} SET statement_timeout = '10s'`);
  }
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
  ownerLogin = new Pool({ connectionString: loginUrl(OWNER_ROLE), max: 1 });
  await grantViewOwner();
  await apply(COUNT_ROLE);
  await revokeViewOwner();
});

afterAll(async () => {
  await ownerLogin?.end();
  await pool?.end();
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

  it("the view is security_barrier, not security_invoker, not updatable, owned by the NOLOGIN view owner, with four SELECT policies for it alone", async () => {
    const view = await pool.query(
      `SELECT c.reloptions, pg_relation_is_updatable(c.oid, false) AS updatable, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c WHERE c.relname = 'purge_pending_counts' AND c.relnamespace = $1::regnamespace`,
      [SCHEMA],
    );
    expect(view.rows[0].reloptions).toEqual(["security_barrier=true"]);
    expect(view.rows[0].updatable).toBe(0);
    expect(view.rows[0].owner).toBe(VIEW_OWNER_ROLE);
    const policies = await pool.query(
      `SELECT c.relname, pol.polcmd, pg_get_userbyid(pol.polroles[1]) AS role, array_length(pol.polroles, 1) AS n
         FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
        WHERE pol.polname = 'yulalab_count_view_read' ORDER BY c.relname`,
    );
    expect(policies.rows).toEqual(
      ["attributions", "data_requests", "event_outbox", "leads"].map((relname) => ({ relname, polcmd: "r", role: VIEW_OWNER_ROLE, n: 1 })),
    );
  });
});

describe("the migration fails closed and re-applies — WEB-108", () => {
  it("is safe to apply twice (policies and view rebuilt, postflight passes)", async () => {
    await applyWindow(COUNT_ROLE);
    await applyWindow(COUNT_ROLE);
    await seed();
    expect(await viewCounts()).toEqual(await functionCounts());
  });

  // MEMBER_ROLE and BYPASS_ROLE carry the count-role limits (set up in beforeAll), so they fail only on what a test names.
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
      await expect(applyWindow(count, purge)).rejects.toThrow(message);
    });
  }

  it("refuses a role that is a member of another role, and a role holding a table grant", async () => {
    await admin.query(`GRANT ${INTAKE_ROLE} TO ${MEMBER_ROLE}`);
    try {
      await expect(applyWindow(MEMBER_ROLE)).rejects.toThrow(/must not be a member of any other role/);
    } finally {
      await admin.query(`REVOKE ${INTAKE_ROLE} FROM ${MEMBER_ROLE}`);
    }
    // A leftover privilege (here PUBLIC-independent: a direct grant) is caught by the postflight, and nothing commits.
    await admin.query(`GRANT SELECT ON ${SCHEMA}.leads TO ${MEMBER_ROLE}`);
    try {
      await expect(applyWindow(MEMBER_ROLE)).rejects.toThrow(/holds a privilege on: .*leads/);
    } finally {
      await admin.query(`REVOKE SELECT ON ${SCHEMA}.leads FROM ${MEMBER_ROLE}`);
    }
    const stillThere = await pool.query(
      "SELECT has_table_privilege($1, 'purge_pending_counts', 'SELECT') AS ok",
      [MEMBER_ROLE],
    );
    expect(stillThere.rows[0].ok).toBe(false);
  });
});

describe("the count role may not CREATE in the schema, by any route — WEB-111 (security note N-1 of WEB-108)", () => {
  const createTable = () => asRole(COUNT_ROLE, (c) => c.query(`CREATE TABLE ${SCHEMA}.zz_count_role_probe (x int)`));
  const countRoleCanCreate = async () =>
    (await pool.query("SELECT has_schema_privilege($1, $2, 'CREATE') AS ok", [COUNT_ROLE, SCHEMA])).rows[0].ok as boolean;
  const probeTableExists = async () =>
    (await pool.query("SELECT to_regclass($1) IS NOT NULL AS ok", [`${SCHEMA}.zz_count_role_probe`])).rows[0].ok as boolean;

  it("after a normal apply the count role holds USAGE and no CREATE: a real CREATE TABLE is refused", async () => {
    await applyWindow(COUNT_ROLE);
    expect(await countRoleCanCreate()).toBe(false);
    await expect(createTable()).rejects.toThrow(/permission denied for schema/);
    expect(await probeTableExists()).toBe(false);
  });

  it("refuses an explicit CREATE grant on the schema, then goes green once it is revoked", async () => {
    await admin.query(`GRANT CREATE ON SCHEMA ${SCHEMA} TO ${COUNT_ROLE}`);
    try {
      expect(await countRoleCanCreate()).toBe(true);
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/must not hold CREATE on the schema/);
    } finally {
      await admin.query(`REVOKE CREATE ON SCHEMA ${SCHEMA} FROM ${COUNT_ROLE}`);
    }
    await expect(applyWindow(COUNT_ROLE)).resolves.toBeDefined();
    expect(await countRoleCanCreate()).toBe(false);
  });

  it("refuses PUBLIC's CREATE on the schema (the default of schema public before PostgreSQL 15), then goes green once it is revoked", async () => {
    await admin.query(`GRANT CREATE ON SCHEMA ${SCHEMA} TO PUBLIC`);
    try {
      expect(await countRoleCanCreate()).toBe(true);
      const refusal = applyWindow(COUNT_ROLE);
      await expect(refusal).rejects.toThrow(/must not hold CREATE on the schema/);
      await refusal.catch((error: Error) => expect(error.message).toMatch(/REVOKE CREATE ON SCHEMA .* FROM PUBLIC/));
      expect(await probeTableExists()).toBe(false);
    } finally {
      await admin.query(`REVOKE CREATE ON SCHEMA ${SCHEMA} FROM PUBLIC`);
    }
    await expect(applyWindow(COUNT_ROLE)).resolves.toBeDefined();
    expect(await countRoleCanCreate()).toBe(false);
    await expect(createTable()).rejects.toThrow(/permission denied for schema/);
  });

  it("a role the count role could join is refused first (membership), so no inherited CREATE can slip through", async () => {
    await admin.query(`GRANT CREATE ON SCHEMA ${SCHEMA} TO ${INTAKE_ROLE}`);
    await admin.query(`GRANT ${INTAKE_ROLE} TO ${MEMBER_ROLE}`);
    try {
      await expect(applyWindow(MEMBER_ROLE)).rejects.toThrow(/must not be a member of any other role/);
    } finally {
      await admin.query(`REVOKE ${INTAKE_ROLE} FROM ${MEMBER_ROLE}`);
      await admin.query(`REVOKE CREATE ON SCHEMA ${SCHEMA} FROM ${INTAKE_ROLE}`);
    }
  });
});

describe("the view owner is a separate NOLOGIN role and the migration role stays blind — WEB-108", () => {
  beforeEach(seed);

  it("the migration role still sees no row of any purge table (FORCE ROW LEVEL SECURITY, no policy for it)", async () => {
    await age("400 days");
    for (const table of ["attributions", "leads", "event_outbox", "data_requests"]) {
      const { rows } = await ownerLogin.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.${table}`);
      expect(rows[0].n, table).toBe(0);
    }
    // the rows are there; the owner just cannot see them
    expect((await pool.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(1);
  });

  it("after the founder's revoke the migration role cannot become the view owner, nor inherit it", async () => {
    await expect(ownerLogin.query(`SET ROLE ${VIEW_OWNER_ROLE}`)).rejects.toThrow(/permission denied to set role/);
    const { rows } = await pool.query("SELECT pg_has_role($1, $2, 'USAGE') AS inherits, pg_has_role($1, $2, 'MEMBER') AS member", [OWNER_ROLE, VIEW_OWNER_ROLE]);
    expect(rows[0]).toEqual({ inherits: false, member: false });
  });

  it("the view owner cannot log in, owns only the view, can only SELECT the four tables and cannot create anything", async () => {
    const role = await pool.query("SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", [VIEW_OWNER_ROLE]);
    expect(role.rows[0]).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false });
    const owned = await pool.query(
      "SELECT c.relname FROM pg_class c WHERE c.relnamespace = $1::regnamespace AND pg_get_userbyid(c.relowner) = $2",
      [SCHEMA, VIEW_OWNER_ROLE],
    );
    expect(owned.rows).toEqual([{ relname: "purge_pending_counts" }]);
    const fns = await pool.query("SELECT 1 FROM pg_proc WHERE pronamespace = $1::regnamespace AND pg_get_userbyid(proowner) = $2", [SCHEMA, VIEW_OWNER_ROLE]);
    expect(fns.rows).toHaveLength(0);
    const privs = await pool.query(
      `SELECT c.relname, has_table_privilege($1, c.oid, 'SELECT') AS sel,
              has_table_privilege($1, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS write
         FROM pg_class c WHERE c.relnamespace = $2::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`,
      [VIEW_OWNER_ROLE, SCHEMA],
    );
    for (const row of privs.rows) {
      expect(row.write, `${row.relname} write`).toBe(false);
      expect(row.sel, `${row.relname} select`).toBe(["attributions", "data_requests", "event_outbox", "leads"].includes(row.relname));
    }
    const schemaPrivs = await pool.query(
      `SELECT has_schema_privilege($1, $2, 'USAGE') AS usage, has_schema_privilege($1, $2, 'CREATE') AS "create"`,
      [VIEW_OWNER_ROLE, SCHEMA],
    );
    expect(schemaPrivs.rows[0]).toEqual({ usage: true, create: false });
  });

  it("the view still counts right after the hand-over (the policies work for the view owner)", async () => {
    await age("400 days");
    expect(await viewCounts()).toEqual(await functionCounts());
    expect((await viewCounts()).leads).toBe(1);
  });

  const refusedOwner: [string, () => Promise<unknown>, RegExp][] = [
    ["no view owner setting", () => applyWindow(COUNT_ROLE, PURGE_ROLE, null), /yulalab\.view_owner_role must be set/],
    ["a view owner that does not exist", () => applyWindow(COUNT_ROLE, PURGE_ROLE, "t_pcv_ghost"), /does not exist/],
    ["the count role as view owner", () => applyWindow(COUNT_ROLE, PURGE_ROLE, COUNT_ROLE), /view owner must be a dedicated role/],
    ["the migration role as view owner", () => applyWindow(COUNT_ROLE, PURGE_ROLE, OWNER_ROLE), /view owner must be a dedicated role/],
    ["a view owner that can log in", () => applyWindow(COUNT_ROLE, PURGE_ROLE, MEMBER_ROLE), /view owner must be NOLOGIN/],
  ];
  for (const [label, run, message] of refusedOwner) {
    it(`refuses ${label}`, async () => {
      await expect(run()).rejects.toThrow(message);
    });
  }

  it("refuses to run with neither a SET membership nor the admin right to take one", async () => {
    await expect(apply(COUNT_ROLE)).rejects.toThrow(/permission denied to grant role/);
    await ownerLogin.query("ROLLBACK").catch(() => undefined);
  });

  /** Every membership row of the view owner. */
  const memberships = async () =>
    (await admin.query(
      `SELECT pg_get_userbyid(member) AS member, admin_option, inherit_option, set_option
         FROM pg_auth_members WHERE roleid = '${VIEW_OWNER_ROLE}'::regrole ORDER BY 1`,
    )).rows;

  it("takes the membership inside its own transaction and gives it back (founder gives only ADMIN, around the run)", async () => {
    await admin.query(`GRANT ${VIEW_OWNER_ROLE} TO ${OWNER_ROLE} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
    try {
      const adminOnly = [{ member: OWNER_ROLE, admin_option: true, inherit_option: false, set_option: false }];
      expect(await memberships()).toEqual(adminOnly);
      await apply(COUNT_ROLE);
      expect(await memberships()).toEqual(adminOnly); // nothing left over, the founder's own row untouched
      expect(await viewCounts()).toEqual(await functionCounts());
      // a run that fails AFTER the membership was taken (postflight) leaves nothing behind either
      await admin.query(`GRANT INSERT ON ${SCHEMA}.lead_consents TO ${VIEW_OWNER_ROLE}`);
      try {
        await expect(apply(COUNT_ROLE)).rejects.toThrow(/view owner holds more than SELECT on the four tables/);
      } finally {
        await ownerLogin.query("ROLLBACK").catch(() => undefined);
        await admin.query(`REVOKE INSERT ON ${SCHEMA}.lead_consents FROM ${VIEW_OWNER_ROLE}`);
      }
      expect(await memberships()).toEqual(adminOnly);
    } finally {
      await revokeViewOwner();
    }
    expect(await memberships()).toEqual([]); // the audit query of the runbook returns no row between runs
  });

  it("refuses a membership that inherits (the migration role would read the tables again)", async () => {
    await admin.query(`GRANT ${VIEW_OWNER_ROLE} TO ${OWNER_ROLE} WITH INHERIT TRUE, SET TRUE`);
    try {
      await expect(apply(COUNT_ROLE)).rejects.toThrow(/must not inherit the view owner/);
    } finally {
      await ownerLogin.query("ROLLBACK").catch(() => undefined);
      await revokeViewOwner();
    }
  });

  it("refuses a view owner that another role (here the count role) can become", async () => {
    await admin.query(`GRANT ${VIEW_OWNER_ROLE} TO ${COUNT_ROLE}`);
    try {
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/only the migration role may be a member of the view owner|must not be a member of any other role/);
    } finally {
      await admin.query(`REVOKE ${VIEW_OWNER_ROLE} FROM ${COUNT_ROLE}`);
    }
  });

  it("refuses a view owner that holds a privilege on another table", async () => {
    await admin.query(`GRANT INSERT ON ${SCHEMA}.lead_consents TO ${VIEW_OWNER_ROLE}`);
    try {
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/view owner holds more than SELECT on the four tables: lead_consents/);
    } finally {
      await admin.query(`REVOKE INSERT ON ${SCHEMA}.lead_consents FROM ${VIEW_OWNER_ROLE}`);
    }
  });
});

describe("the count role is limited and every present or future function is out of its reach — WEB-108", () => {
  it("refuses a count role without a connection limit", async () => {
    await admin.query(`ALTER ROLE ${COUNT_ROLE} CONNECTION LIMIT -1`);
    try {
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/CONNECTION LIMIT between 1 and 5/);
    } finally {
      await admin.query(`ALTER ROLE ${COUNT_ROLE} CONNECTION LIMIT 2`);
    }
  });

  it("refuses a count role without a role-level statement_timeout (or with 0 = none)", async () => {
    await admin.query(`ALTER ROLE ${COUNT_ROLE} RESET statement_timeout`);
    try {
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/role-level statement_timeout/);
      await admin.query(`ALTER ROLE ${COUNT_ROLE} SET statement_timeout = 0`);
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/role-level statement_timeout/);
    } finally {
      await admin.query(`ALTER ROLE ${COUNT_ROLE} SET statement_timeout = '10s'`);
    }
  });

  it("the count role really is capped: a third connection is refused", async () => {
    const pools = [1, 2, 3].map(() => new Pool({ connectionString: loginUrl(COUNT_ROLE), max: 1 }));
    try {
      await pools[0].query("SELECT 1");
      await pools[1].query("SELECT 1");
      await expect(pools[2].query("SELECT 1")).rejects.toThrow(/too many connections/);
    } finally {
      await Promise.all(pools.map((p) => p.end()));
    }
  });

  it("a function added later that the count role could run fails the next apply, and passes once locked", async () => {
    await ownerLogin.query(`CREATE FUNCTION ${SCHEMA}.t_pcv_later() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
    try {
      // PUBLIC holds EXECUTE on a new function by default: the count role can run it.
      expect((await pool.query("SELECT has_function_privilege($1, 't_pcv_later()', 'EXECUTE') AS can", [COUNT_ROLE])).rows[0].can).toBe(true);
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/the count role can execute: t_pcv_later/);
      await ownerLogin.query(`REVOKE ALL ON FUNCTION ${SCHEMA}.t_pcv_later() FROM PUBLIC`);
      await applyWindow(COUNT_ROLE);
      // an explicit grant is caught too
      await ownerLogin.query(`GRANT EXECUTE ON FUNCTION ${SCHEMA}.t_pcv_later() TO ${COUNT_ROLE}`);
      await expect(applyWindow(COUNT_ROLE)).rejects.toThrow(/the count role can execute: t_pcv_later/);
    } finally {
      await ownerLogin.query(`DROP FUNCTION IF EXISTS ${SCHEMA}.t_pcv_later()`);
    }
    await applyWindow(COUNT_ROLE);
  });
});

describe("purge-count.yml is manual, read-only and holds no deleting secret — WEB-108", () => {
  const count = read("../.github/workflows/purge-count.yml");
  const purge = read("../.github/workflows/purge-db.yml");

  it("runs only by hand, with no schedule, push or pull_request, and may only read the code", () => {
    expect(count).toMatch(/workflow_dispatch:/);
    for (const forbidden of [/^\s*schedule:/m, /^\s*pull_request/m, /^\s*push:/m, /^\s*workflow_run:/m]) {
      expect(count).not.toMatch(forbidden);
    }
    expect(count).toMatch(/^permissions: \{\}$/m);
    expect(count.match(/^ {4}permissions:\n((?: {6}\S.*\n)+)/m)?.[1]).toBe("      contents: read\n");
    expect(count).not.toMatch(/:\s*write\b/);
    expect(count).toMatch(/persist-credentials: false/);
  });

  it("never reads the page speeds, which the same role may read since 0022: the logs of this repository are public", () => {
    for (const file of readdirSync(path.resolve(import.meta.dirname, "../.github/workflows"))) {
      const steps = read(`../.github/workflows/${file}`).split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
      expect(steps, file).not.toMatch(/field.speed.(report|counts)/);
    }
  });

  it("reads only YULA_COUNT_DATABASE_URL, ends RED when it is not set (YENI-31), and the URL reaches the psql step only", () => {
    expect(count).not.toMatch(/YULA_PURGE_DATABASE_URL/);
    expect(count).toMatch(/HAS_SECRET: \$\{\{ secrets\.YULA_COUNT_DATABASE_URL != '' \}\}/);
    // The missing-secret branch fails the job: no green "skipped" run that looks like a count.
    const start = count.indexOf('if [ "${HAS_SECRET:-false}" != "true" ]; then');
    const end = count.slice(start).search(/\n\s*fi\n/);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(0);
    const missing = count.slice(start, start + end);
    expect(missing).toMatch(/::error::purge-count cannot count/);
    expect(missing).toMatch(/^\s*exit 1$/m);
    expect(missing).not.toMatch(/exit 0|run=false/);
    expect(count).not.toMatch(/skipped/);
    const secretLines = count.split("\n").filter((line) => line.includes("secrets.YULA_COUNT_DATABASE_URL"));
    expect(secretLines.filter((line) => /^\s*DATABASE_URL:/.test(line))).toHaveLength(1);
    expect(count.indexOf("DATABASE_URL: ${{ secrets")).toBeGreaterThan(count.indexOf("name: Look at every table with a period, without a number"));
    expect(count.indexOf("name: Look at every table")).toBeGreaterThan(count.indexOf("uses: actions/checkout@"));
    expect(count).not.toMatch(/postgres(ql)?:\/\/[^\s$]*@/);
  });

  it("only reads, in a read-only transaction: no purge_expired call and no writing statement", () => {
    expect(count).toMatch(/psql "\$DATABASE_URL" .*-c 'BEGIN READ ONLY'/);
    expect(count.match(/\bpsql "/g)).toHaveLength(1);
    expect(count).toMatch(/ask -f db\/operations\/read-count-visibility\.sql/);
    expect(count).toMatch(/ask -c 'SELECT count\(\*\) > 0 AND bool_and\([^']*\) FROM purge_due_ages'/);
    const code = count.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
    expect(code).not.toMatch(/purge_expired\s*\(/);
    for (const verb of ["DELETE", "UPDATE", "INSERT", "TRUNCATE", "DROP", "ALTER", "GRANT", "CALL"]) {
      expect(code, verb).not.toMatch(new RegExp(`\\b${verb}\\b`));
    }
  });

  it("the deleting workflow is separate: it never uses the counting secret, and the job is bound to the purge-prod environment (WEB-177)", () => {
    expect(purge).not.toMatch(/YULA_COUNT_DATABASE_URL/);
    expect(purge.split("\n").filter((line) => /^\s*environment:/.test(line))).toEqual(["    environment: purge-prod"]);
  });
});
