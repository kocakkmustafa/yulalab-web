import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { testDatabaseUrl } from "./helpers/attribution-db";
import {
  ALTCHA_COST,
  ALTCHA_KEY_PREFIX,
  ALTCHA_TTL_SECONDS,
  altchaConfig,
  altchaMisconfiguration,
  createAltchaChallenge,
  isAltchaPurpose,
  logAltchaMisconfiguration,
  verifyAltchaPayload,
  type AltchaPurpose,
} from "@/server/altcha";
import { claimOnce, onceKey, OnceClaimUnavailableError } from "@/server/once-claim";

/**
 * WEB-059 P2: ALTCHA server side. Real Postgres with the real 0004 role boundary
 * and 0009 (the spent-proof ledger lives in request_gate_buckets), real
 * altcha-lib solving — a solved challenge costs ~hundreds of PBKDF2 runs, so
 * fixtures are built sparingly and tamper tests reuse one.
 */
vi.setConfig({ testTimeout: 60_000 });

const SCHEMA = "t_altcha";
const ORIGIN = "https://yulalab.com";
const INTAKE = "t_altcha_intake";
const MAIL = "t_altcha_mail";
const PURGE = "t_altcha_purge";
const migration = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${name}`), "utf8");
const roleUrl = (role: string) => {
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = role;
  return url.toString();
};

// Not secrets: throwaway strings that exist only inside this test file.
const KEY_A = "test-only-altcha-key-A-0123456789abcdef-0123456789";
const KEY_B = "test-only-altcha-key-B-0123456789abcdef-0123456789";
const ENV_A = { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: KEY_A };
const ENV_B_AFTER_A = { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: KEY_B, ALTCHA_HMAC_KEY_PREVIOUS: KEY_A };
const ENV_B = { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: KEY_B };

let admin: Pool;
let intake: Pool;

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 3 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  for (const role of [INTAKE, MAIL, PURGE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await admin.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA};
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
    SELECT set_config('yulalab.intake_role', '${INTAKE}', false);
    SELECT set_config('yulalab.mail_role', '${MAIL}', false);
    SELECT set_config('yulalab.purge_role', '${PURGE}', false);
    ${["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql", "0004_access_boundary.sql", "0009_request_gate.sql"].map(migration).join("\n")}
    COMMIT;`);
  intake = new Pool({ connectionString: roleUrl(INTAKE), max: 12, options: `-c search_path=${SCHEMA}` });
});

afterAll(async () => {
  await intake.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query("TRUNCATE request_gate_buckets, request_gate_salts");
});

type Payload = {
  challenge: { parameters: Record<string, unknown>; signature: string };
  solution: { counter: number; derivedKey: string; time?: number };
};
const encode = (payload: unknown) => Buffer.from(JSON.stringify(payload), "utf8").toString("base64");

/** Issue a real challenge and really solve it, the way the widget would. */
async function solved(
  purpose: AltchaPurpose = "lead",
  { env = ENV_A, now = new Date() }: { env?: Record<string, string>; now?: Date } = {},
): Promise<Payload> {
  const challenge = await createAltchaChallenge(purpose, { env, now });
  const solution = await solveChallenge({ challenge, deriveKey });
  if (!solution) throw new Error("fixture could not be solved");
  return {
    challenge: { parameters: { ...challenge.parameters }, signature: challenge.signature as string },
    solution: { counter: solution.counter, derivedKey: solution.derivedKey, time: solution.time },
  };
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const verify = (raw: unknown, purpose: AltchaPurpose = "lead", opts: { env?: Record<string, string>; now?: Date } = {}, db = intake) =>
  verifyAltchaPayload(raw, purpose, db, { env: ENV_A, ...opts });

let base: Payload; // reused by every test that is refused before the database
beforeAll(async () => {
  base = await solved("lead");
});

describe("configuration", () => {
  it("is off unless the flag is exactly 1 AND a key of at least 32 bytes exists", () => {
    expect(altchaConfig({})).toEqual({ enabled: false, reason: "flag_off" });
    expect(altchaConfig({ ALTCHA_HMAC_KEY: KEY_A })).toEqual({ enabled: false, reason: "flag_off" });
    expect(altchaConfig({ ALTCHA_ENABLED: "0", ALTCHA_HMAC_KEY: KEY_A })).toEqual({ enabled: false, reason: "flag_off" });
    expect(altchaConfig({ ALTCHA_ENABLED: "true", ALTCHA_HMAC_KEY: KEY_A })).toEqual({ enabled: false, reason: "invalid_flag" });
    expect(altchaConfig({ ALTCHA_ENABLED: "1" })).toEqual({ enabled: false, reason: "missing_key" });
    expect(altchaConfig({ ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "" })).toEqual({ enabled: false, reason: "missing_key" });
    expect(altchaConfig({ ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "short" })).toEqual({ enabled: false, reason: "short_key" });
    expect(altchaConfig({ ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: KEY_A, ALTCHA_HMAC_KEY_PREVIOUS: "short" })).toEqual({
      enabled: false,
      reason: "short_key",
    });
    const on = altchaConfig(ENV_A);
    expect(on.enabled).toBe(true);
    // The signing secret is derived, never the raw key.
    if (on.enabled) {
      expect(on.secrets).toHaveLength(1);
      expect(on.secrets[0]).not.toContain(KEY_A);
    }
    const rotated = altchaConfig(ENV_B_AFTER_A);
    expect(rotated.enabled && rotated.secrets).toHaveLength(2);
  });

  it("calls flag-on with a missing or short key a misconfiguration; flag off and a good key are not", () => {
    expect(altchaMisconfiguration({})).toBeNull();
    expect(altchaMisconfiguration({ ALTCHA_HMAC_KEY: "short" })).toBeNull(); // flag off: nothing to complain about
    expect(altchaMisconfiguration({ ALTCHA_ENABLED: "true" })).toBe("invalid_flag"); // neither on nor off: a fault (YL-072b)
    expect(altchaMisconfiguration({ ALTCHA_ENABLED: "1" })).toBe("missing_key");
    expect(altchaMisconfiguration({ ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "" })).toBe("missing_key");
    expect(altchaMisconfiguration({ ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "short" })).toBe("short_key");
    expect(altchaMisconfiguration({ ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: KEY_A, ALTCHA_HMAC_KEY_PREVIOUS: "short" })).toBe(
      "short_key",
    );
    expect(altchaMisconfiguration(ENV_A)).toBeNull();
  });

  it("logs a fixed line naming only the reason, never a key or its length", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    logAltchaMisconfiguration("short_key");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual(["altcha misconfigured: ALTCHA_ENABLED=1 but short_key; refusing requests (503)"]);
    spy.mockRestore();
  });

  it("refuses to issue or verify anything while disabled", async () => {
    await expect(createAltchaChallenge("lead", { env: {} })).rejects.toThrow();
    expect(await verify(encode(base), "lead", { env: {} })).toEqual({ ok: false, reason: "disabled" });
  });

  it("knows its purposes", () => {
    expect(isAltchaPurpose("lead")).toBe(true);
    expect(isAltchaPurpose("data_request")).toBe(true);
    for (const bad of ["", "Lead", "admin", null, undefined, 1, ["lead"]]) expect(isAltchaPurpose(bad)).toBe(false);
  });
});

describe("createAltchaChallenge", () => {
  it("issues a signed, short-lived challenge bound to one purpose", async () => {
    const now = new Date("2026-12-01T10:00:00.000Z");
    const challenge = await createAltchaChallenge("data_request", { env: ENV_A, now });
    expect(challenge.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(challenge.parameters).toMatchObject({
      algorithm: "PBKDF2/SHA-256",
      cost: ALTCHA_COST,
      keyLength: 32,
      keyPrefix: ALTCHA_KEY_PREFIX,
      data: { purpose: "data_request" },
      expiresAt: Math.floor(now.getTime() / 1000) + ALTCHA_TTL_SECONDS,
    });
    // Stateless: no derived key, no counter, nothing that gives the answer away.
    expect(JSON.stringify(challenge)).not.toMatch(/derivedKey|counter|keySignature/);
  });

  it("never issues the same challenge twice", async () => {
    const a = await createAltchaChallenge("lead", { env: ENV_A });
    const b = await createAltchaChallenge("lead", { env: ENV_A });
    expect(a.parameters.nonce).not.toBe(b.parameters.nonce);
    expect(a.parameters.salt).not.toBe(b.parameters.salt);
    expect(a.signature).not.toBe(b.signature);
  });
});

describe("verifyAltchaPayload", () => {
  it("accepts a genuine solution once, records only a digest, and refuses a replay", async () => {
    const payload = await solved("lead");
    const raw = encode(payload);
    expect(await verify(raw)).toEqual({ ok: true });

    const { rows } = await admin.query(
      "SELECT key, scope, hits, expires_at - window_start AS life, t::text AS row FROM request_gate_buckets t",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe(onceKey("altcha_used", payload.challenge.signature));
    expect(rows[0].scope).toBe("altcha_used");
    // Lives about as long as the challenge did, never near the 48 h ceiling.
    expect(rows[0].life.minutes * 60 + (rows[0].life.seconds ?? 0)).toBeLessThanOrEqual(ALTCHA_TTL_SECONDS + 900);
    // None of the proof is stored: not the nonce, the key, nor the signature.
    for (const secret of [payload.solution.derivedKey, String(payload.challenge.parameters.nonce), payload.challenge.signature]) {
      expect(rows[0].row).not.toContain(secret);
    }

    expect(await verify(raw)).toEqual({ ok: false, reason: "replayed" });
    expect(await verify(encode(payload))).toEqual({ ok: false, reason: "replayed" });
  });

  it("also accepts the plain-JSON form of the payload", async () => {
    expect(await verify(JSON.stringify(await solved("lead")))).toEqual({ ok: true });
  });

  it("spends a proof exactly once when 10 requests race with it", async () => {
    const raw = encode(await solved("lead"));
    const results = await Promise.all(Array.from({ length: 10 }, () => verify(raw)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "replayed")).toHaveLength(9);
  });

  it("does not let a proof fetched for one form be spent on another", async () => {
    expect(await verify(encode(base), "data_request")).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses an expired challenge, and one dated further ahead than we ever issue", async () => {
    // Real "now": altcha-lib checks expiry against the real clock as well.
    const issuedAt = new Date();
    const payload = await solved("lead", { now: issuedAt });
    const late = new Date(issuedAt.getTime() + (ALTCHA_TTL_SECONDS + 1) * 1000);
    expect(await verify(encode(payload), "lead", { now: late })).toEqual({ ok: false, reason: "expired" });
    // Still valid inside its window...
    const inside = new Date(issuedAt.getTime() + (ALTCHA_TTL_SECONDS - 5) * 1000);
    expect(await verify(encode(payload), "lead", { now: inside })).toEqual({ ok: true });
    // ...and a clock far BEFORE issue time does not stretch a signed challenge.
    const early = await solved("lead", { now: new Date(issuedAt.getTime() + 2 * 3600 * 1000) });
    expect(await verify(encode(early), "lead", { now: issuedAt })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  describe("refuses, without touching the database, anything that is not a genuine solution", () => {
    const connect = vi.fn();
    const noDb = { connect } as never;
    afterEach(() => connect.mockClear());

    const tamper = (mutate: (payload: Payload) => void) => {
      const payload = clone(base);
      mutate(payload);
      return encode(payload);
    };

    it.each([
      ["a weaker cost", (p: Payload) => (p.challenge.parameters.cost = 1)],
      ["a different algorithm", (p: Payload) => (p.challenge.parameters.algorithm = "SHA-256")],
      ["an easier key prefix", (p: Payload) => (p.challenge.parameters.keyPrefix = "0")],
      ["a longer lifetime", (p: Payload) => (p.challenge.parameters.expiresAt = (p.challenge.parameters.expiresAt as number) + 120)],
      ["a different purpose", (p: Payload) => (p.challenge.parameters.data = { purpose: "data_request" })],
      ["extra parameters", (p: Payload) => (p.challenge.parameters.memoryCost = 1)],
      ["extra data keys", (p: Payload) => (p.challenge.parameters.data = { purpose: "lead", x: 1 })],
      ["a flipped signature", (p: Payload) => (p.challenge.signature = (p.challenge.signature[0] === "a" ? "b" : "a") + p.challenge.signature.slice(1))],
      ["a short signature", (p: Payload) => (p.challenge.signature = p.challenge.signature.slice(2))],
      ["a wrong counter", (p: Payload) => (p.solution.counter += 1)],
      ["a negative counter", (p: Payload) => (p.solution.counter = -1)],
      ["a fractional counter", (p: Payload) => (p.solution.counter = 1.5)],
      ["a wrong derived key", (p: Payload) => (p.solution.derivedKey = "00" + p.solution.derivedKey.slice(2).replace(/./g, "1"))],
      ["an upper-case derived key", (p: Payload) => (p.solution.derivedKey = p.solution.derivedKey.toUpperCase())],
      ["a missing solution", (p: Payload) => delete (p as Partial<Payload>).solution],
    ])("%s", async (_name, mutate) => {
      const result = await verify(tamper(mutate), "lead", {}, noDb);
      expect(result.ok).toBe(false);
      expect(connect).not.toHaveBeenCalled();
    });

    it("a challenge signed by some other key", async () => {
      const foreign = await solved("lead", { env: ENV_B });
      expect(await verify(encode(foreign), "lead", {}, noDb)).toEqual({ ok: false, reason: "invalid" });
      expect(connect).not.toHaveBeenCalled();
    });

    it.each([
      ["undefined", undefined, "missing"],
      ["null", null, "missing"],
      ["an empty string", "", "missing"],
      ["a number", 42, "invalid"],
      ["an object", { challenge: {} }, "invalid"],
      ["junk", "not base64 !!!", "invalid"],
      ["base64 of junk", Buffer.from("hello").toString("base64"), "invalid"],
      ["base64 of an array", Buffer.from("[]").toString("base64"), "invalid"],
      ["an oversized payload", "A".repeat(5_000), "invalid"],
    ])("%s", async (_name, raw, reason) => {
      expect(await verify(raw, "lead", {}, noDb)).toEqual({ ok: false, reason });
      expect(connect).not.toHaveBeenCalled();
    });
  });

  it("accepts a challenge made under the previous key during rotation, and refuses it afterwards", async () => {
    const issuedUnderA = await solved("lead", { env: ENV_A });
    expect(await verify(encode(issuedUnderA), "lead", { env: ENV_B })).toEqual({ ok: false, reason: "invalid" });
    expect(await verify(encode(issuedUnderA), "lead", { env: ENV_B_AFTER_A })).toEqual({ ok: true });
    // New challenges are signed with the NEW key only.
    const issuedUnderB = await solved("lead", { env: ENV_B_AFTER_A });
    expect(await verify(encode(issuedUnderB), "lead", { env: ENV_A })).toEqual({ ok: false, reason: "invalid" });
    expect(await verify(encode(issuedUnderB), "lead", { env: ENV_B })).toEqual({ ok: true });
  });

  it("answers `unavailable` when the ledger cannot be written, and does not spend the proof", async () => {
    const payload = await solved("lead");
    const broken = { connect: () => Promise.reject(new Error("connect ECONNREFUSED 203.0.113.9:5432")) } as never;
    expect(await verify(encode(payload), "lead", {}, broken)).toEqual({ ok: false, reason: "unavailable" });
    // The visitor can try again with the same proof once the database is back.
    expect(await verify(encode(payload))).toEqual({ ok: true });
  });
});

describe("claimOnce", () => {
  it("is true once per token and per scope, false afterwards", async () => {
    const now = new Date();
    expect(await claimOnce(intake, "t_scope", "token-1", 60, { now })).toBe(true);
    expect(await claimOnce(intake, "t_scope", "token-1", 60, { now })).toBe(false);
    expect(await claimOnce(intake, "t_other", "token-1", 60, { now })).toBe(true);
    expect(await claimOnce(intake, "t_scope", "token-2", 60, { now })).toBe(true);
  });

  it("holds its token for at most the ttl (never anywhere near 48 h) and rejects a ttl the table would", async () => {
    await claimOnce(intake, "t_scope", "ttl", 90, { now: new Date() });
    const { rows } = await admin.query("SELECT extract(epoch FROM expires_at - window_start) AS life FROM request_gate_buckets");
    expect(Number(rows[0].life)).toBe(90);
    await expect(claimOnce(intake, "t_scope", "x", 25 * 3600, { now: new Date() })).rejects.toBeInstanceOf(OnceClaimUnavailableError);
    await expect(claimOnce(intake, "Bad Scope", "x", 60, { now: new Date() })).rejects.toBeInstanceOf(OnceClaimUnavailableError);
    await expect(claimOnce(intake, "t_scope", "", 60, { now: new Date() })).rejects.toBeInstanceOf(OnceClaimUnavailableError);
  });

  it("cancels a blocked insert SERVER-side: it is not applied once the lock is released", async () => {
    const blocker = await admin.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE request_gate_buckets IN ACCESS EXCLUSIVE MODE");
      await expect(claimOnce(intake, "t_scope", "blocked", 60, { now: new Date(), timeoutMs: 300 })).rejects.toBeInstanceOf(
        OnceClaimUnavailableError,
      );
      await blocker.query("COMMIT");
    } finally {
      blocker.release();
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await admin.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(0);
    expect(await claimOnce(intake, "t_scope", "blocked", 60, { now: new Date() })).toBe(true);
  });

  it("destroys a connection that overruns its budget", async () => {
    const release = vi.fn();
    const hung = { connect: async () => ({ query: () => new Promise(() => undefined), release }) } as never;
    await expect(claimOnce(hung, "t_scope", "hung", 60, { now: new Date(), timeoutMs: 50 })).rejects.toBeInstanceOf(
      OnceClaimUnavailableError,
    );
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });
});

describe("GET /api/challenge", () => {
  const get = async (query = "purpose=lead", headers: Record<string, string> = {}) => {
    const { GET } = await import("@/app/api/challenge/route");
    return GET(new Request(`${ORIGIN}/api/challenge?${query}`, { headers }));
  };
  beforeEach(async () => {
    const { resetRateLimit } = await import("@/server/rate-limit");
    resetRateLimit();
  });
  afterEach(() => {
    delete process.env.ALTCHA_ENABLED;
    delete process.env.ALTCHA_HMAC_KEY;
  });
  const enable = () => {
    process.env.ALTCHA_ENABLED = "1";
    process.env.ALTCHA_HMAC_KEY = KEY_A;
  };

  it("is closed (503) until ALTCHA is configured, so deploying it changes nothing", async () => {
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "challenge_unavailable" });
    process.env.ALTCHA_ENABLED = "1"; // flag alone is not enough
    expect((await get()).status).toBe(503);
  });

  it("flag on with a missing or short key is 503 AND a log line, never a silent off", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      process.env.ALTCHA_ENABLED = "1";
      const missing = await get();
      expect(missing.status).toBe(503);
      expect(await missing.json()).toEqual({ error: "challenge_unavailable" });
      process.env.ALTCHA_HMAC_KEY = "too-short-to-sign-with";
      expect((await get()).status).toBe(503);
      expect(spy.mock.calls.map((call) => call.join(" "))).toEqual([
        "altcha misconfigured: ALTCHA_ENABLED=1 but missing_key; refusing requests (503)",
        "altcha misconfigured: ALTCHA_ENABLED=1 but short_key; refusing requests (503)",
      ]);
      expect(JSON.stringify(spy.mock.calls)).not.toContain("too-short-to-sign-with");
      // Flag off stays a quiet, plain 503: nothing to warn about.
      delete process.env.ALTCHA_ENABLED;
      spy.mockClear();
      expect((await get()).status).toBe(503);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("serves a fresh, uncacheable challenge for a known purpose", async () => {
    enable();
    const res = await get("purpose=data_request");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.parameters.data).toEqual({ purpose: "data_request" });
    expect(body.signature).toMatch(/^[0-9a-f]{64}$/);
    const second = await (await get("purpose=data_request")).json();
    expect(second.signature).not.toBe(body.signature);
  });

  it.each(["", "purpose=", "purpose=admin", "purpose=LEAD", "other=lead"])("rejects %s with 400", async (query) => {
    enable();
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "purpose" });
  });

  it("is rate limited per client, with the contact address and Retry-After", async () => {
    enable();
    const ip = { "x-forwarded-for": "203.0.113.7" };
    for (let i = 0; i < 30; i += 1) expect((await get("purpose=lead", ip)).status, `request ${i + 1}`).toBe(200);
    const refused = await get("purpose=lead", ip);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    expect(refused.headers.get("retry-after")).toBe("60");
    expect((await get("purpose=lead", { "x-forwarded-for": "198.51.100.7" })).status).toBe(200);
  });
});

describe("POST /api/leads with ALTCHA", () => {
  let counter = 0;
  const lead = (overrides: Record<string, unknown> = {}) => ({
    name: "Kaan",
    email: "someone@example.com",
    intent: "product",
    message: `ALTCHA route message ${(counter += 1)}`,
    locale: "tr",
    consent: true,
    website: "",
    ...overrides,
  });
  async function post(payload: unknown, headers: Record<string, string> = {}) {
    const { POST } = await import("@/app/api/leads/route");
    return POST(
      new Request(`${ORIGIN}/api/leads`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
        body: JSON.stringify(payload),
      }),
    );
  }
  const leadCount = async () => (await admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n;

  beforeEach(async () => {
    await admin.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
    process.env.YULA_DATABASE_SCHEMA = SCHEMA;
    process.env.YULA_INTAKE_DATABASE_URL = roleUrl(INTAKE);
    process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
    process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
    process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
    process.env.LEADS_ENABLED = "1";
    process.env.ALTCHA_ENABLED = "1";
    process.env.ALTCHA_HMAC_KEY = KEY_A;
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
      "ALTCHA_ENABLED",
      "YULA_PLATFORM",
      "ALTCHA_HMAC_KEY",
      "REQUEST_GATE_ENABLED",
    ]) {
      delete process.env[key];
    }
    vi.unstubAllGlobals();
  });

  it("stores a lead that carries a genuine proof, and refuses to reuse that proof", async () => {
    const proof = encode(await solved("lead"));
    const first = await post(lead({ altcha: proof }));
    expect(first.status).toBe(201);
    expect(await leadCount()).toBe(1);

    const replay = await post(lead({ altcha: proof }));
    expect(replay.status).toBe(403);
    expect(await replay.json()).toEqual({ error: "challenge", contact: "support@yulalab.com" });
    expect(await leadCount()).toBe(1);
  });

  it("refuses a lead with no proof, a forged proof, or a proof meant for the data-request form", async () => {
    const forged = clone(base);
    forged.solution.counter += 1; // a real challenge, but not its solution
    for (const altcha of [undefined, "", "garbage", encode(forged), encode(await solved("data_request"))]) {
      const res = await post(lead(altcha === undefined ? {} : { altcha }));
      expect(res.status, String(altcha).slice(0, 20)).toBe(403);
      expect(await res.json()).toEqual({ error: "challenge", contact: "support@yulalab.com" });
    }
    expect(await leadCount()).toBe(0);
  });

  it("spends no durable counter quota on a refused proof (proof first, counter second)", async () => {
    process.env.REQUEST_GATE_ENABLED = "1";
    process.env.YULA_PLATFORM = "cloudflare";
    const from = { "cf-connecting-ip": "203.0.113.61" };
    for (let i = 0; i < 8; i += 1) expect((await post(lead({ altcha: "garbage" }), from)).status).toBe(403);
    expect((await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
    // A genuine proof then passes the same counter normally.
    expect((await post(lead({ altcha: encode(await solved("lead")) }), from)).status).toBe(201);
    expect((await admin.query("SELECT scope FROM request_gate_buckets WHERE scope LIKE 'lead_%' ORDER BY scope")).rows.map((r) => r.scope)).toEqual(["lead_ip_day", "lead_ip_hour"]);
  });

  it("answers 503, not 403, when the ledger is unreachable (the visitor did nothing wrong)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const proof = encode(await solved("lead"));
    await admin.query("ALTER TABLE request_gate_buckets RENAME TO request_gate_buckets_off");
    try {
      const res = await post(lead({ altcha: proof }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "storage_unavailable" });
      expect(await leadCount()).toBe(0);
    } finally {
      await admin.query("ALTER TABLE request_gate_buckets_off RENAME TO request_gate_buckets");
    }
    // The same proof still works afterwards: it was never spent.
    expect((await post(lead({ altcha: proof }))).status).toBe(201);
  });

  it.each([
    ["missing_key", undefined],
    ["short_key", "too-short-to-sign-with"],
  ])("answers 503 and logs when the flag is on but the key is %s (no silent off, nothing stored)", async (reason, key) => {
    // An earlier test's spy may still be installed; start from a clean call log.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    spy.mockClear();
    try {
      if (key === undefined) delete process.env.ALTCHA_HMAC_KEY;
      else process.env.ALTCHA_HMAC_KEY = key;
      for (const altcha of [undefined, "garbage"]) {
        const res = await post(lead(altcha === undefined ? {} : { altcha }));
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ error: "challenge_unavailable" });
      }
      expect(await leadCount()).toBe(0);
      expect(spy.mock.calls.map((call) => call.join(" "))).toEqual(
        Array(2).fill(`altcha misconfigured: ALTCHA_ENABLED=1 but ${reason}; refusing requests (503)`),
      );
      if (key) expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
    } finally {
      spy.mockRestore();
    }
  });

  it("changes nothing while ALTCHA is off: no proof needed, a stray proof ignored", async () => {
    delete process.env.ALTCHA_ENABLED;
    expect((await post(lead())).status).toBe(201);
    expect((await post(lead({ altcha: "garbage" }))).status).toBe(201);
    expect((await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
  });

  it("does not require a proof for a honeypot hit (the bot learns nothing)", async () => {
    const res = await post(lead({ website: "http://spam" }));
    expect(res.status).toBe(201);
    expect(await leadCount()).toBe(0);
  });
});
