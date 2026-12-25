import { execFile } from "node:child_process";
import path from "node:path";
import { inspect, promisify } from "node:util";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, deriveDataRequestToken } from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { testDatabaseUrl } from "./attribution-db";
import { FAKE_TEMPLATE_IDS } from "./fake-template-ids";
import { linkOf } from "./request-link";
import { tolerateServerTermination } from "./pool-termination";

/**
 * YL-071: a database of its own with every migration (the repository's runner) and the real roles, and the real routes
 * as separate server instances: each has its own modules and its own connections. An order between two of them is made
 * with locks and waited for in pg_stat_activity, never with a pause. Only the mail provider is imitated (`fetch`).
 */
const ORIGIN = "https://yulalab.com";
export const TOKEN_SECRET = "test-only-token-secret-with-at-least-32-bytes";
export const CREDENTIAL = "test-completion-credential-not-real";
const NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
type RoleName = (typeof NAMES)[number];

export type Answer = { status: number; headers: Record<string, string>; text: string };
export type State = Record<string, string[]>;
export type Instance = Awaited<ReturnType<ReturnType<typeof raceDatabase>["instance"]>>;
export const json = (answer: Answer) => JSON.parse(answer.text) as Record<string, unknown>;
/** The address `request()` gives a row when none is named. */
export const addressOf = (requestId: string) => `${requestId.slice(0, 8)}@example.test`;
/** What the mail to that address carries. */
export const mailedLink = (requestId: string, email = addressOf(requestId)) => linkOf(linkToken(requestId, email), TOKEN_SECRET);
export const linkToken = (requestId: string, email = addressOf(requestId)) => deriveDataRequestToken(requestId, email, TOKEN_SECRET);

export function raceDatabase(prefix: string) {
  const db = `${prefix}_db`;
  const role = Object.fromEntries(NAMES.map((name) => [name, `${prefix}_${name}`])) as Record<RoleName, string>;
  const closers: Array<() => Promise<unknown>> = [];
  const logged: string[] = [];
  /** Every call to the provider; `answer` decides what comes back and may wait. */
  const provider = { mails: [] as string[], answer: async (): Promise<Response> => new Response(null, { status: 202 }) };
  let root: Pool;
  let admin: Pool;
  let closing = false;
  const url = (user?: RoleName) => {
    const parsed = new URL(testDatabaseUrl(prefix));
    parsed.pathname = `/${db}`;
    if (user) Object.assign(parsed, { username: role[user], password: "" });
    if (user === "owner") parsed.searchParams.delete("options");
    return parsed.toString();
  };
  const open = (connectionString: string, max: number) =>
    tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
  const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${Object.values(role).join(", ")}`);
  const sql = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) => (await admin.query(text, values)).rows as T[];

  beforeAll(async () => {
    // This drops a database and roles by name. The host pg itself resolves: a `host` parameter would win over the name in the address.
    expect(["localhost", "127.0.0.1", "::1", "[::1]"]).toContain(new Client({ connectionString: testDatabaseUrl(prefix) }).host);
    root = open(testDatabaseUrl("public"), 1);
    await root.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await dropRoles();
    await root.query(`CREATE DATABASE ${db}`);
    await root.query(`REVOKE TEMPORARY ON DATABASE ${db} FROM PUBLIC`);
    for (const name of NAMES) {
      await root.query(`CREATE ROLE ${role[name]} ${name === "viewowner" ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    }
    await root.query(`ALTER ROLE ${role.count} CONNECTION LIMIT 2; ALTER ROLE ${role.tally} CONNECTION LIMIT 8; ALTER ROLE ${role.count} SET statement_timeout = '10s'`);
    admin = open(url(), 4);
    await admin.query(`CREATE SCHEMA ${prefix} AUTHORIZATION ${role.owner}`);
    await admin.query(`GRANT ${role.viewowner} TO ${role.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
    await promisify(execFile)(process.execPath,
      [path.resolve(import.meta.dirname, "../../scripts/db/migrate.mjs"), "apply", "--throwaway-db", db], { env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
        NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: url("owner"), YULA_MIGRATE_SCHEMA: prefix,
        YULA_MIGRATE_INTAKE_ROLE: role.intake, YULA_MIGRATE_MAIL_ROLE: role.mail, YULA_MIGRATE_PURGE_ROLE: role.purge,
        YULA_MIGRATE_COUNT_ROLE: role.count, YULA_MIGRATE_TALLY_ROLE: role.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: role.viewowner,
      } as NodeJS.ProcessEnv });
    await admin.query(`REVOKE ${role.viewowner} FROM ${role.owner}`);
    // These tests move the site's clock (clockAt), not the database's. Row rules that compare with the database's clock
    // (0020, where it is there) would rightly refuse what is not due there; they have their own tests.
    if ((await admin.query("SELECT 1 FROM pg_trigger WHERE tgrelid = 'data_requests'::regclass AND tgname = 'data_requests_guard'")).rowCount) {
      await admin.query("ALTER TABLE data_requests DISABLE TRIGGER data_requests_guard");
    }
    await admin.query("DROP POLICY IF EXISTS yulalab_purge_due_only ON data_requests; DROP POLICY IF EXISTS yulalab_purge_due_only ON event_outbox");
  }, 180_000);

  afterAll(async () => {
    closing = true;
    await admin?.end();
    await root.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await dropRoles();
    await root.end();
  });

  beforeEach(async () => {
    await admin.query("TRUNCATE leads, lead_consents, data_requests, event_outbox, attributions, request_gate_buckets, request_gate_salts CASCADE");
    await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
    // Rows nobody in these tests may touch.
    await admin.query(`
      INSERT INTO leads (name, email, intent, message, locale, dedupe_key) VALUES ('Ada', 'ada@example.test', 'studio', 'hello', 'tr', repeat('a', 64));
      INSERT INTO lead_consents (lead_id, notice_version, lawful_basis) SELECT id, '2026-01-01', 'consent' FROM leads;
      INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path, purge_at)
        VALUES (1, repeat('a', 64), 'home_primary_cta', 'tr', '/tr', now() + interval '300 days')`);
    const env = {
      YULA_DATABASE_SCHEMA: prefix, YULA_INTAKE_DATABASE_URL: url("intake"), YULA_MAIL_DATABASE_URL: url("mail"),
      YULA_PURGE_DATABASE_URL: url("purge"), NEXT_PUBLIC_SITE_URL: ORIGIN, LEADS_ENABLED: "1", REQUEST_GATE_ENABLED: "1",
      ALTCHA_ENABLED: "", VERCEL: "", YULA_PLATFORM: "cloudflare", YULA_PURGE_ENABLED: "1", CRON_SECRET: "test-cron", MAIL_CRON_SECRET: "test-mail-cron", SENDGRID_API_KEY: "SG.test",
      [DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]: "k1", [DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]: TOKEN_SECRET,
      DATA_REQUEST_COMPLETION_SECRET: CREDENTIAL, DATA_REQUEST_COMPLETION_EXPIRES_AT: "2099-01-01T00:00:00Z",
      ...FAKE_TEMPLATE_IDS,
      ...Object.fromEntries((["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const).map((k) => [MAIL_IDENTITY_ENV[k], APPROVED_MAIL_IDENTITY[k]])),
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    provider.mails.length = logged.length = 0;
    provider.answer = async () => new Response(null, { status: 202 });
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      provider.mails.push(init.body);
      return provider.answer();
    });
    for (const level of ["debug", "log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => { logged.push(`${level}: ${args.map((arg) => (typeof arg === "string" ? arg : inspect(arg))).join(" ")}`); });
    }
  });
  afterEach(async () => {
    vi.useRealTimers();
    // No address, link, request id or credential in any log line of any test.
    expect(logged.filter((line) => /@example|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-|not-real|SG\./.test(line))).toEqual([]);
    await Promise.all(closers.splice(0).map((close) => close()));
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  return {
    sql, provider, logged,

    /** One server: fresh modules, so its own pools, limiter and caches. */
    async instance() {
      vi.resetModules();
      (await import("./fake-template-ids")).installFakeTemplateIds();
      const { resetPool } = await import("@/server/db");
      const [form, lead, staff, purge, mail] = [
        await import("@/app/api/data-request/route"), await import("@/app/api/leads/route"),
        await import("@/app/api/data-request/complete/route"), await import("@/app/api/purge/route"), await import("@/app/api/mail/route"),
      ];
      closers.push(() => Promise.all((["intake", "mail", "purge"] as const).map((name) => resetPool(name))));
      const call = async (route: (request: Request) => Promise<Response>, address: string, bearer?: string, body?: unknown): Promise<Answer> => {
        const response = await route(new Request(`${ORIGIN}${address}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { origin: ORIGIN, "cf-connecting-ip": "203.0.113.7", ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }));
        return { status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() };
      };
      return {
        post: (body: Record<string, unknown>) => call(form.POST, "/api/data-request", undefined, body),
        lead: (body: Record<string, unknown>) => call(lead.POST, "/api/leads", undefined, body),
        complete: (requestId: string, product: string | null = null, bearer = CREDENTIAL) =>
          call(staff.POST, "/api/data-request/complete", bearer, { requestId, assignedTo: "staff-1", product }),
        purge: () => call(purge.GET, "/api/purge", "test-cron"),
        mail: () => call(mail.GET, "/api/mail", "test-mail-cron"),
      };
    },

    /** Everything there is: every row of every table with its version (a write of the same values counts too), every log line, every mail handed to the provider. */
    async state(): Promise<State> {
      const result: State = { logs: [...logged], mails: [...provider.mails] };
      const tables = await sql<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relnamespace = $1::regnamespace AND relkind IN ('r', 'p')", [prefix]);
      expect(tables.length).toBeGreaterThan(7);
      for (const { name } of tables) {
        result[name] = (await sql<{ row: string }>(`SELECT (to_jsonb(t) || jsonb_build_object('version', t.xmin::text))::text AS row FROM ${name} t ORDER BY 1`)).map((r) => r.row);
      }
      return result;
    },

    /** One stored request in the wanted condition, with its verification mail. */
    async request(kind: "queued" | "sent" | "verified" | "completed" | "expired", more: { product?: string; email?: string; ageDays?: number } = {}) {
      const state = kind === "queued" || kind === "sent" ? "pending" : kind === "completed" ? "verified" : kind;
      const [{ id }] = await sql<{ id: string }>("SELECT gen_random_uuid() AS id");
      const { hashDataRequestToken } = await import("@/server/data-request-token");
      const mailed = kind !== "queued";
      await sql(
        `INSERT INTO data_requests (id, email, request_type, product, verification_state, verification_token_hash, verification_token_key_id,
           verification_sent_at, verification_expires_at, verification_queue_expires_at, completed_at, assigned_to, created_at, purge_at)
         SELECT $1, $2, 'delete', $3, $4, $5, 'k1', CASE WHEN $6 THEN at END, CASE WHEN $6 THEN at + interval '24 hours' END, at + interval '30 days',
                CASE WHEN $7 THEN at END, CASE WHEN $7 THEN 'staff-0' END, at, at + interval '30 days'
           FROM (SELECT now() - interval '1 day' * $8 - interval '1 minute' AS at) t`,
        [id, more.email ?? `${id.slice(0, 8)}@example.test`, more.product ?? null, state, state === "pending" ? hashDataRequestToken(linkToken(id)) : null,
          mailed, kind === "completed", more.ageDays ?? 0]);
      await sql(
        `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at, attempts, purge_at)
         SELECT 'data_request_verification', id, '{"locale": "en", "tokenKeyId": "k1"}', created_at, verification_sent_at, (verification_sent_at IS NOT NULL)::int, purge_at FROM data_requests WHERE id = $1`, [id]);
      return id;
    },

    /** Waits until exactly `count` statements of the role wait for a lock. */
    async blocked(name: RoleName, count: number): Promise<void> {
      const end = performance.now() + 20_000;
      for (let n = -1; n !== count;) {
        if (performance.now() > end) throw new Error(`${name}: ${n} waiting, expected ${count}`);
        n = (await sql<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", [role[name]]))[0].n;
      }
    },

    /** Holds a lock while `during` starts the rivals in their order, then lets it go: the first one waiting wins. */
    async holding(lock: string, during: () => Promise<void>): Promise<void> {
      const holder = await admin.connect();
      try {
        await holder.query(`BEGIN; ${lock}`);
        await during();
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    },
  };
}

export const rowLock = (id: string) => `SELECT 1 FROM data_requests WHERE id = '${id}' FOR UPDATE`;

/** Moves the web servers' clock only; timers and the database keep their time. */
export function clockAt(hoursFromNow: number): void {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + hoursFromNow * 3_600_000 });
}

/** The tables, logs and mails in which two states differ. */
export const changed = (before: State, after: State) =>
  Object.keys(after).filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name])).sort();
