import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import { drainOutbox, mailTransport } from "@/server/mail";
import { raiseAlert } from "@/server/mail-admission";
import { resetPool } from "@/server/db";
import { GET } from "@/app/api/mail/route";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";

installFakeTemplateIds();

/**
 * WEB-186 (A-5) and WEB-187 (A-1): closed-mode mail experiments.
 *
 * These pin TODAY'S behaviour of the outbox drain with LEADS_ENABLED unset,
 * against a disposable PostgreSQL schema and a fake SendGrid `fetch` (no
 * network). They change no application code; if the behaviour changes on
 * purpose, these tests are the ones to update.
 */
const SCHEMA = "t_mail_closed_mode";
const ROUTE_SCHEMA = "t_mail_closed_mode_route";
const TEMPLATE = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
const original = { ...process.env };
let pool: Pool;

async function applyMigrations(target: Pool) {
  for (const file of ["0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]) {
    await target.query(readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8"));
  }
}

function configureMail() {
  delete process.env.LEADS_ENABLED;
  process.env.SENDGRID_API_KEY = "SG.fake-test-key";
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
  process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = TEMPLATE;
}

function fakeFetch() {
  return vi.fn(async (_url: unknown, _init?: unknown) => new Response("", { status: 202 }));
}

function sentBodies(fetchMock: ReturnType<typeof fakeFetch>): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse((init as { body: string }).body));
}

let seq = 0;
/** One real lead plus its one pending `lead_internal_route` outbox row. */
async function queueLeadNote(target: Pool, createdAt: string): Promise<string> {
  seq += 1;
  const lead = await target.query(
    `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
     VALUES ('Ada', $1, 'studio', 'hello', 'tr', $2) RETURNING id`,
    [`person${seq}@example.com`, String(seq).padStart(64, "0")],
  );
  const outbox = await target.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
     VALUES ('lead_internal_route', $1, $2::jsonb, $3) RETURNING id`,
    [lead.rows[0].id, JSON.stringify({ receiptId: `YL-${seq}`, route: "studio", intent: "studio" }), createdAt],
  );
  return outbox.rows[0].id as string;
}

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  await applyMigrations(pool);
  await applyMailDrainMigrations(pool);
});

afterAll(async () => {
  await dropSchema(pool, SCHEMA);
});

beforeEach(async () => {
  await pool.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  configureMail();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.env = { ...original };
});

describe("WEB-186 A-5: closed mode, lead_internal_route rows", () => {
  it("a plain lead_internal_route row with no leads parent is dropped, not delivered", async () => {
    const fetchMock = fakeFetch();
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('lead_internal_route', gen_random_uuid(),
               '{"receiptId":"YL-0","route":"studio","intent":"studio"}'::jsonb)`,
    );

    const result = await drainOutbox(pool, mailTransport(fetchMock as unknown as typeof fetch));

    expect(result).toMatchObject({ delivered: 0, dropped: 1, digests: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    const left = await pool.query("SELECT count(*)::int AS n FROM event_outbox");
    expect(left.rows[0].n).toBe(0);
  });
});

describe("WEB-186 A-5(b): the alert row, raised by the REAL intake role", () => {
  const ROLE_SCHEMA = "t_mail_closed_mode_roles";
  const INTAKE_ROLE = "t_mcm_intake";
  const MAIL_ROLE = "t_mcm_mail";
  const PURGE_ROLE = "t_mcm_purge";
  let roleAdmin: Pool;

  beforeAll(async () => {
    roleAdmin = new Pool({ connectionString: testDatabaseUrl(ROLE_SCHEMA), max: 4 });
    const migrationsDir = path.resolve(import.meta.dirname, "../db/migrations");
    const chain = [
      "0001_attribution.sql",
      "0002_leads_consents_outbox.sql",
      "0003_data_request_verification.sql",
    ].map((file) => readFileSync(path.join(migrationsDir, file), "utf8")).join("\n");
    const boundary = readFileSync(path.join(migrationsDir, "0004_access_boundary.sql"), "utf8");
    await roleAdmin.query(`BEGIN;
      DROP SCHEMA IF EXISTS ${ROLE_SCHEMA} CASCADE;
      CREATE SCHEMA ${ROLE_SCHEMA};
      SET LOCAL search_path = ${ROLE_SCHEMA};
      ${chain}
      DROP ROLE IF EXISTS ${INTAKE_ROLE};
      DROP ROLE IF EXISTS ${MAIL_ROLE};
      DROP ROLE IF EXISTS ${PURGE_ROLE};
      CREATE ROLE ${INTAKE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
      CREATE ROLE ${MAIL_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
      CREATE ROLE ${PURGE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
      SELECT set_config('yulalab.runtime_role', '${INTAKE_ROLE}', false);
      SELECT set_config('yulalab.target_schema', '${ROLE_SCHEMA}', false);
      SELECT set_config('yulalab.intake_role', '${INTAKE_ROLE}', false);
      SELECT set_config('yulalab.mail_role', '${MAIL_ROLE}', false);
      SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', false);
      ${boundary}
      COMMIT;`);
    await applyMailDrainMigrations(roleAdmin, MAIL_ROLE);
  });

  afterAll(async () => {
    await roleAdmin.query(`BEGIN;
      DROP SCHEMA IF EXISTS ${ROLE_SCHEMA} CASCADE;
      DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE};
      COMMIT;`);
    await roleAdmin.end();
  });

  it("the intake role CAN insert the alert row (0004 grants it INSERT + SELECT on event_outbox), and the drain then sends one summary mail with the lead-route template", async () => {
    await roleAdmin.query("TRUNCATE event_outbox CASCADE");
    const client = await roleAdmin.connect();
    try {
      await client.query(`SET ROLE ${INTAKE_ROLE}`);
      await raiseAlert(client, new Date());
      await raiseAlert(client, new Date()); // second call adds nothing: one unsent alert at a time
    } finally {
      await client.query("RESET ROLE").catch(() => undefined);
      client.release();
    }
    const raised = await roleAdmin.query("SELECT count(*)::int AS n FROM event_outbox WHERE delivered_at IS NULL");
    expect(raised.rows[0].n).toBe(1);

    // The drain side runs on the schema-owner connection: the mail role is
    // not materialised here (drainOutbox takes a Pool, not a role-switched client).
    const fetchMock = fakeFetch();
    const result = await drainOutbox(roleAdmin, mailTransport(fetchMock as unknown as typeof fetch));

    expect(result).toMatchObject({ delivered: 1, digests: 1, dropped: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [body] = sentBodies(fetchMock);
    expect(body.template_id).toBe(TEMPLATE);
    const pending = await roleAdmin.query("SELECT count(*)::int AS n FROM event_outbox WHERE delivered_at IS NULL");
    expect(pending.rows[0].n).toBe(0);
  });
});

describe("WEB-187 A-1: two pending rows of the same type, one drain run", () => {
  it("one drainOutbox run consumes both rows, not only one", async () => {
    const fetchMock = fakeFetch();
    const first = await queueLeadNote(pool, "2026-12-01T10:00:00Z");
    const second = await queueLeadNote(pool, "2026-12-01T10:05:00Z");

    const result = await drainOutbox(pool, mailTransport(fetchMock as unknown as typeof fetch));

    expect(result).toMatchObject({ delivered: 2, remaining: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const rows = await pool.query(
      "SELECT id, delivered_at IS NOT NULL AS done FROM event_outbox WHERE id = ANY($1::uuid[])",
      [[first, second]],
    );
    expect(rows.rows.map((r) => r.done)).toEqual([true, true]);
  });

  it("the second row ends delivered with its attempts untouched", async () => {
    const fetchMock = fakeFetch();
    await queueLeadNote(pool, "2026-12-01T10:00:00Z");
    const second = await queueLeadNote(pool, "2026-12-01T10:05:00Z");

    await drainOutbox(pool, mailTransport(fetchMock as unknown as typeof fetch));

    const { rows } = await pool.query(
      "SELECT delivered_at IS NOT NULL AS done, attempts FROM event_outbox WHERE id = $1",
      [second],
    );
    expect(rows[0]).toEqual({ done: true, attempts: 0 });
  });

  it("the /api/mail route, which the scheduler calls, behaves the same: two rows, two sends, one run", async () => {
    const routePool = await createIsolatedSchema(ROUTE_SCHEMA);
    try {
      await applyMigrations(routePool);
      await applyMailDrainMigrations(routePool);
      await queueLeadNote(routePool, "2026-12-01T10:00:00Z");
      await queueLeadNote(routePool, "2026-12-01T10:05:00Z");

      process.env.CRON_SECRET = "s3cret";
      process.env.YULA_DATABASE_SCHEMA = ROUTE_SCHEMA;
      process.env.YULA_INTAKE_DATABASE_URL = "postgres://intake-test@invalid.invalid/yula";
      const login = new URL(testDatabaseUrl(ROUTE_SCHEMA));
      login.username = process.env.USER ?? "postgres";
      process.env.YULA_MAIL_DATABASE_URL = login.toString();
      process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
      const fetchMock = fakeFetch();
      vi.stubGlobal("fetch", fetchMock);

      const response = await GET(
        new Request("https://yulalab.com/api/mail", { headers: { authorization: "Bearer s3cret" } }),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ delivered: 2, remaining: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const left = await routePool.query("SELECT count(*)::int AS n FROM event_outbox WHERE delivered_at IS NULL");
      expect(left.rows[0].n).toBe(0);
    } finally {
      await resetPool("mail");
      await dropSchema(routePool, ROUTE_SCHEMA);
    }
  });
});
