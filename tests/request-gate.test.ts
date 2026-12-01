import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./helpers/attribution-db";
import {
  consumeRequestGate,
  gateKey,
  GATE_RULES,
  RequestGateUnavailableError,
  requestGateEnabled,
  sweepExpiredRequestGates,
  type GateRule,
} from "@/server/request-gate";

/**
 * WEB-059 P1: the durable counter, against a REAL Postgres with the real 0004
 * role boundary and 0007 applied on top — the grants and RLS are the claim, so
 * they are exercised as the actual intake / mail / purge roles.
 */
const SCHEMA = "t_request_gate";
const ORIGIN = "https://yulalab.com";
const INTAKE = "t_request_gate_intake";
const MAIL = "t_request_gate_mail";
const PURGE = "t_request_gate_purge";
const migration = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${name}`), "utf8");
const roleUrl = (role: string) => {
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = role;
  return url.toString();
};

let admin: Pool;
let intake: Pool;
let mail: Pool;
let purge: Pool;

const GUCS = `
  SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
  SELECT set_config('yulalab.intake_role', '${INTAKE}', false);
  SELECT set_config('yulalab.mail_role', '${MAIL}', false);
  SELECT set_config('yulalab.purge_role', '${PURGE}', false);`;

async function applyBoundary() {
  await admin.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA};
    ${GUCS}
    ${["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql", "0004_access_boundary.sql"].map(migration).join("\n")}
    COMMIT;`);
}

async function apply0007() {
  await admin.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA};
    ${GUCS}
    ${migration("0007_request_gate.sql")}
    COMMIT;`);
}

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 2 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  for (const role of [INTAKE, MAIL, PURGE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await applyBoundary();
  await apply0007();
  intake = new Pool({ connectionString: roleUrl(INTAKE), max: 20, options: `-c search_path=${SCHEMA}` });
  mail = new Pool({ connectionString: roleUrl(MAIL), max: 1, options: `-c search_path=${SCHEMA}` });
  purge = new Pool({ connectionString: roleUrl(PURGE), max: 1, options: `-c search_path=${SCHEMA}` });
});

afterAll(async () => {
  await Promise.all([intake.end(), mail.end(), purge.end()]);
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query("TRUNCATE request_gate_buckets");
});

const T0 = new Date("2026-12-01T10:00:00.000Z");
const RULE: GateRule = { scope: "t_rule", limit: 3, windowSeconds: 3600 };
const never = () => 1; // random() never triggers the sweep

describe("0007 migration", () => {
  it("creates the table, marks it, and is safe to apply twice", async () => {
    await apply0007();
    await apply0007();
    const { rows } = await admin.query(
      `SELECT obj_description('${SCHEMA}.request_gate_buckets'::regclass) AS note`,
    );
    expect(rows[0].note).toBe("yulalab:migration=0007:request-gate");
  });

  it("refuses to run before the 0004 boundary exists", async () => {
    const bare = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 1 });
    await bare.query("DROP SCHEMA IF EXISTS t_request_gate_bare CASCADE; CREATE SCHEMA t_request_gate_bare");
    try {
      await expect(
        bare.query(`BEGIN;
          SET LOCAL search_path = t_request_gate_bare;
          SELECT set_config('yulalab.intake_role', '${INTAKE}', false);
          SELECT set_config('yulalab.mail_role', '${MAIL}', false);
          SELECT set_config('yulalab.purge_role', '${PURGE}', false);
          ${migration("0007_request_gate.sql")}`),
      ).rejects.toThrow(/0001-0004 access boundary/);
    } finally {
      await bare.query("ROLLBACK").catch(() => undefined);
      await bare.query("DROP SCHEMA IF EXISTS t_request_gate_bare CASCADE");
      await bare.end();
    }
  });

  it("caps a row's lifetime at 48 hours in the table itself", async () => {
    const insert = (hours: number) =>
      admin.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         VALUES (repeat('a', 64), 't', now(), 1, now() + interval '${hours} hours')`,
      );
    await expect(insert(49)).rejects.toMatchObject({ code: "23514" });
    await insert(48);
  });

  it("rejects a key that is not a hex digest (an IP cannot be written by mistake)", async () => {
    await expect(
      admin.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         VALUES ('203.0.113.7', 't', now(), 1, now() + interval '1 hour')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("gives the mail role nothing, the purge role read+delete, intake no TRUNCATE", async () => {
    await consumeRequestGate(intake, "203.0.113.7", [RULE], { now: new Date(), random: never });
    await expect(mail.query("SELECT 1 FROM request_gate_buckets")).rejects.toMatchObject({ code: "42501" });
    await expect(mail.query("DELETE FROM request_gate_buckets")).rejects.toMatchObject({ code: "42501" });
    await expect(intake.query("TRUNCATE request_gate_buckets")).rejects.toMatchObject({ code: "42501" });
    await expect(
      purge.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         VALUES (repeat('b', 64), 't', now(), 1, now() + interval '1 hour')`,
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(purge.query("UPDATE request_gate_buckets SET hits = 9")).rejects.toMatchObject({ code: "42501" });
    expect((await purge.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(1);
    expect((await purge.query("DELETE FROM request_gate_buckets")).rowCount).toBe(1);
  });

  it("lets intake delete only EXPIRED rows (RLS), never a live counter", async () => {
    await admin.query(
      `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES
         (repeat('c', 64), 't', now() - interval '2 hours', 1, now() - interval '1 hour'),
         (repeat('d', 64), 't', now(), 1, now() + interval '1 hour')`,
    );
    const deleted = await intake.query("DELETE FROM request_gate_buckets");
    expect(deleted.rowCount).toBe(1);
    const left = await admin.query("SELECT key FROM request_gate_buckets");
    expect(left.rows).toEqual([{ key: "d".repeat(64) }]);
  });
});

describe("consumeRequestGate", () => {
  it("allows exactly `limit` requests in a window and refuses the next with Retry-After", async () => {
    for (let i = 1; i <= 3; i += 1) {
      const d = await consumeRequestGate(intake, "198.51.100.1", [RULE], { now: T0, random: never });
      expect(d.allowed, `hit ${i}`).toBe(true);
    }
    const later = new Date(T0.getTime() + 600_000);
    const refused = await consumeRequestGate(intake, "198.51.100.1", [RULE], { now: later, random: never });
    expect(refused).toEqual({ allowed: false, scope: "t_rule", retryAfterSeconds: 3000 });
    // Another subject is unaffected.
    expect((await consumeRequestGate(intake, "198.51.100.2", [RULE], { now: later, random: never })).allowed).toBe(true);
  });

  it("starts a fresh window once the old one has expired", async () => {
    for (let i = 0; i < 4; i += 1) await consumeRequestGate(intake, "198.51.100.3", [RULE], { now: T0, random: never });
    const after = new Date(T0.getTime() + 3600_000 + 1_000);
    expect((await consumeRequestGate(intake, "198.51.100.3", [RULE], { now: after, random: never })).allowed).toBe(true);
    const { rows } = await admin.query("SELECT hits FROM request_gate_buckets");
    expect(rows).toEqual([{ hits: 1 }]);
  });

  it("serialises 60 concurrent requests: exactly `limit` are allowed", async () => {
    const rule: GateRule = { scope: "t_race", limit: 10, windowSeconds: 3600 };
    const results = await Promise.all(
      Array.from({ length: 60 }, () => consumeRequestGate(intake, "198.51.100.4", [rule], { now: T0, random: never, timeoutMs: 30_000 })),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => !r.allowed)).toHaveLength(50);
    const { rows } = await admin.query("SELECT hits FROM request_gate_buckets");
    expect(rows).toEqual([{ hits: 60 }]);
  });

  it("rolls over at UTC midnight: the pseudonym changes, so the count restarts", async () => {
    const rule: GateRule = { scope: "t_day", limit: 2, windowSeconds: 86_400 };
    const lateDay1 = new Date("2026-12-01T23:59:58.000Z");
    const earlyDay2 = new Date("2026-12-02T00:00:02.000Z");
    expect((await consumeRequestGate(intake, "198.51.100.5", [rule], { now: lateDay1, random: never })).allowed).toBe(true);
    expect((await consumeRequestGate(intake, "198.51.100.5", [rule], { now: lateDay1, random: never })).allowed).toBe(true);
    expect((await consumeRequestGate(intake, "198.51.100.5", [rule], { now: lateDay1, random: never })).allowed).toBe(false);
    // Four seconds later the same client is on a new day's key.
    expect((await consumeRequestGate(intake, "198.51.100.5", [rule], { now: earlyDay2, random: never })).allowed).toBe(true);
    const { rows } = await admin.query("SELECT key, hits FROM request_gate_buckets ORDER BY hits DESC");
    expect(rows).toHaveLength(2);
    expect(rows[0].key).not.toBe(rows[1].key);
  });

  it("counts against every rule and refuses on the first that is exceeded", async () => {
    const day: GateRule = { scope: "t_both_day", limit: 1, windowSeconds: 86_400 };
    const hour: GateRule = { scope: "t_both_hour", limit: 5, windowSeconds: 3600 };
    expect((await consumeRequestGate(intake, "198.51.100.6", [hour, day], { now: T0, random: never })).allowed).toBe(true);
    const second = await consumeRequestGate(intake, "198.51.100.6", [hour, day], { now: T0, random: never });
    expect(second).toMatchObject({ allowed: false, scope: "t_both_day" });
  });

  it("stores no raw IP and no address anywhere in the table or its row text", async () => {
    const ip = "203.0.113.77";
    await consumeRequestGate(intake, ip, [RULE, GATE_RULES.leadIpDay], { now: T0, random: never });
    const { rows } = await admin.query("SELECT t::text AS row FROM request_gate_buckets t");
    expect(rows).toHaveLength(2);
    for (const { row } of rows) {
      expect(row).not.toContain(ip);
      expect(row).not.toContain("203.0.113");
    }
    const { rows: shape } = await admin.query("SELECT key, scope, expires_at - window_start AS life FROM request_gate_buckets");
    for (const r of shape) {
      expect(r.key).toMatch(/^[0-9a-f]{64}$/);
      expect(r.life.hours ?? 0).toBeLessThanOrEqual(48);
    }
  });

  it("sweeps expired rows on the request path and via the explicit sweep", async () => {
    await admin.query(
      `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
       VALUES (repeat('e', 64), 't', now() - interval '3 hours', 1, now() - interval '2 hours')`,
    );
    await consumeRequestGate(intake, "198.51.100.7", [RULE], { now: new Date(), random: () => 0 });
    const { rows } = await admin.query("SELECT key FROM request_gate_buckets");
    expect(rows.map((r) => r.key)).not.toContain("e".repeat(64));
    expect(rows).toHaveLength(1);

    await admin.query(
      `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
       VALUES (repeat('f', 64), 't', now() - interval '3 hours', 1, now() - interval '2 hours')`,
    );
    expect(await sweepExpiredRequestGates(intake, new Date())).toBe(1);
  });

  it("fails closed with a name-only error when the database cannot answer", async () => {
    const broken = { query: () => Promise.reject(new Error("connect ECONNREFUSED 203.0.113.9:5432")) };
    const error = await consumeRequestGate(broken, "203.0.113.9", [RULE], { now: T0 }).catch((e) => e);
    expect(error).toBeInstanceOf(RequestGateUnavailableError);
    expect(String(error.message)).not.toContain("203.0.113");
  });

  it("fails closed when the query hangs past the time budget", async () => {
    const hung = { query: () => new Promise(() => undefined) };
    await expect(
      consumeRequestGate(hung as never, "198.51.100.8", [RULE], { now: T0 }),
    ).rejects.toBeInstanceOf(RequestGateUnavailableError);
  });

  it("rejects a window the table would refuse before touching the database", async () => {
    const query = vi.fn();
    await expect(
      consumeRequestGate({ query } as never, "198.51.100.9", [{ scope: "t", limit: 1, windowSeconds: 49 * 3600 }], { now: T0 }),
    ).rejects.toBeInstanceOf(RequestGateUnavailableError);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("gateKey", () => {
  it("is a stable digest that differs by scope, subject, day and secret", () => {
    const base = gateKey("lead_ip_hour", "203.0.113.7", T0, "");
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(base).toBe(gateKey("lead_ip_hour", "203.0.113.7", new Date(T0.getTime() + 3_600_000), ""));
    expect(base).not.toBe(gateKey("lead_ip_day", "203.0.113.7", T0, ""));
    expect(base).not.toBe(gateKey("lead_ip_hour", "203.0.113.8", T0, ""));
    expect(base).not.toBe(gateKey("lead_ip_hour", "203.0.113.7", new Date("2026-12-02T10:00:00Z"), ""));
    expect(base).not.toBe(gateKey("lead_ip_hour", "203.0.113.7", T0, "server-secret"));
    expect(base).not.toContain("203");
  });

  it("is off unless the flag is exactly 1", () => {
    expect(requestGateEnabled({})).toBe(false);
    expect(requestGateEnabled({ REQUEST_GATE_ENABLED: "true" })).toBe(false);
    expect(requestGateEnabled({ REQUEST_GATE_ENABLED: "1" })).toBe(true);
  });
});

describe("POST /api/leads with the durable gate", () => {
  let counter = 0;
  const lead = (overrides: Record<string, unknown> = {}) => ({
    name: "Kaan",
    email: "someone@example.com",
    intent: "product",
    message: `Gate test message ${(counter += 1)}`,
    locale: "tr",
    consent: true,
    website: "",
    ...overrides,
  });
  async function post(payload: unknown, ip: string) {
    const { POST } = await import("@/app/api/leads/route");
    return POST(
      new Request(`${ORIGIN}/api/leads`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip },
        body: JSON.stringify(payload),
      }),
    );
  }

  beforeEach(async () => {
    await admin.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
    process.env.YULA_DATABASE_SCHEMA = SCHEMA;
    process.env.YULA_INTAKE_DATABASE_URL = roleUrl(INTAKE);
    process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
    process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
    process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
    process.env.LEADS_ENABLED = "1";
    process.env.REQUEST_GATE_ENABLED = "1";
    const { resetRateLimit } = await import("@/server/rate-limit");
    resetRateLimit();
  });

  afterEach(async () => {
    const { resetPool } = await import("@/server/db");
    await resetPool("intake");
    for (const key of [
      "YULA_INTAKE_DATABASE_URL",
      "YULA_MAIL_DATABASE_URL",
      "YULA_PURGE_DATABASE_URL",
      "YULA_DATABASE_SCHEMA",
      "LEADS_ENABLED",
      "REQUEST_GATE_ENABLED",
    ]) {
      delete process.env[key];
    }
  });

  it("answers the 6th lead from one IP in an hour with 429, the contact address and Retry-After", async () => {
    for (let i = 1; i <= 5; i += 1) {
      expect((await post(lead(), "203.0.113.31")).status, `lead ${i}`).toBe(201);
    }
    const refused = await post(lead(), "203.0.113.31");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited", contact: "yula@yulalab.com" });
    const retry = Number(refused.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(3600);
    // The refused request stored nothing.
    expect((await admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(5);
    // A different client is not affected, and no raw IP reached the table.
    expect((await post(lead(), "203.0.113.32")).status).toBe(201);
    const { rows } = await admin.query("SELECT t::text AS row FROM request_gate_buckets t");
    expect(rows.every((r) => !r.row.includes("203.0.113"))).toBe(true);
  });

  it("survives a cold start: the in-memory limiter is gone, the counter is not", async () => {
    const { resetRateLimit } = await import("@/server/rate-limit");
    for (let i = 1; i <= 5; i += 1) await post(lead(), "203.0.113.33");
    resetRateLimit(); // a fresh serverless instance
    expect((await post(lead(), "203.0.113.33")).status).toBe(429);
  });

  it("does not count a honeypot submission", async () => {
    for (let i = 0; i < 10; i += 1) {
      expect((await post(lead({ website: "http://spam" }), "203.0.113.34")).status).toBe(201);
    }
    expect((await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
    for (let i = 1; i <= 5; i += 1) expect((await post(lead(), "203.0.113.34")).status).toBe(201);
  });

  it("is a no-op while the flag is off", async () => {
    delete process.env.REQUEST_GATE_ENABLED;
    for (let i = 1; i <= 8; i += 1) expect((await post(lead(), "203.0.113.35")).status).toBe(201);
    expect((await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
  });

  it("fails closed with 503 and stores no lead when the counter table is unreachable", async () => {
    await admin.query("ALTER TABLE request_gate_buckets RENAME TO request_gate_buckets_off");
    try {
      const res = await post(lead(), "203.0.113.36");
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "storage_unavailable" });
      expect((await admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(0);
    } finally {
      await admin.query("ALTER TABLE request_gate_buckets_off RENAME TO request_gate_buckets");
    }
  });
});
