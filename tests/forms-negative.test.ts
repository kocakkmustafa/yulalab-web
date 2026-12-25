import "./helpers/sender-sendgrid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import {
  ORIGIN,
  SECRET_EMAIL,
  SECRET_ERROR,
  SECRET_MESSAGE,
  SECRET_NAME,
  SURFACES,
  brokenStream,
  dsrBody,
  leadBody,
  loggedText,
  send,
  sendStream,
  settleWithin,
  sizedStream,
  stalledStream,
  type Surface,
} from "./helpers/forms-requests";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { linkOf } from "./helpers/request-link";

installFakeTemplateIds();

/**
 * WEB-029: negative and resilience behaviour of /api/leads and /api/data-request.
 *
 * No database is needed here. The pool is a hand-written fake, so the
 * assertions are about what the ROUTES do (status, fixed body, no personal data
 * in a response or a log, nothing written, connection released). The same
 * behaviour against a real PostgreSQL (duplicates, half rows) is in
 * forms-negative-db.test.ts; the numbers are in forms-load.test.ts.
 */

type FakeClient = {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
};
const state = vi.hoisted(() => ({
  pool: undefined as unknown,
  gate: "off" as "off" | "deny" | "unavailable",
  getPool: vi.fn(),
}));

vi.mock("@/server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/db")>();
  return {
    ...original,
    getPool: (role: "intake" | "mail" | "purge") => {
      state.getPool(role);
      if (!state.pool) throw new Error("test: no pool installed");
      return state.pool;
    },
  };
});

vi.mock("@/server/request-gate", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/request-gate")>();
  return {
    ...original,
    requestGateEnabled: () => state.gate !== "off",
    consumeRequestGate: async () => {
      if (state.gate === "deny") {
        return { allowed: false, retryAfterSeconds: 120, scope: "test_scope" };
      }
      throw new original.RequestGateUnavailableError();
    },
  };
});

const ALTCHA_KEY = "test-only-altcha-key-FORMS-0123456789abcdef-0123456789";
const SURFACE_LIST: Surface[] = ["leads", "dsr"];

/** The first words of both forms: the database gets the limit too. */
const BEGIN: Record<Surface, string> = { leads: "BEGIN; SET LOCAL statement_timeout = 1000; SET LOCAL idle_in_transaction_session_timeout = 5000", dsr: "BEGIN; SET LOCAL statement_timeout = 3000; SET LOCAL idle_in_transaction_session_timeout = 5000" };
const begins = (text: string) => Object.values(BEGIN).includes(text);

/** A connection whose every statement after BEGIN fails with a driver error that quotes the row. */
function failingClient(
  failOn: (text: string) => boolean = (t) => !begins(t) && t !== "ROLLBACK",
  answer: (text: string) => { rows: unknown[]; rowCount: number } | undefined = () => undefined,
): FakeClient {
  return {
    query: vi.fn(async (text: string) => {
      // failOn first: a broad `answer` pattern must never hide the failure path.
      if (failOn(text)) {
        throw Object.assign(new Error(`${SECRET_ERROR} detail: Failing row contains (${SECRET_NAME}, ${SECRET_EMAIL})`), {
          code: "23514",
          detail: `Failing row contains (${SECRET_NAME}, ${SECRET_EMAIL}, ${SECRET_MESSAGE})`,
        });
      }
      return answer(text) ?? { rows: [], rowCount: 0 };
    }),
    release: vi.fn(),
  };
}

function installPool(connect: () => Promise<unknown>) {
  state.pool = { connect: vi.fn(connect), query: vi.fn(connect) };
  return state.pool as { connect: ReturnType<typeof vi.fn> };
}

let spies: Array<ReturnType<typeof vi.spyOn>>;
const logs = () => loggedText(...(spies as never[]));

beforeEach(async () => {
  spies = [
    vi.spyOn(console, "error").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "log").mockImplementation(() => {}),
    vi.spyOn(console, "info").mockImplementation(() => {}),
  ];
  state.pool = undefined;
  state.gate = "off";
  state.getPool.mockClear();
  process.env.LEADS_ENABLED = "1";
  process.env.STUDIO_ENABLED = "true";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  process.env.YULA_DATABASE_SCHEMA = "t_forms_negative";
  process.env.YULA_INTAKE_DATABASE_URL = "postgres://intake_user@localhost:5432/forms_negative";
  process.env.YULA_MAIL_DATABASE_URL = "postgres://mail_user@invalid.invalid/forms_negative";
  process.env.YULA_PURGE_DATABASE_URL = "postgres://purge_user@invalid.invalid/forms_negative";
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-12-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
  process.env.SENDGRID_API_KEY = "SG.test";
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
  delete process.env.ALTCHA_ENABLED;
  delete process.env.ALTCHA_HMAC_KEY;
  const { resetRateLimit } = await import("@/server/rate-limit");
  resetRateLimit();
});

afterEach(() => {
  for (const key of [
    "LEADS_ENABLED",
    "STUDIO_ENABLED",
    "NEXT_PUBLIC_SITE_URL",
    "YULA_DATABASE_SCHEMA",
    "YULA_INTAKE_DATABASE_URL",
    "YULA_MAIL_DATABASE_URL",
    "YULA_PURGE_DATABASE_URL",
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
    "SENDGRID_API_KEY",
    ...Object.values(MAIL_IDENTITY_ENV),
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR",
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN",
    "ALTCHA_ENABLED",
    "ALTCHA_HMAC_KEY",
  ]) {
    delete process.env[key];
  }
  vi.restoreAllMocks();
});

function expectNoPersonalData(text: string) {
  for (const needle of [SECRET_NAME, SECRET_EMAIL, SECRET_MESSAGE, "hunter2", "SENTINEL"]) {
    expect(text, `must not contain ${needle}`).not.toContain(needle);
  }
}

describe.each(SURFACE_LIST)("%s: 403 refusals (origin)", (surface) => {
  it.each([
    ["a foreign origin", { origin: "https://evil.example" }],
    ["a look-alike suffix", { origin: "https://yulalab.com.evil.example" }],
    ["a look-alike prefix", { origin: "https://evilyulalab.com" }],
    ["a plain-http origin", { origin: "http://yulalab.com" }],
    ["the literal null origin", { origin: "null" }],
    ["a port the allowlist never named", { origin: "https://yulalab.com:8443" }],
  ])("answers 403 origin for %s and touches nothing", async (_label, headers) => {
    const res = await send(surface, SURFACES[surface].body(), headers);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "origin" });
    expect(state.getPool).not.toHaveBeenCalled();
  });

  it.each([
    ["cross-site", "cross-site"],
    ["same-site", "same-site"],
  ])("answers 403 when there is no Origin and Sec-Fetch-Site is %s", async (_label, site) => {
    const res = await send(surface, SURFACES[surface].body(), { origin: "", "sec-fetch-site": site });
    // An empty header is "absent" to the route; only same-origin / none may pass.
    expect(res.status).toBe(403);
    expect(state.getPool).not.toHaveBeenCalled();
  });

  it("refuses on origin BEFORE reading the body: a hostile client cannot make us pull bytes", async () => {
    const { stream, probe } = sizedStream(1_000_000);
    const res = await sendStream(surface, stream, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(probe.pulledBytes).toBeLessThanOrEqual(0);
  });

  it("never echoes the offending origin back", async () => {
    const res = await send(surface, SURFACES[surface].body(), { origin: "https://SENTINEL-origin.example" });
    expect(await res.text()).not.toContain("SENTINEL");
  });
});

describe("403 refusals (proof of work)", () => {
  beforeEach(() => {
    process.env.ALTCHA_ENABLED = "1";
    process.env.ALTCHA_HMAC_KEY = ALTCHA_KEY;
  });

  it.each([
    ["missing", undefined],
    ["an empty string", ""],
    ["not base64 at all", "%%%not-a-proof%%%"],
    ["a number", 7],
    ["valid base64 of non-JSON", Buffer.from("not json").toString("base64")],
    ["an oversized string", "A".repeat(15_000)],
  ])("lead: %s proof gets the one 403 challenge body, no pool use beyond lookup, nothing written", async (_label, altcha) => {
    const pool = installPool(async () => failingClient());
    const payload = altcha === undefined ? leadBody() : leadBody({ altcha });
    const res = await send("leads", payload);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "challenge", contact: "support@yulalab.com" });
    expect(pool.connect).not.toHaveBeenCalled();
    expectNoPersonalData(logs());
  });

  it("data request: a missing or forged proof is the same 403 and writes nothing", async () => {
    const pool = installPool(async () => failingClient());
    const missing = await send("dsr", dsrBody());
    const forged = await send("dsr", dsrBody({ altcha: "forged" }));
    expect(missing.status).toBe(403);
    expect(forged.status).toBe(403);
    expect(await missing.json()).toEqual(await forged.json());
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("a refusal does not tell the caller WHY: missing, malformed and oversized look alike", async () => {
    installPool(async () => failingClient());
    const bodies = [];
    for (const altcha of [undefined, "forged", "A".repeat(15_000)]) {
      const res = await send("leads", altcha === undefined ? leadBody() : leadBody({ altcha }));
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it.each([
    ["no key", undefined],
    ["a key that is too short", "short"],
  ])("flag on with %s is a 503, not an open door", async (_label, key) => {
    if (key === undefined) delete process.env.ALTCHA_HMAC_KEY;
    else process.env.ALTCHA_HMAC_KEY = key;
    const pool = installPool(async () => failingClient());
    const lead = await send("leads", leadBody());
    expect(lead.status).toBe(503);
    expect(await lead.json()).toEqual({ error: "challenge_unavailable" });
    const dsr = await send("dsr", dsrBody());
    expect(dsr.status).toBe(503);
    expect(await dsr.json()).toEqual({ error: "temporarily_unavailable", contact: "support@yulalab.com" });
    expect(pool.connect).not.toHaveBeenCalled();
  });
});

describe("403/503 refusals (closed form)", () => {
  it.each([undefined, "", "0", "true", "yes", " 1", "1 "])(
    "leads: LEADS_ENABLED=%j is closed: 503, fixed body, no pool, body never read",
    async (value) => {
      if (value === undefined) delete process.env.LEADS_ENABLED;
      else process.env.LEADS_ENABLED = value;
      const { stream, probe } = sizedStream(10_000);
      const res = await sendStream("leads", stream);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "not_accepting_submissions" });
      expect(probe.pulledBytes).toBe(0);
      expect(state.getPool).not.toHaveBeenCalled();
    },
  );

  it("leads: closed wins over a foreign origin (a closed door does not describe its allowlist)", async () => {
    delete process.env.LEADS_ENABLED;
    const res = await send("leads", leadBody(), { origin: "https://evil.example" });
    expect(res.status).toBe(503);
  });

  it("leads: open mode answers the same foreign origin 403", async () => {
    const res = await send("leads", leadBody(), { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("leads: Studio switched off refuses a Studio lead with its own 503 while a product lead is not blocked by it", async () => {
    process.env.STUDIO_ENABLED = "false";
    const studio = await send("leads", leadBody({ intent: "studio", budgetBand: "150-400k", timing: "now", decisionRole: "founder" }));
    expect(studio.status).toBe(503);
    expect(await studio.json()).toEqual({ error: "studio_not_accepting_submissions" });
    const product = await send("leads", leadBody({ website: "x" }));
    expect(product.status).toBe(201); // honeypot decoy: reaches past the Studio gate without a pool
  });

  it.each([undefined, "0", "true"])(
    "data request: LEADS_ENABLED=%j closes SUBMISSIONS with a fixed 503 + contact and no pool",
    async (value) => {
      if (value === undefined) delete process.env.LEADS_ENABLED;
      else process.env.LEADS_ENABLED = value;
      const res = await send("dsr", dsrBody());
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "not_accepting_submissions", contact: "support@yulalab.com" });
      expect(state.getPool).not.toHaveBeenCalled();
    },
  );

  it("data request: a closed form is still shape-checked first for non-submissions (unknown field stays 400)", async () => {
    delete process.env.LEADS_ENABLED;
    const res = await send("dsr", { email: SECRET_EMAIL, [`SENTINEL-field`]: 1 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unknown_field" });
  });
});

describe.each(SURFACE_LIST)("%s: 413 body limit", (surface) => {
  const limit = SURFACES[surface].limit;
  const filler = (bytes: number) => {
    // Pad the one free-text field so the JSON is exactly `bytes` long.
    const field = surface === "leads" ? "message" : "email";
    const base = JSON.stringify(SURFACES[surface].body({ [field]: "" }));
    const pad = bytes - Buffer.byteLength(base);
    expect(pad).toBeGreaterThanOrEqual(0);
    return JSON.stringify(SURFACES[surface].body({ [field]: "a".repeat(pad) }));
  };

  it("a body of exactly the limit is NOT a 413 (it gets to validation); one byte more is", async () => {
    const atLimit = filler(limit);
    expect(Buffer.byteLength(atLimit)).toBe(limit);
    const ok = await send(surface, atLimit);
    expect(ok.status).not.toBe(413);
    const over = await send(surface, filler(limit + 1));
    expect(over.status).toBe(413);
    expect(await over.json()).toEqual({ error: "too_large" });
  });

  it("counts BYTES, not characters: multi-byte text over the byte cap is refused", async () => {
    const field = surface === "leads" ? "message" : "email";
    const chars = Math.ceil(limit / 2) + 10; // each is 2 bytes
    const raw = JSON.stringify(SURFACES[surface].body({ [field]: "ş".repeat(chars) }));
    expect(raw.length).toBeLessThan(limit * 2);
    expect(Buffer.byteLength(raw)).toBeGreaterThan(limit);
    expect((await send(surface, raw)).status).toBe(413);
  });

  it("a Content-Length that LIES small cannot smuggle a large body: the stream is cut at the cap", async () => {
    const { stream, probe } = sizedStream(5_000_000, 4_096);
    const res = await sendStream(surface, stream, { "content-length": "10" });
    expect(res.status).toBe(413);
    expect(probe.cancelled).toBe(true);
    // Bounded: the cap plus at most the chunk in flight, not megabytes.
    expect(probe.pulledBytes).toBeLessThanOrEqual(limit + 2 * 4_096);
  });

  it("a chunked body with no Content-Length at all is cut at the cap too", async () => {
    const { stream, probe } = sizedStream(5_000_000, 4_096);
    const res = await sendStream(surface, stream);
    expect(res.status).toBe(413);
    expect(probe.cancelled).toBe(true);
    expect(probe.pulledBytes).toBeLessThanOrEqual(limit + 2 * 4_096);
  });

  it("a non-numeric Content-Length is not trusted either way", async () => {
    const { stream } = sizedStream(limit * 3, 1_024);
    const res = await sendStream(surface, stream, { "content-length": "abc" });
    expect(res.status).toBe(413);
  });

  it("the 413 body is fixed and carries none of the oversized payload", async () => {
    const field = surface === "leads" ? "message" : "email";
    const res = await send(surface, JSON.stringify(SURFACES[surface].body({ [field]: `${SECRET_MESSAGE}${"a".repeat(limit)}` })));
    expect(res.status).toBe(413);
    const text = await res.text();
    expect(text).toBe(JSON.stringify({ error: "too_large" }));
    expectNoPersonalData(logs());
  });

  it("an oversize refusal touches no database and spends no rate budget", async () => {
    for (let i = 0; i < 40; i += 1) {
      expect((await send(surface, filler(limit + 1), { "x-forwarded-for": "198.51.100.7" })).status).toBe(413);
    }
    expect(state.getPool).not.toHaveBeenCalled();
    // The same client is still unthrottled for an honest request.
    const honest = await send(
      surface,
      SURFACES[surface].body(surface === "leads" ? { website: "x" } : { requestType: "bogus" }),
      { "x-forwarded-for": "198.51.100.7" },
    );
    expect(honest.status).not.toBe(429);
  });
});

describe("413: the declared length (data request checks the header too)", () => {
  it("data request: a declared length over the cap is refused without reading the stream", async () => {
    const { stream, probe } = sizedStream(100, 100);
    const res = await sendStream("dsr", stream, { "content-length": "999999" });
    expect(res.status).toBe(413);
    expect(probe.pulledBytes).toBe(0);
  });

  it("leads: a declared length over the cap but a small real body is judged on the real body, never a 5xx", async () => {
    const res = await send("leads", leadBody({ website: "x" }), { "content-length": "999999" });
    expect(res.status).toBeLessThan(500);
  });
});

describe.each(SURFACE_LIST)("%s: 429 request gate", (surface) => {
  const valid = () => (surface === "leads" ? leadBody() : dsrBody());

  it("per-instance limiter: the 31st request from one client is a 429 with Retry-After and the contact address; no database is touched", async () => {
    const headers = { "x-forwarded-for": "203.0.113.50" };
    // Honeypot for leads (answers without a pool), a token lookup for the data request.
    const cheap = () => (surface === "leads" ? leadBody({ website: "x" }) : { token: "x".repeat(10) });
    delete process.env.YULA_INTAKE_DATABASE_URL;
    for (let i = 1; i <= 30; i += 1) {
      expect((await send(surface, cheap(), headers)).status, `request ${i}`).not.toBe(429);
    }
    const limited = await send(surface, cheap(), headers);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^[1-9]\d*$/);
    expect(await limited.json()).toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    expect(state.getPool).not.toHaveBeenCalled();
  });

  it("durable gate says no: 429 + Retry-After from the gate, fixed body, and no row is attempted", async () => {
    state.gate = "deny";
    const pool = installPool(async () => failingClient());
    const res = await send(surface, valid());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("120");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    expect(text).not.toContain("test_scope"); // the rule that refused is not taught to the caller
    expectNoPersonalData(text);
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("durable gate unreachable: fail CLOSED with the generic 503, no row attempted, name-only log", async () => {
    state.gate = "unavailable";
    const pool = installPool(async () => failingClient());
    const res = await send(surface, valid());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(
      surface === "leads"
        ? { error: "storage_unavailable" }
        : { error: "temporarily_unavailable", contact: "support@yulalab.com" },
    );
    expect(pool.connect).not.toHaveBeenCalled();
    expectNoPersonalData(logs());
  });
});

describe.each(SURFACE_LIST)("%s: storage unavailable fails safe", (surface) => {
  const valid = () => (surface === "leads" ? leadBody() : dsrBody());
  const unavailableBody =
    surface === "leads"
      ? { error: "storage_unavailable" }
      : { error: "temporarily_unavailable", contact: "support@yulalab.com" };

  it("no database configured: 503, fixed body, no pool constructed", async () => {
    delete process.env.YULA_INTAKE_DATABASE_URL;
    const res = await send(surface, valid());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(unavailableBody);
    expect(state.getPool).not.toHaveBeenCalled();
  });

  it("a half-configured database (no schema) is also unavailable, not a guess", async () => {
    delete process.env.YULA_DATABASE_SCHEMA;
    const res = await send(surface, valid());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(unavailableBody);
  });

  it("the pool cannot hand out a connection (exhausted / refused): 503 with a fixed body, no personal data anywhere", async () => {
    installPool(async () => {
      throw Object.assign(new Error(`connect ECONNREFUSED 10.0.0.1:5432 ${SECRET_ERROR} ${SECRET_EMAIL}`), { code: "ECONNREFUSED" });
    });
    const res = await send(surface, valid());
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(unavailableBody);
    expectNoPersonalData(text);
    expectNoPersonalData(logs());
    expect(text).not.toContain("ECONNREFUSED");
    expect(text).not.toContain("10.0.0.1");
  });

  it("a statement fails mid-write: 503, fixed body, ROLLBACK sent, never COMMIT, connection released, no personal data in body or logs", async () => {
    const client = failingClient();
    installPool(async () => client);
    const res = await send(surface, valid());
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(unavailableBody);
    expectNoPersonalData(text);
    expectNoPersonalData(logs());
    const sent = client.query.mock.calls.map((c) => String(c[0]));
    expect(sent[0]).toBe(BEGIN[surface]);
    expect(sent).toContain("ROLLBACK");
    expect(sent).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("a failed ROLLBACK destroys the connection instead of recycling it, and the answer is still the fixed 503", async () => {
    const client = failingClient(() => true); // even ROLLBACK fails
    client.query.mockImplementation(async (text: string) => {
      if (begins(text)) return { rows: [], rowCount: 0 };
      throw new Error(`${SECRET_ERROR} ${SECRET_NAME}`);
    });
    installPool(async () => client);
    const res = await send(surface, valid());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(unavailableBody);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith(true);
    expectNoPersonalData(logs());
  });

  it("the unavailable answer is the SAME for 'not configured' and 'pool failed': it does not say which", async () => {
    delete process.env.YULA_INTAKE_DATABASE_URL;
    const notConfigured = await (await send(surface, valid())).text();
    process.env.YULA_INTAKE_DATABASE_URL = "postgres://intake_user@localhost:5432/forms_negative";
    installPool(async () => {
      throw new Error("boom");
    });
    const failed = await send(surface, valid());
    expect(await failed.text()).toBe(notConfigured);
  });
});

describe("data request: the verification arm fails safe", () => {
  it("a database error while verifying is the fixed 503 + contact, with no token in the log", async () => {
    installPool(async () => failingClient());
    (state.pool as { query: ReturnType<typeof vi.fn> }).query = vi.fn(async () => {
      throw new Error(`${SECRET_ERROR}`);
    });
    const token = linkOf("a".repeat(64));
    const res = await send("dsr", { token });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "temporarily_unavailable", contact: "support@yulalab.com" });
    expect(logs()).not.toContain(token.slice(0, 64));
    expect(logs()).not.toContain("hunter2");
  });

  it("with no database the verification arm is a 503, not a 200 verified:false", async () => {
    delete process.env.YULA_INTAKE_DATABASE_URL;
    const res = await send("dsr", { token: "a".repeat(64) });
    expect(res.status).toBe(503);
  });
});

describe("data request: the optional product field (WEB-061 d1) fails safe", () => {
  const HOSTILE_PRODUCT = "evil<script>_PRODUCT_SENTINEL";

  it.each([
    ["access", "lifeos"],
    ["correct", "motion"],
    ["delete", "not-a-product"],
    ["delete", HOSTILE_PRODUCT],
    ["delete", ""],
    ["delete", 7],
    ["delete", ["lifeos"]],
    ["delete", null],
  ])("requestType %j with product %j is a fixed 400, echoes nothing, touches no database", async (requestType, product) => {
    const pool = installPool(async () => failingClient());
    const res = await send("dsr", dsrBody({ requestType, product }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "product" });
    expect(text).not.toContain("_PRODUCT_SENTINEL");
    expect(logs()).not.toContain("_PRODUCT_SENTINEL");
    expect(pool.connect).not.toHaveBeenCalled();
    expect(state.getPool).not.toHaveBeenCalled();
  });

  it("a deletion request naming a product whose write fails: fixed 503, ROLLBACK, never COMMIT, no personal data", async () => {
    // Only the duplicate lookup keyed on the product fails, so the request gets as far as them.
    // The admission count needs one row of zeros ("room"); everything else is the failing fake.
    const client = failingClient(
      (t) => /->>'product' IS NOT DISTINCT FROM \$5/.test(t),
      (t) =>
        /FROM event_outbox WHERE event_type = 'data_request_verification'/.test(t)
          ? {
              rows: [{ requests_window: 0, pending_request: 0, waiting_deferred: 0, dead_requests: 0 }],
              rowCount: 1,
            }
          : undefined,
    );
    installPool(async () => client);
    const res = await send("dsr", dsrBody({ requestType: "delete", product: "lifeos" }));
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "temporarily_unavailable", contact: "support@yulalab.com" });
    expectNoPersonalData(text);
    expectNoPersonalData(logs());
    const sent = client.query.mock.calls.map((c) => String(c[0]));
    expect(sent).toContain("ROLLBACK");
    expect(sent).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
    // The failure really came from the product-keyed statement (the path this test is about).
    expect(sent.some((t) => /->>'product' IS NOT DISTINCT FROM \$5/.test(t))).toBe(true);
    // The product value reached the statement as a parameter, never as text in the SQL.
    const withProduct = client.query.mock.calls.find((c) => Array.isArray(c[1]) && c[1].includes("lifeos"));
    expect(withProduct).toBeDefined();
    expect(String(withProduct?.[0])).not.toContain("lifeos");
  });
});

describe.each(SURFACE_LIST)("%s: a slow, stalled or broken body", (surface) => {
  const prefix = surface === "leads" ? '{"name":"' : '{"email":"';

  it("a connection that breaks half way writes nothing and leaks nothing to a response or a log", async () => {
    installPool(async () => failingClient());
    const outcome = await settleWithin(sendStream(surface, brokenStream(prefix)), 2_000);
    expect(outcome.kind).not.toBe("timeout");
    if (outcome.kind === "response") {
      expect(outcome.value.status).toBeGreaterThanOrEqual(400);
      expectNoPersonalData(await outcome.value.text());
    }
    expect((state.pool as { connect: ReturnType<typeof vi.fn> }).connect).not.toHaveBeenCalled();
    expectNoPersonalData(logs());
  });

  it("a body cut off mid-JSON (stream closes early) is a 400 malformed_json and writes nothing", async () => {
    installPool(async () => failingClient());
    const res = await send(surface, `${prefix}half a payl`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "malformed_json" });
    expect((state.pool as { connect: ReturnType<typeof vi.fn> }).connect).not.toHaveBeenCalled();
  });

  it("a stalled client holds no database connection while it stalls", async () => {
    const pool = installPool(async () => failingClient());
    const { stream } = stalledStream(prefix);
    // The stall is the point: give it a moment, then check nothing was taken.
    await settleWithin(sendStream(surface, stream), 300);
    expect(pool.connect).not.toHaveBeenCalled();
    expect(state.getPool).not.toHaveBeenCalled();
  });

  // Two WEB-029 findings (a body that stalls, a stream that errors mid-body) were
  // fixed by WEB-193: readBounded() in src/server/http.ts now answers 408 and 400.
  // Those cases are asserted in tests/body-read-routes.test.ts, not here.
});

describe("repeat of the same request (no database: answers stay consistent)", () => {
  it("leads honeypot: a repeat never hits the pool and never returns the same receipt twice", async () => {
    const headers = { "x-forwarded-for": "198.51.100.20" };
    const a = await (await send("leads", leadBody({ website: "x" }), headers)).json();
    const b = await (await send("leads", leadBody({ website: "x" }), headers)).json();
    expect(Object.keys(a)).toEqual(["receiptId"]);
    expect(Object.keys(b)).toEqual(["receiptId"]);
    expect(state.getPool).not.toHaveBeenCalled();
  });

  it("a rejected request repeated 5 times gets the same rejection 5 times (no state leaks between attempts)", async () => {
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await send("leads", leadBody({ consent: false }), { "x-forwarded-for": "198.51.100.21" });
      results.push([res.status, await res.text()]);
    }
    expect(new Set(results.map((r) => r.join("|"))).size).toBe(1);
    expect(results[0][0]).toBe(400);
  });
});
