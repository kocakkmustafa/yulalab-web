import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createAltchaChallenge } from "@/server/altcha";
import { claimOnce } from "@/server/once-claim";
import { ipCounterSubject, ipNetworkSubjects } from "@/server/rate-limit";
import { consumeRequestGate, GATE_RULES, gateKey } from "@/server/request-gate";
import { encodePayload, solveChallenge } from "@/lib/forms/altcha-client";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { ORIGIN, SECRET_EMAIL, SECRET_MESSAGE, SECRET_NAME, dsrBody, leadBody, loggedText, send } from "./helpers/forms-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";

installFakeTemplateIds();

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

async function proof(purpose: "lead" | "data_request" = "lead"): Promise<string> {
  const challenge = (await createAltchaChallenge(purpose)) as never;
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
    const proofs = await Promise.all(Array.from({ length: 4 }, () => proof()));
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

describe("one IPv6 customer with many networks (YL-072b)", () => {
  /** Network n (its own /64) in home h (its own /56) of site s (its own /48). */
  const from = (s: number, h: number, n: number) => `2001:db8:${s}:${((h << 8) | n).toString(16)}::1`;
  const HOME = GATE_RULES.leadHomeDay.limit;
  const SITE = GATE_RULES.leadSiteDay.limit;
  const status = async (ip: string, message: string) => (await post({ message }, ip)).status;
  beforeEach(() => vi.stubEnv("ALTCHA_ENABLED", "0")); // the proof is not the subject here

  it("a home is stopped at its day count, a whole site far below the day's ceiling; other people still get in", async () => {
    // Each lead from its own /64, so no per-network rule is ever reached.
    for (let h = 0; h < SITE / HOME; h += 1) {
      for (let n = 0; n < HOME; n += 1) expect(await status(from(1, h, n), `Lead ${h} ${n}`), `lead ${h} ${n}`).toBe(201);
      expect(await status(from(1, h, 200), `Too many ${h}`)).toBe(429);
    }
    const refused = await post({ message: "Yet another home" }, from(1, 100, 0));
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited", contact: CONTACT });
    // The day rule sets the wait: until 00:00 UTC, 14 hours after T0.
    expect(refused.headers.get("retry-after")).toBe(String((14 * HOUR) / 1000));
    expect(await leads()).toBe(SITE);
    // Another site and an IPv4 visitor do not notice, and it ends with the UTC day.
    expect(await status(from(2, 0, 0), "Neighbour")).toBe(201);
    expect(await status("203.0.113.5", "IPv4")).toBe(201);
    at(14 * HOUR);
    expect(await status(from(1, 0, 0), "Next day")).toBe(201);
  });

  it("neither a noisy network nor a noisy home shuts its neighbours out: refused attempts are not counted wider", async () => {
    // 28 attempts from one network: below the memory limiter (30 a minute), above the home count.
    const noisy: number[] = [];
    for (let i = 0; i < 28; i += 1) noisy.push(await status(from(3, 0, 0), `Noise ${i}`));
    expect(noisy.filter((s) => s === 201)).toHaveLength(GATE_RULES.leadIpHour.limit);
    expect(await status(from(3, 0, 1), "Same home")).toBe(201);
    // 40 networks of that home: more than the site count.
    for (let n = 2; n < 42; n += 1) await status(from(3, 0, n), `Home ${n}`);
    expect(await leads()).toBe(HOME);
    expect(await status(from(3, 1, 0), "The house next door")).toBe(201);
  });

  it("the wider counts are keyed digests with the same 48-hour bound: no address or prefix in the row or the log", async () => {
    await post({ message: "One" }, "2001:db8:abcd:12::7");
    const { rows } = await admin.query(
      `SELECT key, scope, hits, expires_at - window_start <= interval '48 hours' AS bounded, t::text AS row
         FROM request_gate_buckets t ORDER BY scope`,
    );
    expect(rows.map((r) => [r.scope, r.hits, r.bounded])).toEqual(
      ["lead_home_day", "lead_ip_day", "lead_ip_hour", "lead_site_day"].map((scope) => [scope, 1, true]),
    );
    for (const row of rows) expect(row.key).toMatch(/^[0-9a-f]{64}$/);
    for (const secret of ["2001:", "abcd:12", "v6/"]) {
      expect(rows.map((r) => r.row).join()).not.toContain(secret);
      expect(loggedText(...(logs as never[]))).not.toContain(secret);
    }
  });
});

describe("what the check and the quota store: every field (YL-072)", () => {
  const HEX64 = /^[0-9a-f]{64}$/;
  const AGENT = "SENTINEL-AGENT/7.4 (visitor device)";
  const V4 = "203.0.113.77";
  const V6 = "2001:db8:abcd:1234:5678:9abc:def0:4321";
  const columns = async (table: string) =>
    (
      await admin.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY 1",
        [SCHEMA, table],
      )
    ).rows.map((r) => r.column_name);

  it("one contact message and one data request, both checks on: closed columns, closed shapes, nothing about the visitor anywhere", async () => {
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "2026-12-current");
    vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-data-request-secret-32-bytes");
    vi.stubEnv("SENDGRID_API_KEY", "SG.test");
    for (const key of ["fromEmail", "fromName", "replyToEmail"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
    for (const lang of ["TR", "EN"] as const) {
      const name = `SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_${lang}` as const;
      vi.stubEnv(name, FAKE_TEMPLATE_IDS[name]);
    }
    const headers = {
      "user-agent": AGENT, "accept-language": "xx-SENTINEL", referer: `${ORIGIN}/sentinel-page`,
      "x-forwarded-for": "198.51.100.88", "x-nf-client-connection-ip": "198.51.100.89",
    };
    const geo = { city: "SENTINEL-CITY", country: { code: "ZZ-SENTINEL" } };
    const proofs = [await proof("lead"), await proof("data_request")];
    vi.stubGlobal("Netlify", { context: { ip: V4, geo } });
    const lead = await send("leads", leadBody({ altcha: proofs[0] }), headers);
    vi.stubGlobal("Netlify", { context: { ip: V6, geo } });
    const request = await send("dsr", dsrBody({ altcha: proofs[1] }), headers);
    expect([lead.status, request.status]).toEqual([201, 202]);
    for (const answer of [lead, request]) expect(answer.headers.get("set-cookie")).toBeNull();

    // The two tables of the checks. Columns over ALL migrations: db-role-matrix.test.ts.
    expect(await columns("request_gate_buckets")).toEqual(["expires_at", "hits", "key", "scope", "window_start"]);
    expect(await columns("request_gate_salts")).toEqual(["created_at", "day", "salt"]);
    const buckets = (await admin.query("SELECT * FROM request_gate_buckets ORDER BY scope")).rows;
    for (const row of buckets) {
      expect(row.key).toMatch(HEX64);
      expect(row.hits).toBe(1);
      expect(row.window_start).toBeInstanceOf(Date);
      expect(row.expires_at.getTime() - row.window_start.getTime()).toBeLessThanOrEqual(48 * HOUR);
    }
    const salts = (await admin.query("SELECT * FROM request_gate_salts")).rows;
    expect(salts).toHaveLength(1);
    expect(salts[0].salt).toHaveLength(32);
    // Exactly these rows, and each key is the digest made with the salt of the day.
    const key = (rule: { scope: string }, subject: string) => [rule.scope, gateKey(rule.scope, subject, new Date(), salts[0].salt)];
    const [four, six, wide] = [ipCounterSubject(V4)!, ipCounterSubject(V6)!, ipNetworkSubjects(V6)!];
    const G = GATE_RULES;
    expect(buckets.filter((r) => r.scope !== "altcha_used").map((r) => [r.scope, r.key]).sort()).toEqual(
      [
        key(G.leadIpHour, four), key(G.leadIpDay, four), key(G.dataRequestIpHour, six), key(G.dataRequestIpDay, six),
        key(G.dataRequestHomeDay, wide.home), key(G.dataRequestSiteDay, wide.site),
      ].sort(),
    );
    expect(buckets.filter((r) => r.scope === "altcha_used")).toHaveLength(2);

    // Every row of every table, as text.
    const tables = (
      await admin.query("SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'", [SCHEMA])
    ).rows.map((r) => r.table_name as string);
    const text: Record<string, string> = {};
    for (const table of tables) {
      text[table] = (await admin.query(`SELECT t::text AS row FROM ${SCHEMA}."${table}" t`)).rows.map((r) => r.row).join("\n");
    }
    expect(text.leads).toContain(SECRET_EMAIL); // the scan does see stored values
    expect(text.data_requests).toContain(SECRET_EMAIL);

    const parts = proofs.flatMap((raw) => {
      const { challenge, solution } = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
      return [raw, challenge.signature, challenge.parameters.nonce, challenge.parameters.salt, solution.derivedKey] as string[];
    });
    for (const part of parts) expect(part.length).toBeGreaterThan(15);
    const visitor = ["198.51.100", "SENTINEL-CITY", "ZZ-SENTINEL", V4, "203.0.113", V6, "2001:db8", "abcd:1234", "SENTINEL-AGENT", "xx-SENTINEL", "sentinel-page"];
    // A digest without the daily salt could be undone by trying every address.
    const plainDigests = [V4, V6, "2001:db8:abcd:1234::/64"].map((v) => createHash("sha256").update(v).digest("hex"));
    const all = [...Object.values(text), loggedText(...(logs as never[]))].join("\n").toLowerCase();
    for (const value of [...parts, ...visitor, ...plainDigests]) expect(all).not.toContain(value.toLowerCase());
    // What the person typed stays out of the tables of the checks.
    for (const typed of [SECRET_EMAIL, SECRET_NAME, SECRET_MESSAGE]) {
      expect(text.request_gate_buckets + text.request_gate_salts).not.toContain(typed);
    }
  });
});

describe("a clock that is wrong", () => {
  it("servers whose clocks are ahead do not release a used proof that another one still accepts (YL-072b)", async () => {
    // The row rule of 0009 deletes by the DATABASE clock, which is the real one here: this server is 10 minutes behind it.
    vi.useRealTimers();
    const real = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(real - 600_000);
    const altcha = await proof();
    expect((await post({ altcha })).status).toBe(201);
    const over = await admin.query(
      `INSERT INTO request_gate_buckets VALUES ('${"c".repeat(64)}', 'altcha_used', now() - interval '3 hours', 1, now() - interval '1 hour') RETURNING key`,
    );
    // A server that is ahead opens a window, which also sweeps what is over by its own clock.
    const pool = new Pool({ connectionString: process.env.YULA_INTAKE_DATABASE_URL, max: 1 });
    try {
      await consumeRequestGate(pool, "198.51.100.1", [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay], { now: new Date(real + 2 * HOUR) });
    } finally {
      await pool.end();
    }
    expect((await admin.query("SELECT 1 FROM request_gate_buckets WHERE key = $1", [over.rows[0].key])).rowCount).toBe(0);
    vi.setSystemTime(real - 540_000); // a minute later here the proof is still valid
    expect((await post({ altcha, message: "Used twice" })).status).toBe(403);
    expect(await leads()).toBe(1);
  });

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
