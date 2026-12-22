import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import { recordAttribution, purgeExpiredAttributions } from "@/server/attribution";
import { purgeExpiredLeads, purgeExpiredOutbox } from "@/server/leads";
import { purgeDataRequestResidue } from "@/server/data-requests";

/**
 * WEB-058: db/migrations/0007 purge_expired() mirrors /api/purge. Two schemas are
 * seeded identically; the TS helpers the route calls run on one, the SQL function on
 * the other, and the surviving rows must match. Row expiry is moved with as_of
 * (the function) / `now` (the TS helpers) rather than by forging old timestamps.
 */
const SCHEMA_SQL = "t_purge_fn_sql";
const SCHEMA_TS = "t_purge_fn_ts";
const INTAKE_ROLE = "t_purge_fn_intake";
const MAIL_ROLE = "t_purge_fn_mail";
const PURGE_ROLE = "t_purge_fn_purge";
const OTHER_ROLE = "t_purge_fn_other";
const SECRET = "test-secret-not-a-real-one";
const DAY = 24 * 60 * 60 * 1000;

let admin: Pool;
let poolSql: Pool;
let poolTs: Pool;

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");

async function build(pool: Pool, schema: string) {
  const base = ["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]
    .map((f) => read(`../db/migrations/${f}`)).join("\n");
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${schema} CASCADE;
    CREATE SCHEMA ${schema};
    SET LOCAL search_path = ${schema};
    ${base}
    SELECT set_config('yulalab.runtime_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.target_schema', '${schema}', false);
    SELECT set_config('yulalab.intake_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.mail_role', '${MAIL_ROLE}', false);
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', false);
    ${read("../db/migrations/0004_access_boundary.sql")}
    COMMIT;`);
}

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl("public"), max: 2 });
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE}, ${OTHER_ROLE}`).catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA_SQL} CASCADE; DROP SCHEMA IF EXISTS ${SCHEMA_TS} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE}, ${OTHER_ROLE}`);
  for (const role of [INTAKE_ROLE, MAIL_ROLE, PURGE_ROLE, OTHER_ROLE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  poolSql = new Pool({ connectionString: testDatabaseUrl(SCHEMA_SQL), max: 4 });
  poolTs = new Pool({ connectionString: testDatabaseUrl(SCHEMA_TS), max: 4 });
  await build(poolSql, SCHEMA_SQL);
  await build(poolTs, SCHEMA_TS);
  await applyMailDrainMigrations(poolTs, MAIL_ROLE); // the helpers read the send marker (0015)
  // 0007 only in the schema that runs the SQL function.
  await poolSql.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA_SQL};
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', true);
    ${read("../db/migrations/0007_purge_expired_function.sql").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "")}
    COMMIT;`);
});

afterAll(async () => {
  await poolSql.end();
  await poolTs.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA_SQL} CASCADE; DROP SCHEMA IF EXISTS ${SCHEMA_TS} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE}, ${OTHER_ROLE}`);
  await admin.end();
});

async function seed(pool: Pool, tag: string) {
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
    [tag.repeat(64).slice(0, 64)],
  );
  // Three data requests with a verification outbox row each, plus one orphan without a row.
  const mk = async (state: string, sentAt: Date | null, expires: Date | null, queueExpires: Date | null, purgeAt: Date, withOutbox: boolean) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at, completed_at)
       VALUES ($1, $2, 'access', $3, $4, 'k1', $5, $6, $7, $8, $9, CASE WHEN $3 = 'verified' THEN $9::timestamptz ELSE NULL END)`,
      [id, `${id.slice(0, 8)}@example.test`, state, state === "pending" ? "b".repeat(64) : null, sentAt, expires, queueExpires, purgeAt, now],
    );
    if (withOutbox) {
      await pool.query(
        `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
         VALUES ('data_request_verification', $1, '{}'::jsonb, $2, $3)`,
        [id, now, new Date(now.getTime() + 30 * DAY)],
      );
    }
    return id;
  };
  // A: pending, link sent, link window closes in 1 day, row purged in 30 days.
  await mk("pending", new Date(now.getTime() + 1000), new Date(now.getTime() + 1 * DAY), new Date(now.getTime() + 30 * DAY), new Date(now.getTime() + 30 * DAY), true);
  // B: pending, never sent, queue window 2 days, purged in 40 days.
  await mk("pending", null, null, new Date(now.getTime() + 2 * DAY), new Date(now.getTime() + 40 * DAY), true);
  // C: already verified, purged in 30 days, with a verification outbox row.
  await mk("verified", null, null, null, new Date(now.getTime() + 30 * DAY), true);
  // D: orphan (no outbox row), purged in 30 days.
  await mk("verified", null, null, null, new Date(now.getTime() + 30 * DAY), false);
  // E: an unrelated outbox row that expires in 30 days.
  await pool.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, purge_at)
     VALUES ('lead_receipt', $1, '{}'::jsonb, $2, $3)`,
    [randomUUID(), now, new Date(now.getTime() + 30 * DAY)],
  );
}

async function snapshot(pool: Pool) {
  const q = async (sql: string) => (await pool.query(sql)).rows;
  return {
    attributions: (await q("SELECT count(*)::int AS n FROM attributions"))[0].n,
    leads: (await q("SELECT count(*)::int AS n FROM leads"))[0].n,
    requests: (await q("SELECT verification_state AS state, (verification_token_hash IS NULL) AS no_token FROM data_requests ORDER BY 1, 2")),
    outboxByType: (await q("SELECT event_type AS t, count(*)::int AS n FROM event_outbox GROUP BY 1 ORDER BY 1")),
  };
}

/** Runs the SQL function as the purge role (RLS and grants apply), in one connection. */
async function callAsPurge(args: string): Promise<Record<string, number>> {
  const client: PoolClient = await poolSql.connect();
  try {
    await client.query(`SET ROLE ${PURGE_ROLE}`);
    const { rows } = await client.query(`SELECT target, affected::int AS affected FROM purge_expired(${args})`);
    return Object.fromEntries(rows.map((r) => [r.target, r.affected]));
  } finally {
    // Also after a rejected call: a pooled connection must not keep the purge role.
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

/** Dry-run only: a real run refuses a future clock, so real runs age the rows instead (see age()). */
const FUTURE = "now() + interval '400 days'";

/**
 * Moves every row's timestamps into the past by `interval`, in one UPDATE per table
 * (constraints compare columns of the same row, so their relations are kept). The real run is then
 * called with a non-future clock (now()), as production does.
 */
async function age(pool: Pool, interval: string) {
  const i = `interval '${interval}'`;
  await pool.query(`
    UPDATE attributions SET created_at = created_at - ${i}, purge_at = purge_at - ${i};
    UPDATE leads SET created_at = created_at - ${i}, retention_until = retention_until - ${i};
    UPDATE data_requests SET created_at = created_at - ${i}, purge_at = purge_at - ${i},
      verification_sent_at = verification_sent_at - ${i}, verification_expires_at = verification_expires_at - ${i},
      verification_queue_expires_at = verification_queue_expires_at - ${i}, completed_at = completed_at - ${i};
    UPDATE event_outbox SET created_at = created_at - ${i}, purge_at = purge_at - ${i}, delivered_at = delivered_at - ${i};`);
}

async function callAsPurgeBound(sql: string, params: unknown[]): Promise<Record<string, number>> {
  const client: PoolClient = await poolSql.connect();
  try {
    await client.query(`SET ROLE ${PURGE_ROLE}`);
    const { rows } = await client.query(sql, params);
    return Object.fromEntries(rows.map((r) => [r.target, r.affected]));
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

describe("purge_expired() — WEB-058", () => {
  beforeEach(async () => {
    await seed(poolSql, "c");
    await seed(poolTs, "c");
  });

  it("dry-run is the default, counts, and changes nothing", async () => {
    const before = await snapshot(poolSql);
    const counts = await callAsPurge(`as_of => ${FUTURE}`);
    expect(counts).toEqual({ attributions: 1, leads: 1, data_requests_expired: 2, data_requests_deleted: 4, event_outbox: 1 });
    expect(await snapshot(poolSql)).toEqual(before);
    const explicit = await callAsPurge(`true, ${FUTURE}`);
    expect(explicit).toEqual(counts);
    expect(await snapshot(poolSql)).toEqual(before);
  });

  it("with a clock before any expiry, even the real run deletes nothing", async () => {
    const before = await snapshot(poolSql);
    const counts = await callAsPurge("false, now()");
    expect(counts).toEqual({ attributions: 0, leads: 0, data_requests_expired: 0, data_requests_deleted: 0, event_outbox: 0 });
    expect(await snapshot(poolSql)).toEqual(before);
  });

  it("the real run removes only what is expired and a second run returns zero (idempotent)", async () => {
    await age(poolSql, "400 days");
    const first = await callAsPurge("false, now()");
    expect(first).toEqual({ attributions: 1, leads: 1, data_requests_expired: 2, data_requests_deleted: 4, event_outbox: 1 });
    expect(await snapshot(poolSql)).toMatchObject({ attributions: 0, leads: 0, requests: [], outboxByType: [] });
    const second = await callAsPurge("false, now()");
    expect(second).toEqual({ attributions: 0, leads: 0, data_requests_expired: 0, data_requests_deleted: 0, event_outbox: 0 });
  });

  it("a real run refuses a future as_of and deletes nothing; dry-run accepts it", async () => {
    await age(poolSql, "400 days"); // everything is expired for real, so a wrongly accepted run would show
    const before = await snapshot(poolSql);
    for (const asOf of ["now() + interval '1 hour'", "now() + interval '400 days'", "now() + interval '6 minutes'"]) {
      await expect(callAsPurge(`false, ${asOf}`)).rejects.toThrow(/as_of must not be in the future/);
      expect(await snapshot(poolSql)).toEqual(before);
    }
    // Within the 5-minute skew tolerance the real run still works.
    const counts = await callAsPurge("false, now() + interval '1 minute'");
    expect(counts).toEqual({ attributions: 1, leads: 1, data_requests_expired: 2, data_requests_deleted: 4, event_outbox: 1 });
  });

  it("at the retention boundary: as_of equal to purge_at counts the row, one microsecond earlier does not", async () => {
    const sql = "SELECT target, affected::int AS affected FROM purge_expired(true, $1::timestamptz)";
    // Postgres timestamps have microsecond precision, a JS Date only milliseconds: pass text for exactness.
    const exact = (await poolSql.query("SELECT purge_at::text AS t FROM attributions")).rows[0].t as string;
    expect((await callAsPurgeBound(sql, [exact])).attributions).toBe(1);
    const before = (await poolSql.query("SELECT (purge_at - interval '1 microsecond')::text AS t FROM attributions")).rows[0].t as string;
    expect((await callAsPurgeBound(sql, [before])).attributions).toBe(0);
  });

  it("an intermediate clock expires pending requests but keeps the rows (window closed, retention not)", async () => {
    // 3 days later: A's link window (1 d) and B's queue window (2 d) are closed; nothing is past purge_at.
    await age(poolSql, "3 days");
    const counts = await callAsPurge("false, now()");
    expect(counts).toEqual({ attributions: 0, leads: 0, data_requests_expired: 2, data_requests_deleted: 0, event_outbox: 0 });
    const snap = await snapshot(poolSql);
    expect(snap.requests).toEqual([
      { state: "expired", no_token: true },
      { state: "expired", no_token: true },
      { state: "verified", no_token: true },
      { state: "verified", no_token: true },
    ]);
  });

  it("matches the TypeScript helpers /api/purge calls, row for row", async () => {
    // Both schemas are aged the same way, then each purger runs with the present clock.
    for (const step of ["3 days", "397 days"]) { // cumulative: 3 days old, then 400 days old
      await age(poolSql, step);
      await age(poolTs, step);
      const when = new Date();
      await purgeExpiredAttributions(poolTs, when);
      await purgeExpiredLeads(poolTs, when);
      await purgeDataRequestResidue(poolTs, when);
      await purgeExpiredOutbox(poolTs, when);
      await callAsPurge("false, now()");
      expect(await snapshot(poolSql)).toEqual(await snapshot(poolTs));
    }
  });

  it("matches the TypeScript helpers at the intermediate clock too (expiry only)", async () => {
    await age(poolSql, "3 days");
    await age(poolTs, "3 days");
    const when = new Date();
    await purgeExpiredAttributions(poolTs, when);
    await purgeExpiredLeads(poolTs, when);
    await purgeDataRequestResidue(poolTs, when);
    await purgeExpiredOutbox(poolTs, when);
    await callAsPurge("false, now()");
    expect(await snapshot(poolSql)).toEqual(await snapshot(poolTs));
  });
});

describe("purge_expired() boundary — WEB-058", () => {
  it("is SECURITY INVOKER with only search_path pinned, and PUBLIC cannot execute it", async () => {
    const { rows } = await poolSql.query(
      `SELECT prosecdef, proconfig, proacl::text AS acl
         FROM pg_proc WHERE proname = 'purge_expired' AND pronamespace = $1::regnamespace`,
      [SCHEMA_SQL],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].prosecdef).toBe(false);
    expect(rows[0].proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
    expect(rows[0].acl).not.toMatch(/(^|,)=X/); // no PUBLIC grant
    const privileges = await poolSql.query(
      `SELECT r.rolname, has_function_privilege(r.rolname, p.oid, 'EXECUTE') AS can
         FROM pg_roles r, pg_proc p
        WHERE p.proname = 'purge_expired' AND p.pronamespace = $1::regnamespace
          AND r.rolname IN ($2, $3, $4, $5) ORDER BY r.rolname`,
      [SCHEMA_SQL, INTAKE_ROLE, MAIL_ROLE, PURGE_ROLE, OTHER_ROLE],
    );
    expect(Object.fromEntries(privileges.rows.map((r) => [r.rolname, r.can]))).toEqual({
      [INTAKE_ROLE]: false,
      [MAIL_ROLE]: false,
      [PURGE_ROLE]: true,
      [OTHER_ROLE]: false,
    });
  });

  it("the other application roles are refused (permission denied, or invisible without schema USAGE)", async () => {
    // intake/mail hold USAGE on the schema but no EXECUTE → 42501; a role with no schema access at
    // all cannot even resolve the name → 42883. Either way the call does not run.
    for (const [role, codes] of [[INTAKE_ROLE, ["42501"]], [MAIL_ROLE, ["42501"]], [OTHER_ROLE, ["42501", "42883"]]] as const) {
      const client = await poolSql.connect();
      try {
        await client.query(`SET ROLE ${role}`);
        const failure = await client.query("SELECT * FROM purge_expired()").then(() => null, (error: { code?: string }) => error);
        expect(failure, role).not.toBeNull();
        expect(codes, role).toContain(failure?.code);
      } finally {
        await client.query("RESET ROLE").catch(() => undefined);
        client.release();
      }
    }
  });

  it("refuses to apply without yulalab.purge_role (fails closed)", async () => {
    const client = await poolSql.connect();
    try {
      await client.query(`BEGIN; SET LOCAL search_path = ${SCHEMA_SQL}; SELECT set_config('yulalab.purge_role', '', true)`);
      await expect(
        client.query(read("../db/migrations/0007_purge_expired_function.sql").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "")),
      ).rejects.toThrow(/yulalab\.purge_role must be set/);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("re-applying the migration is idempotent and keeps the grant boundary", async () => {
    const client = await poolSql.connect();
    try {
      await client.query(`BEGIN; SET LOCAL search_path = ${SCHEMA_SQL}; SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', true)`);
      await client.query(read("../db/migrations/0007_purge_expired_function.sql").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const counts = await callAsPurge("true, now()");
    expect(counts).toHaveProperty("attributions");
  });

  it("the workflow is manual-only, dry-run by default, and holds no secret values", () => {
    const workflow = read("../.github/workflows/purge-db.yml");
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).not.toMatch(/^\s*schedule:/m);
    expect(workflow).not.toMatch(/^\s*pull_request/m);
    expect(workflow).toMatch(/dry_run:[\s\S]*?default:\s*"?true"?/);
    expect(workflow).toMatch(/secrets\.YULA_PURGE_DATABASE_URL/);
    // The connection string reaches the psql step only: not the job env, not the gate step.
    const secretLines = workflow.split("\n").filter((line) => line.includes("secrets.YULA_PURGE_DATABASE_URL"));
    expect(secretLines.filter((line) => /^\s*DATABASE_URL:/.test(line))).toHaveLength(1);
    expect(workflow.indexOf("DATABASE_URL: ${{ secrets")).toBeGreaterThan(workflow.indexOf("name: Run purge_expired"));
    expect(workflow).toMatch(/HAS_SECRET: \$\{\{ secrets\.YULA_PURGE_DATABASE_URL != '' \}\}/);
    // The function is declared SECURITY INVOKER explicitly and a real run refuses a future clock.
    const migration = read("../db/migrations/0007_purge_expired_function.sql");
    expect(migration).toMatch(/^SECURITY INVOKER$/m);
    expect(migration).toMatch(/NOT dry_run AND as_of > now\(\) \+ interval '5 minutes'/);
    expect(workflow).toMatch(/skipping|skipped/i);
    // A secret VALUE must never be written into the file: only the reference form is allowed.
    expect(workflow).not.toMatch(/postgres(ql)?:\/\/[^\s$]*@/);
  });
});
