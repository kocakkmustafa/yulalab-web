import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createAltchaChallenge } from "@/server/altcha";
import { claimOnce } from "@/server/once-claim";
import { encodePayload, solveChallenge } from "@/lib/forms/altcha-client";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { ORIGIN, SECRET_EMAIL, SECRET_MESSAGE, SECRET_NAME, leadBody, loggedText, send } from "./helpers/forms-requests";

/**
 * YL-072, database half: every check of /api/leads switched on together (proof,
 * durable quota, dedupe) as the real intake role, against repeat, parallel use,
 * the quota edge and a wrong clock. Each check alone is in altcha.test.ts and
 * request-gate.test.ts.
 */
const SCHEMA = "t_intake_abuse";
const ROLES = { intake: "t_intake_abuse_i", mail: "t_intake_abuse_m", purge: "t_intake_abuse_p" };
const CONTACT = "support@yulalab.com";
const T0 = new Date("2026-12-01T10:00:00.000Z").getTime();
const HOUR = 3_600_000;
let admin: Pool;
let logs: Array<ReturnType<typeof vi.spyOn>>;

const sql = (name: string) => readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${name}`), "utf8");
const at = (ms: number) => vi.setSystemTime(new Date(T0 + ms));

async function proof(): Promise<string> {
  const challenge = (await createAltchaChallenge("lead")) as never;
  return encodePayload(challenge, await solveChallenge(challenge));
}
/** A lead from a PLATFORM address (Netlify context), the only one the durable gate trusts there. */
async function post(overrides: Record<string, unknown>, ip = "203.0.113.5") {
  vi.stubGlobal("Netlify", { context: { ip } });
  return send("leads", leadBody(overrides));
}
const leads = async () => (await admin.query("SELECT 1 FROM leads")).rowCount;

vi.setConfig({ testTimeout: 60_000 });

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 2 });
  const names = Object.values(ROLES);
  await admin.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    DROP ROLE IF EXISTS ${names.join(", ")};
    CREATE SCHEMA ${SCHEMA};
    SET LOCAL search_path = ${SCHEMA};
    ${names.map((r) => `CREATE ROLE ${r} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;`).join("\n")}
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
    SELECT set_config('yulalab.intake_role', '${ROLES.intake}', false);
    SELECT set_config('yulalab.mail_role', '${ROLES.mail}', false);
    SELECT set_config('yulalab.purge_role', '${ROLES.purge}', false);
    ${["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql", "0004_access_boundary.sql", "0009_request_gate.sql"].map(sql).join("\n")}
    COMMIT;`);
});

afterAll(async () => {
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${Object.values(ROLES).join(", ")}`);
  await admin.end();
});

beforeEach(async () => {
  logs = (["error", "warn", "log", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  await admin.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
  await admin.query("TRUNCATE request_gate_buckets, request_gate_salts");
  const intake = new URL(testDatabaseUrl(SCHEMA));
  intake.username = ROLES.intake;
  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", intake.toString());
  vi.stubEnv("YULA_MAIL_DATABASE_URL", "postgres://mail-test@invalid.invalid/yula");
  vi.stubEnv("YULA_PURGE_DATABASE_URL", "postgres://purge-test@invalid.invalid/yula");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", ORIGIN);
  vi.stubEnv("LEADS_ENABLED", "1");
  vi.stubEnv("REQUEST_GATE_ENABLED", "1");
  vi.stubEnv("ALTCHA_ENABLED", "1");
  vi.stubEnv("ALTCHA_HMAC_KEY", "test-only-altcha-key-INTAKE-0123456789abcdef-0123456789");
  (await import("@/server/rate-limit")).resetRateLimit();
  (await import("@/server/request-gate")).resetRequestGateCache();
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});

afterEach(async () => {
  vi.useRealTimers();
  await (await import("@/server/db")).resetPool("intake");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the same request again", () => {
  it("6 at once with ONE proof: one is stored, the others get the plain 403 with the address", async () => {
    const altcha = await proof();
    const answers = await Promise.all(Array.from({ length: 6 }, () => post({ altcha })));
    expect(answers.map((r) => r.status).sort()).toEqual([201, 403, 403, 403, 403, 403]);
    const refused = answers.find((r) => r.status === 403)!;
    expect(await refused.json()).toEqual({ error: "challenge", contact: CONTACT });
    expect(await leads()).toBe(1);
  });

  it("one proof on 6 server instances at once (6 separate connections): exactly one wins", async () => {
    // The routes above share one connection (max: 1), so the race itself needs its own pools.
    const pools = Array.from({ length: 6 }, () => new Pool({ connectionString: process.env.YULA_INTAKE_DATABASE_URL, max: 1 }));
    try {
      await Promise.all(pools.map((pool) => pool.query("SELECT 1")));
      const now = new Date();
      const wins = await Promise.all(pools.map((pool) => claimOnce(pool, "altcha_used", "a".repeat(64), 300, { now })));
      expect(wins.filter(Boolean)).toHaveLength(1);
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
  });

  it("a retry with a NEW proof (a lost answer) returns the first receipt and stores nothing twice", async () => {
    const first = await post({ altcha: await proof() });
    const again = await post({ altcha: await proof() });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(await again.json()).toEqual(await first.json());
    expect(await leads()).toBe(1);
  });

  it("an altered proof (one step off) is refused and does not use up the real one", async () => {
    const altcha = await proof();
    const payload = JSON.parse(Buffer.from(altcha, "base64").toString("utf8"));
    payload.solution.counter += 1;
    expect((await post({ altcha: Buffer.from(JSON.stringify(payload)).toString("base64") })).status).toBe(403);
    expect((await post({ altcha })).status).toBe(201);
  });
});

describe("the quota edge", () => {
  it("3 in an hour pass even in parallel, the 4th waits, and the next hour is open again", async () => {
    const proofs = await Promise.all(Array.from({ length: 4 }, proof));
    const answers = await Promise.all(proofs.map((altcha, i) => post({ altcha, message: `Question ${i}` })));
    expect(answers.map((r) => r.status).sort()).toEqual([201, 201, 201, 429]);
    const refused = answers.find((r) => r.status === 429)!;
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect(await refused.json()).toEqual({ error: "rate_limited", contact: CONTACT });

    // Same 4 hits, one hour later (the day rule still has room for one).
    at(HOUR);
    expect((await post({ altcha: await proof(), message: "Next hour" })).status).toBe(201);
    expect((await post({ altcha: await proof(), message: "Sixth today" })).status).toBe(429);
    // The day rule ends with the UTC day.
    at(14 * HOUR);
    expect((await post({ altcha: await proof(), message: "Next day" })).status).toBe(201);
    expect(await leads()).toBe(5);
  });

  it("the stored counter and the logs hold no address, mail or text", async () => {
    for (let i = 0; i < 4; i += 1) await post({ altcha: await proof(), message: `${SECRET_MESSAGE} ${i}` });
    const rows = JSON.stringify((await admin.query("SELECT * FROM request_gate_buckets")).rows);
    expect(rows).toContain("lead_ip_hour");
    for (const secret of ["203.0.113.5", SECRET_EMAIL, SECRET_NAME, SECRET_MESSAGE]) {
      expect(rows).not.toContain(secret);
      expect(loggedText(...(logs as never[]))).not.toContain(secret);
    }
  });
});

describe("a clock that is wrong", () => {
  it.each([
    ["jumped ahead past the proof's life", 301_000],
    ["fell back before the proof can have been issued", -61_000],
  ])("%s: 403 with the address, nothing stored, no quota used", async (_label, shift) => {
    const altcha = await proof();
    at(shift);
    const res = await post({ altcha });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "challenge", contact: CONTACT });
    expect(await leads()).toBe(0);
    expect((await admin.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(0);
  });
});
