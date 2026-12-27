import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/mail/route";
import { CLOSE_LIMIT_MS } from "@/server/database-scope";
import { resetPool } from "@/server/db";
import { readJobAges } from "@/server/job-ages";
import { drainOutbox, settleMailEvents } from "@/server/mail";
import { DRAIN_CONNECT_TIMEOUT_MS, DRAIN_DB_TIMEOUT_MS, DRAIN_TIME_BUDGET_MS, isConnectFailure } from "@/server/mail-budget";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { REQUEST_TIMEOUT_MS } from "../workers/mail-trigger/src/index";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";

/**
 * YL-110: the mail run and a connection that takes its time. The real route, the site's own pool and a real PostgreSQL behind
 * a relay that holds back the opening of each connection. Only the provider is played. The pool is closed after each run, as
 * on the Worker, where no connection outlives its request.
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
installFakeTemplateIds();

const provider = vi.hoisted(() => ({ transport: undefined as unknown }));
vi.mock("@/server/mail-transport", () => ({ mailTransport: () => provider.transport }));

const SCHEMA = "t_mail_drain_connect";
const [INTAKE, MAIL, PURGE] = ["t_mdc_intake", "t_mdc_mail", "t_mdc_purge"];
const SECRET = "fixture-only-mail-run-secret";
const relay = { openAfterMs: 0, opened: 0, port: 0 };
const sockets = new Set<net.Socket>();
let admin: Pool;
let server: net.Server;
let mails: ReturnType<typeof syntheticMailProvider>;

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
  // The disk of the test machine has no say in these times.
  await admin.query(`ALTER ROLE ${MAIL} SET synchronous_commit = off`);
  const target = new URL(testDatabaseUrl(SCHEMA));
  server = net.createServer((site) => {
    relay.opened += 1;
    sockets.add(site);
    site.pause();
    site.on("error", () => {}).on("close", () => sockets.delete(site));
    setTimeout(() => {
      if (site.destroyed) return;
      const database = net.connect(Number(target.port || 5432), target.hostname.replace(/^\[|\]$/g, ""));
      database.on("error", () => {}).on("close", () => site.destroy());
      site.on("close", () => database.destroy());
      site.pipe(database).pipe(site);
    }, relay.openAfterMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  relay.port = (server.address() as net.AddressInfo).port;
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  server.close();
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
  const url = Object.assign(new URL(testDatabaseUrl(SCHEMA)), { hostname: "127.0.0.1", port: String(relay.port), username: MAIL });
  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_MAIL_DATABASE_URL", url.toString());
  for (const other of ["INTAKE", "PURGE"]) vi.stubEnv(`YULA_${other}_DATABASE_URL`, "");
  vi.stubEnv("MAIL_CRON_SECRET", SECRET);
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) {
    vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
  }
  vi.stubEnv("SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR", FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR);
  vi.spyOn(console, "error").mockImplementation(() => {});
  mails = syntheticMailProvider({ withLookup: false });
  provider.transport = mails.transport;
});

afterEach(async () => {
  await resetPool("mail");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A note that has waited 40 minutes. */
async function queueNote(): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `WITH lead AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
       VALUES ('Ada', 'a@example.com', 'studio', 'hello', 'tr', md5(random()::text) || md5(random()::text)) RETURNING id)
     INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
     SELECT 'lead_internal_route', id, '{"receiptId":"YL-1","route":"studio","intent":"studio"}'::jsonb, now() - interval '40 minutes' FROM lead
     RETURNING id`);
  return rows[0].id;
}
const row = async (id: string) =>
  (await admin.query("SELECT attempts, send_started_at IS NOT NULL AS started, delivered_at IS NOT NULL AS delivered FROM event_outbox WHERE id = $1", [id])).rows[0];
const leaseHeld = async () => (await admin.query("SELECT owner IS NOT NULL AS held FROM mail_drain_lease")).rows[0].held;

async function run(openAfterMs: number) {
  Object.assign(relay, { openAfterMs, opened: 0 });
  const started = performance.now();
  const response = await GET(new Request("https://example.invalid/api/mail", { headers: { authorization: `Bearer ${SECRET}` } }));
  const tookMs = performance.now() - started;
  const body = await response.json();
  await resetPool("mail");
  return { status: response.status, body, tookMs, opened: relay.opened };
}

const NO_CONNECTION = "mail drain got no connection to the database: what was not sent waits for the next run";
const WAITS = { attempts: 0, started: false, delivered: false };

describe("a mail run whose connection takes its time", () => {
  // The last one is past the 4 s after which the run used to give up.
  it.each([1_500, 3_000, 4_200])("%i ms: the mail leaves, over one connection", async (ms) => {
    const id = await queueNote();
    const result = await run(ms);
    expect(result).toMatchObject({ status: 200, opened: 1, body: { delivered: 1, remaining: 0, aborted: false, connectFailed: false } });
    expect([mails.deliveredTo(id), (await row(id)).delivered, await leaseHeld()]).toEqual([1, true, false]);
  });

  it("6 s: the run ends after 5 s, says why with a 503, and leaves the mail as it was", async () => {
    const id = await queueNote();
    const result = await run(6_000);
    expect(result).toMatchObject({ status: 503, body: { delivered: 0, uncertain: 0, remaining: null, aborted: true, connectFailed: true } });
    expect(result.tookMs).toBeGreaterThan(DRAIN_CONNECT_TIMEOUT_MS - 100);
    expect(result.tookMs).toBeLessThan(DRAIN_CONNECT_TIMEOUT_MS + 1_000);
    expect(console.error).toHaveBeenCalledWith(NO_CONNECTION);
    expect([mails.attempts.length, await row(id), await leaseHeld()]).toEqual([0, WAITS, false]);
  });

  it("three runs without a connection, then a good one: each is seen, the alarm sees the mail, and it leaves once", async () => {
    const id = await queueNote();
    for (let n = 0; n < 3; n += 1) {
      expect(await run(6_000)).toMatchObject({ status: 503, body: { connectFailed: true, delivered: 0 } });
      expect(await row(id)).toEqual(WAITS);
    }
    // What /api/health/jobs answers and the alarm compares with its 30 minutes (docs/operations/job-alarms.md).
    expect((await readJobAges(admin, true)).mail).toMatchObject({ waiting: 40, held: null });
    expect(await run(3_000)).toMatchObject({ status: 200, body: { connectFailed: false, delivered: 1, remaining: 0 } });
    expect(await run(0)).toMatchObject({ status: 200, body: { delivered: 0, remaining: 0 } });
    expect([mails.attempts.length, mails.deliveredTo(id)]).toEqual([1, 1]);
    expect((await readJobAges(admin, true)).mail.waiting).toBeNull();
  });
});

describe("the sum of the times", () => {
  it("connecting, the run, giving the lease back and closing the connection end at least 2 s before the timers give up", () => {
    const workflow = readFileSync(path.resolve(import.meta.dirname, "../.github/workflows/mail-drain.yml"), "utf8");
    const timers = Math.min(REQUEST_TIMEOUT_MS, Number(/--max-time (\d+)/.exec(workflow)?.[1]) * 1_000);
    expect(DRAIN_CONNECT_TIMEOUT_MS).toBeLessThan(DRAIN_TIME_BUDGET_MS); // It is part of the run's 20 s.
    expect(DRAIN_TIME_BUDGET_MS + 2 * DRAIN_DB_TIMEOUT_MS + CLOSE_LIMIT_MS + 2_000).toBeLessThanOrEqual(timers);
  });

  it("a run that has no time left for its first mail is no good run", async () => {
    const id = await queueNote();
    const pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 1 });
    try {
      const result = await drainOutbox(pool, mails.transport, undefined, performance.now() + 14_000);
      expect(result).toMatchObject({ budgetExhausted: true, aborted: true, connectFailed: false, delivered: 0, remaining: 1 });
      expect([mails.attempts.length, await row(id)]).toEqual([0, WAITS]);
    } finally {
      await pool.end();
    }
  });

  it("the provider's own report still waits one second only", async () => {
    const started = performance.now();
    const error = await settleMailEvents({ connect: () => new Promise(() => {}) }, []).catch((e: unknown) => e);
    expect(isConnectFailure(error)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
