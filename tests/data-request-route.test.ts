import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { createAltchaChallenge } from "@/server/altcha";
import { testDatabaseUrl } from "./helpers/attribution-db";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { linkOf } from "./helpers/request-link";

installFakeTemplateIds();

const SCHEMA = "t_dsr_route";
const ORIGIN = "https://yulalab.com";
const INTAKE_ROLE = "t_dsr_route_intake";
const MAIL_ROLE = "t_dsr_route_mail";
const PURGE_ROLE = "t_dsr_route_purge";
let pool: Pool;
/** Every 503 of the data-request route: one generic cause plus the public contact address (WEB-059 D-5). */
const UNAVAILABLE_BODY = { error: "temporarily_unavailable", contact: "support@yulalab.com" };
const roleLoginUrl = (schema: string, username: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.username = username;
  return url.toString();
};

function configureMailIdentity() {
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
}

beforeAll(async () => {
  pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 6 });
  const migrations = [
    "../db/migrations/0001_attribution.sql",
    "../db/migrations/0002_leads_consents_outbox.sql",
    "../db/migrations/0003_data_request_verification.sql",
  ].map((file) => readFileSync(path.resolve(import.meta.dirname, file), "utf8")).join("\n");
  const migration4 = readFileSync(
    path.resolve(import.meta.dirname, "../db/migrations/0004_access_boundary.sql"),
    "utf8",
  );
  const migration7 = readFileSync(
    path.resolve(import.meta.dirname, "../db/migrations/0009_request_gate.sql"),
    "utf8",
  );
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    CREATE SCHEMA ${SCHEMA};
    SET LOCAL search_path = ${SCHEMA};
    ${migrations}
    DROP ROLE IF EXISTS ${INTAKE_ROLE};
    DROP ROLE IF EXISTS ${MAIL_ROLE};
    DROP ROLE IF EXISTS ${PURGE_ROLE};
    CREATE ROLE ${INTAKE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE ${MAIL_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE ${PURGE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    SELECT set_config('yulalab.runtime_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
    SELECT set_config('yulalab.intake_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.mail_role', '${MAIL_ROLE}', false);
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', false);
    ${migration4}
    ${migration7}
    COMMIT;
  `);
  // WEB-061 d1: 0011 carries its own BEGIN/COMMIT (like 0005/0006) and pins the schema it finds in
  // current_schema(), so it runs on its own connection after the rest, in the order of the real files.
  const migration11 = readFileSync(
    path.resolve(import.meta.dirname, "../db/migrations/0011_data_request_product.sql"),
    "utf8",
  );
  const client = await pool.connect();
  try {
    await client.query(`SET search_path = ${SCHEMA}`);
    await client.query(migration11);
  } finally {
    await client.query("RESET search_path");
    client.release();
  }
});

afterAll(async () => {
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE};
    COMMIT;`);
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  process.env.YULA_DATABASE_SCHEMA = SCHEMA;
  process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl(SCHEMA, INTAKE_ROLE);
  process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
  process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  process.env.LEADS_ENABLED = "1";
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
  process.env.SENDGRID_API_KEY = "SG.test";
  configureMailIdentity();
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR =
    FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN =
    FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
  process.env.ALTCHA_ENABLED = "1";
  process.env.ALTCHA_HMAC_KEY = ALTCHA_KEY;
  await pool.query("TRUNCATE request_gate_buckets, request_gate_salts");
  const { resetRateLimit } = await import("@/server/rate-limit");
  resetRateLimit();
});

afterEach(async () => {
  const { resetPool } = await import("@/server/db");
  await resetPool("intake");
  delete process.env.YULA_INTAKE_DATABASE_URL;
  delete process.env.YULA_MAIL_DATABASE_URL;
  delete process.env.YULA_PURGE_DATABASE_URL;
  delete process.env.YULA_DATABASE_SCHEMA;
  delete process.env.LEADS_ENABLED;
  delete process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
  delete process.env.SENDGRID_API_KEY;
  delete process.env.MAIL_FROM;
  delete process.env.LEADS_INTERNAL_ADDRESS;
  for (const key of Object.values(MAIL_IDENTITY_ENV)) delete process.env[key];
  delete process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  delete process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
  delete process.env.ALTCHA_ENABLED;
  delete process.env.ALTCHA_HMAC_KEY;
  vi.restoreAllMocks();
});

const ALTCHA_KEY = "test-only-altcha-key-DSR-0123456789abcdef-0123456789";

/** A real, freshly solved proof for `purpose`, encoded the way the widget posts it. */
async function proofFor(purpose: "data_request" | "lead" = "data_request", tamper = false): Promise<string> {
  const challenge = await createAltchaChallenge(purpose, { env: { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: ALTCHA_KEY } });
  const solution = await solveChallenge({ challenge, deriveKey });
  if (!solution) throw new Error("fixture could not be solved");
  const payload = {
    challenge: { parameters: { ...challenge.parameters }, signature: challenge.signature },
    solution: { counter: solution.counter + (tamper ? 1 : 0), derivedKey: solution.derivedKey, time: solution.time },
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

/**
 * Every submission in these tests solves a REAL proof: the server fixes the cost
 * (PBKDF2 x 5 000, prefix "00", about 256 attempts, ~1.3 M rounds) and spends each
 * proof once, so a proof can be neither cheaper nor reused. Measured on a loaded
 * dev machine: ~0.58 s per proof (30 proofs = 17 s); CI ~0.25 s. The tests that
 * COUNT 30-41 submissions therefore cannot fit vitest's 5 s default (WEB-059 P4b,
 * CI run 47000309304: 4 timeouts). The 14-case prerequisites test (14 proofs) timed
 * out the same way on main run 49991147506. Only those tests get this explicit timeout;
 * the global timeout is unchanged and no expectation is loosened.
 */
const COUNTING_TEST_TIMEOUT_MS = 60_000;

/** Submissions get a fresh valid proof unless the test says otherwise (`altcha` key present). */
async function post(payload: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/data-request/route");
  const isSubmission =
    typeof payload === "object" && payload !== null && !Array.isArray(payload) && "email" in payload;
  const submitted =
    isSubmission && !("altcha" in (payload as object))
      ? { ...(payload as Record<string, unknown>), altcha: await proofFor() }
      : payload;
  return POST(
    new Request(`${ORIGIN}/api/data-request`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      body: typeof submitted === "string" ? submitted : JSON.stringify(submitted),
    }),
  );
}

describe("submitting", () => {
  it("accepts a well-formed request and stores it pending", async () => {
    const res = await post({ email: "someone@example.com", requestType: "delete", locale: "en" });
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ status: "submitted" });
    const { rows } = await pool.query("SELECT verification_state FROM data_requests");
    expect(rows[0].verification_state).toBe("pending");
    const outbox = await pool.query("SELECT payload_json FROM event_outbox");
    expect(outbox.rows[0].payload_json.locale).toBe("en");
  });

  it("stores the product when the request names one (WEB-061 d1) and NULL when it does not", async () => {
    expect((await post({ email: "p1@example.com", requestType: "delete", product: "lifeos" })).status).toBe(202);
    expect((await post({ email: "p2@example.com", requestType: "delete", product: "motion" })).status).toBe(202);
    expect((await post({ email: "p3@example.com", requestType: "delete" })).status).toBe(202);
    const { rows } = await pool.query("SELECT email, product FROM data_requests ORDER BY email");
    expect(rows).toEqual([
      { email: "p1@example.com", product: "lifeos" },
      { email: "p2@example.com", product: "motion" },
      { email: "p3@example.com", product: null },
    ]);
  });

  it("one address can ask to delete its lifeos and its motion data: two requests; the same product twice stays one (WEB-061 d1)", async () => {
    const email = "both@example.com";
    for (const product of ["lifeos", "motion", "lifeos"]) {
      expect((await post({ email, requestType: "delete", product })).status).toBe(202);
    }
    const { rows } = await pool.query("SELECT product FROM data_requests WHERE email = $1 ORDER BY product", [email]);
    expect(rows).toEqual([{ product: "lifeos" }, { product: "motion" }]);
  });

  it("an unknown product is a 400 with the fixed code and stores nothing (WEB-061 d1)", async () => {
    const res = await post({ email: "p4@example.com", requestType: "delete", product: "evil<b>_PRODUCT" });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "product" });
    expect(text).not.toContain("_PRODUCT");
    expect((await pool.query("SELECT * FROM data_requests")).rowCount).toBe(0);
  });

  it("answers identically for an address we have never seen", async () => {
    // The property that matters: this endpoint must not become an oracle for
    // who is in the database.
    const known = await post({ email: "someone@example.com", requestType: "access" });
    const unknown = await post({ email: "nobody-here@example.com", requestType: "access" });
    expect(unknown.status).toBe(known.status);
    await expect(unknown.json()).resolves.toEqual(await known.json());
  });

  it("fails honestly with one generic 503 and no row when the write fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { resetPool } = await import("@/server/db");
    await resetPool("intake");
    process.env.YULA_DATABASE_SCHEMA = "public";
    process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl("public", INTAKE_ROLE); // rejected public schema

    const failed = await post({ email: "b@example.com", requestType: "delete" });
    expect(failed.status).toBe(503);
    await expect(failed.json()).resolves.toEqual(UNAVAILABLE_BODY);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
  });

  it("requires DB, keyring, exact base identity and both locale templates before writing", async () => {
    const cases: Array<[string, () => void]> = [
      ["database", () => { delete process.env.YULA_INTAKE_DATABASE_URL; }],
      ["key id", () => { delete process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]; }],
      ["key secret", () => { delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]; }],
      ["provider", () => { delete process.env.SENDGRID_API_KEY; }],
      ["sender", () => { delete process.env[MAIL_IDENTITY_ENV.fromEmail]; }],
      ["sender name", () => { delete process.env[MAIL_IDENTITY_ENV.fromName]; }],
      ["reply-to", () => { delete process.env[MAIL_IDENTITY_ENV.replyToEmail]; }],
      ["invalid sender", () => { process.env[MAIL_IDENTITY_ENV.fromEmail] = "other@yulalab.com"; }],
      ["invalid sender name", () => { process.env[MAIL_IDENTITY_ENV.fromName] = "YULALAB"; }],
      ["invalid reply-to", () => { process.env[MAIL_IDENTITY_ENV.replyToEmail] = "other@yulalab.com"; }],
      ["TR template", () => { delete process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR; }],
      ["EN template", () => { delete process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN; }],
      ["invalid TR template", () => {
        process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = "d-other";
      }],
      ["invalid EN template", () => {
        process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = "d-other";
      }],
    ];

    for (const [, remove] of cases) {
      remove();
      const response = await post({ email: "blocked@example.com", requestType: "access", locale: "tr" });
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual(UNAVAILABLE_BODY);
      expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);

      process.env.YULA_DATABASE_SCHEMA = SCHEMA;
      process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl(SCHEMA, INTAKE_ROLE);
      process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
      process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
      process.env.SENDGRID_API_KEY = "SG.test";
      configureMailIdentity();
      process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR =
        FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
      process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN =
        FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
      const { resetPool } = await import("@/server/db");
      await resetPool("intake");
    }
  }, COUNTING_TEST_TIMEOUT_MS);

  it("still reports shape problems, which are the caller's own mistake", async () => {
    expect((await post({ email: "not-an-email", requestType: "delete" })).status).toBe(400);
    expect((await post({ email: "a@b.co", requestType: "sell" })).status).toBe(400);
    expect((await post({ email: "a@b.co", requestType: "delete", locale: "fr" })).status).toBe(400);
    expect((await post({ email: "a@b.co", requestType: "delete", extra: 1 })).status).toBe(400);
  });

  it("accepts the ALTCHA proof under the 2 KB body cap that this endpoint has always had", async () => {
    const { POST } = await import("@/app/api/data-request/route");
    const body = JSON.stringify({
      email: `${"a".repeat(64)}@${"b".repeat(60)}.example.com`,
      requestType: "access",
      locale: "tr",
      altcha: await proofFor(),
    });
    expect(Buffer.byteLength(body)).toBeLessThan(2_048);
    const res = await POST(
      new Request(`${ORIGIN}/api/data-request`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body,
      }),
    );
    expect(res.status).toBe(202);
  });

  it("requires a genuine proof for THIS form before any durable admission", async () => {
    const missing = await post({ email: "missing-proof@example.com", requestType: "access", altcha: undefined });
    expect(missing.status).toBe(403);
    // A refusal is never a dead end: same error code as before, plus the one
    // support address to write to (WEB-127).
    expect(await missing.json()).toEqual({ error: "challenge", contact: "support@yulalab.com" });

    const bad = [
      "garbage",
      await proofFor("data_request", true), // a real challenge, not its solution
      await proofFor("lead"), // meant for the lead form
    ];
    for (const altcha of bad) {
      const refused = await post({ email: "bad-proof@example.com", requestType: "delete", altcha });
      expect(refused.status, altcha.slice(0, 12)).toBe(403);
    }
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(0);
  });

  it("spends a proof once: the same proof cannot submit a second request", async () => {
    const altcha = await proofFor();
    const first = await post({ email: "once@example.com", requestType: "access", altcha });
    expect(first.status).toBe(202);
    const replay = await post({ email: "once-again@example.com", requestType: "access", altcha });
    expect(replay.status).toBe(403);
    expect(await replay.json()).toEqual({ error: "challenge", contact: "support@yulalab.com" });
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
  });

  it("needs no proof while ALTCHA is off (a legal right is not cut off by a switch); a stray proof is ignored", async () => {
    delete process.env.ALTCHA_ENABLED;
    const none = await post({ email: "off@example.com", requestType: "correct", altcha: undefined });
    expect(none.status).toBe(202);
    const stray = await post({ email: "off2@example.com", requestType: "correct", altcha: "garbage" });
    expect(stray.status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(2);
    // Nothing is spent in the ledger while it is off.
    expect((await pool.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(0);
  });

  it("still applies the per-client rate limit while ALTCHA is off", async () => {
    delete process.env.ALTCHA_ENABLED;
    let limited = 0;
    for (let i = 0; i < 40; i += 1) {
      const res = await post({ email: `off-${i}@example.com`, requestType: "access", altcha: undefined }, {
        "x-forwarded-for": "203.0.113.19",
      });
      if (res.status === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it.each([
    ["missing_key", undefined],
    ["short_key", "too-short-to-sign-with"],
  ])("answers 503 and logs when the flag is on but the key is %s", async (reason, key) => {
    const proof = await proofFor();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    if (key === undefined) delete process.env.ALTCHA_HMAC_KEY;
    else process.env.ALTCHA_HMAC_KEY = key;
    const res = await post({ email: "key@example.com", requestType: "correct", altcha: proof });
    expect(res.status).toBe(503);
    // Never a dead end: the 503 carries the address, like the 429 does.
    await expect(res.json()).resolves.toEqual({ error: "temporarily_unavailable", contact: "support@yulalab.com" });
    expect(spy.mock.calls.map((call) => call.join(" "))).toEqual([
      `altcha misconfigured: ALTCHA_ENABLED=1 but ${reason}; refusing requests (503)`,
    ]);
    if (key) expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
  });

  it("does not call a request refused when the line broke after the rows were sent: it may be stored", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const altcha = await proofFor();
    const query = Client.prototype.query as (...args: unknown[]) => unknown;
    let sent = false;
    vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      const answer = query.apply(this, args);
      if (String(args[0]).includes("INSERT INTO data_requests")) sent = true;
      if (sent && args[0] === "COMMIT") {
        sent = false;
        const { stream } = (this as unknown as { connection: { stream: { end(): void; destroy(): void } } }).connection;
        setImmediate(() => stream.destroy());
      }
      return answer;
    } as never);
    const res = await post({ email: "broken-line@example.com", requestType: "delete", altcha });
    expect(res.status).toBe(503);
    // src/lib/forms/deletion-request.ts: not among the definite refusals, so the form says that it cannot confirm it.
    await expect(res.json()).resolves.toEqual({ error: "storage_unavailable", contact: "support@yulalab.com" });
  });

  it("answers 503, not 403, and keeps the proof unspent when the ledger is unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const altcha = await proofFor();
    await pool.query("ALTER TABLE request_gate_buckets RENAME TO request_gate_buckets_off");
    try {
      const res = await post({ email: "ledger@example.com", requestType: "access", altcha });
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual({ error: "temporarily_unavailable", contact: "support@yulalab.com" });
      expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
    } finally {
      await pool.query("ALTER TABLE request_gate_buckets_off RENAME TO request_gate_buckets");
    }
    expect((await post({ email: "ledger@example.com", requestType: "access", altcha })).status).toBe(202);
  });

  it("does not spend a proof when the site cannot take the request anyway", async () => {
    const altcha = await proofFor();
    delete process.env.SENDGRID_API_KEY;
    expect((await post({ email: "cfg@example.com", requestType: "access", altcha })).status).toBe(503);
    process.env.SENDGRID_API_KEY = "SG.test";
    expect((await post({ email: "cfg@example.com", requestType: "access", altcha })).status).toBe(202);
  });

  it("lets 100 distinct unverified recipients consume zero durable quota", async () => {
    for (let index = 0; index < 100; index += 1) {
      const response = await post(
        {
          email: `unverified-${index}@example.com`,
          requestType: "access",
          altcha: undefined,
        },
        { "x-forwarded-for": `198.51.100.${(index % 250) + 1}` },
      );
      expect(response.status).toBe(403);
    }
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(0);
  });
});

describe("verifying", () => {
  it("verifies with the token that was issued", async () => {
    const { createDataRequest } = await import("@/server/data-requests");
    const { token } = await createDataRequest(
      pool,
      { email: "a@b.co", requestType: "delete" },
      { now: new Date() },
    );
    await pool.query(
      `UPDATE data_requests
          SET verification_sent_at = now(),
              verification_expires_at = now() + interval '24 hours'
        WHERE verification_state = 'pending'`,
    );
    const res = await post({ token: linkOf(token) });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ verified: true });
  });

  it("answers 200 with verified:false for an unknown token, not 404, sealed or not", async () => {
    // A 404 would tell a caller which links are live.
    for (const token of ["f".repeat(64), "f".repeat(104), linkOf("f".repeat(64))]) {
      const res = await post({ token });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ verified: false });
    }
  });

  it("gives the same answer for a malformed token", async () => {
    const res = await post({ token: "nonsense" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ verified: false });
  });

  it("keeps an already-issued verification link valid after intake closes", async () => {
    const { createDataRequest } = await import("@/server/data-requests");
    const { token } = await createDataRequest(
      pool,
      { email: "accepted-before-close@example.com", requestType: "delete" },
      { now: new Date() },
    );
    await pool.query(
      `UPDATE data_requests
          SET verification_sent_at = now(),
              verification_expires_at = now() + interval '24 hours'
        WHERE verification_state = 'pending'`,
    );
    delete process.env.LEADS_ENABLED;

    const res = await post({ token: linkOf(token) });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ verified: true });
  });
});

describe("the surface is closed by default", () => {
  it("refuses new submissions unless collection is enabled", async () => {
    delete process.env.LEADS_ENABLED;
    const res = await post({ email: "a@b.co", requestType: "delete" });
    expect(res.status).toBe(503);
    // Never a dead end (WEB-059 D-5): the closed surface names the public address too.
    await expect(res.json()).resolves.toEqual({ error: "not_accepting_submissions", contact: "support@yulalab.com" });
    expect((await pool.query("SELECT * FROM data_requests")).rowCount).toBe(0);
  });
});

describe("abuse controls", () => {
  it("durable abuse boundary: spoofable headers cannot bypass same-type recipient dedupe", async () => {
    const first = await post(
      { email: "Victim@Example.com", requestType: "delete", locale: "tr" },
      { "x-forwarded-for": "203.0.113.10" },
    );
    const second = await post(
      { email: " victim@example.COM ", requestType: "delete", locale: "en" },
      {
        origin: "",
        "sec-fetch-site": "none",
        "x-forwarded-for": "198.51.100.77",
        "x-real-ip": "192.0.2.44",
      },
    );

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    await expect(first.json()).resolves.toEqual({ status: "submitted" });
    await expect(second.json()).resolves.toEqual({ status: "submitted" });
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
    // One mail; the second form left its place and nothing about the person (YL-092).
    expect((await pool.query("SELECT payload_json->>'locale' AS locale, payload_json->'repeated' AS repeated FROM event_outbox ORDER BY created_at")).rows)
      .toEqual([{ locale: "tr", repeated: null }, { locale: null, repeated: true }]);
  });

  it("does not let access suppress a later delete for the same normalized recipient", async () => {
    const access = await post({ email: "Victim@Example.com", requestType: "access", locale: "tr" });
    const deletion = await post({
      email: " victim@example.COM ",
      requestType: "delete",
      locale: "en",
    });
    expect(access.status).toBe(202);
    expect(deletion.status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(2);
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(2);
  });

  it("durable abuse boundary: duplicate and new-address responses remain indistinguishable", async () => {
    await post({ email: "same@example.com", requestType: "access", locale: "tr" });
    const duplicate = await post({ email: " SAME@example.com ", requestType: "access", locale: "en" });
    const fresh = await post({ email: "fresh@example.com", requestType: "delete", locale: "en" });

    expect(duplicate.status).toBe(fresh.status);
    await expect(duplicate.json()).resolves.toEqual(await fresh.json());
  });

  it("YL-064b: filing again gets the same answer after an open, a closed and no earlier request; only the open one stores no request", async () => {
    const answers: unknown[] = [];
    const file = async (email: string) => {
      const response = await post({ email, requestType: "delete", locale: "tr" });
      answers.push([response.status, [...response.headers], await response.text()]);
    };
    await file("open@example.com");
    await file("closed@example.com");
    await pool.query(`UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL, completed_at = now()
      WHERE email = 'closed@example.com'`);
    for (const email of ["open@example.com", "closed@example.com", "new@example.com"]) await file(email);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toEqual([202, expect.anything(), JSON.stringify({ status: "submitted" })]);
    const rows = await pool.query("SELECT email, count(*)::int AS n FROM data_requests GROUP BY email ORDER BY email");
    expect(rows.rows).toEqual([
      { email: "closed@example.com", n: 2 }, { email: "new@example.com", n: 1 }, { email: "open@example.com", n: 1 },
    ]);
  });

  it("security hardening: a full mail bucket cannot reveal whether a recent recipient exists (202, stored, deferred)", async () => {
    const { createDataRequest } = await import("@/server/data-requests");
    const { DATA_REQUEST_MAIL_LIMIT } = await import("@/server/mail-admission");
    const now = new Date();
    await createDataRequest(
      pool,
      { email: "recent-at-capacity@example.com", requestType: "access", locale: "tr" },
      { now },
    );
    for (let index = 1; index < DATA_REQUEST_MAIL_LIMIT; index += 1) {
      await createDataRequest(
        pool,
        { email: `capacity-${index}@example.com`, requestType: "access", locale: "tr" },
        { now },
      );
    }

    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const recent = await post(
      { email: " RECENT-at-capacity@example.com ", requestType: "access", locale: "en" },
      {
        origin: "",
        "sec-fetch-site": "none",
        "x-forwarded-for": "203.0.113.100",
        "x-real-ip": "192.0.2.100",
      },
    );
    const fresh = await post(
      { email: "fresh-at-capacity@example.com", requestType: "access", locale: "en" },
      {
        origin: "",
        "sec-fetch-site": "none",
        "x-forwarded-for": "198.51.100.200",
        "x-real-ip": "192.0.2.200",
      },
    );

    expect(recent.status).toBe(202);
    expect(fresh.status).toBe(recent.status);
    await expect(fresh.json()).resolves.toEqual(await recent.json());
    // WEB-059 P4b: the answer is the same 202, but the fresh request is NOT
    // lost: it is stored and its mail deferred. The duplicate stored no request
    // and gets no mail, but waits for a place like one (YL-092).
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
    expect(
      (await pool.query("SELECT 1 FROM event_outbox JOIN data_requests AS r ON r.id = aggregate_id WHERE event_type = 'data_request_verification'"))
        .rowCount,
    ).toBe(DATA_REQUEST_MAIL_LIMIT + 1);
    expect(
      (await pool.query("SELECT payload_json->'repeated' AS repeated FROM event_outbox WHERE payload_json->>'requestDeferred' = 'true' ORDER BY created_at"))
        .rows,
    ).toEqual([{ repeated: true }, { repeated: null }]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("deferred");
    expect(warnings.join(" ")).not.toContain("recent-at-capacity@example.com");
    expect(warnings.join(" ")).not.toContain("fresh-at-capacity@example.com");
  });

  it("storage ceiling: one below it is stored (202); at it the answer is 429 with the contact address and nothing is stored", async () => {
    const { DATA_REQUEST_DAILY_ROW_CAP } = await import("@/server/mail-admission");
    await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_queue_expires_at, purge_at, created_at)
       SELECT 'cap-' || i || '@example.com', 'access', 'pending', md5(i::text) || md5((i + 7)::text),
              'k', now() + interval '30 days', now() + interval '30 days', now() - interval '2 hours'
         FROM generate_series(1, $1) i`,
      [DATA_REQUEST_DAILY_ROW_CAP - 1],
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    const below = await post(
      { email: "last-place@example.com", requestType: "access", locale: "en" },
      { origin: "", "sec-fetch-site": "none", "x-forwarded-for": "203.0.113.50", "x-real-ip": "192.0.2.50" },
    );
    expect(below.status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests WHERE email = 'last-place@example.com'")).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_DAILY_ROW_CAP);

    const atCeiling = await post(
      { email: "over-the-ceiling@example.com", requestType: "access", locale: "en" },
      { origin: "", "sec-fetch-site": "none", "x-forwarded-for": "198.51.100.60", "x-real-ip": "192.0.2.60" },
    );
    expect(atCeiling.status).toBe(429);
    await expect(atCeiling.json()).resolves.toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    expect(atCeiling.headers.get("retry-after")).toBe("3600");
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(DATA_REQUEST_DAILY_ROW_CAP);
    expect((await pool.query("SELECT 1 FROM data_requests WHERE email = 'over-the-ceiling@example.com'")).rowCount).toBe(0);
    expect(errors.join(" ")).toContain("data request storage ceiling reached: refusing new requests (429)");
    expect(errors.join(" ")).not.toContain("over-the-ceiling@example.com");
  });

  it("no room in the mail quota within a day: 429 with the contact address, no time promised, nothing stored, one alert (YL-062)", async () => {
    await pool.query("ALTER TABLE event_outbox ADD COLUMN IF NOT EXISTS send_started_at timestamptz"); // migration 0015
    await pool.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
      SELECT 'data_request_verification', gen_random_uuid(), '{}' FROM generate_series(1, 12)`);
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
    const quota = { MAIL_QUOTA_ENABLED: "1", MAIL_QUOTA_DAY: "5", MAIL_QUOTA_OTHER_PRODUCTS_PERCENT: "0", MAIL_QUOTA_TIME_ZONE: "UTC" };
    Object.assign(process.env, quota);
    try {
      const refused = await post(
        { email: "no-room@example.com", requestType: "access", locale: "en" },
        { origin: "", "sec-fetch-site": "none", "x-forwarded-for": "203.0.113.51", "x-real-ip": "192.0.2.51" },
      );
      expect(refused.status).toBe(429);
      await expect(refused.json()).resolves.toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
      expect(refused.headers.get("retry-after")).toBeNull();
    } finally {
      for (const name of Object.keys(quota)) delete process.env[name];
    }
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM event_outbox WHERE payload_json->>'alert' = 'true'")).rowCount).toBe(1);
    expect(errors).toEqual(["mail quota used up: new data requests are refused until it has room again",
      "data request refused (429): the mail quota has no room for its verification mail"]);
  });

  it("security hardening: a rollback failure at capacity remains a generic 503", async () => {
    const dbModule = await import("@/server/db");
    const release = vi.fn();
    const query = vi.fn(async (sql: string) => {
      if (sql === "ROLLBACK") throw new Error("rollback unavailable");
      if (sql.includes("SELECT count(*)::int AS accepted")) {
        return { rows: [{ accepted: 100 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    // The first pool the route asks for serves the ALTCHA proof (real ledger);
    // the capacity/rollback path after it gets the scripted one.
    const realGetPool = dbModule.getPool;
    vi.spyOn(dbModule, "getPool")
      .mockImplementationOnce((...args) => realGetPool(...args))
      .mockReturnValue({
        connect: async () => ({ query, release }),
      } as never);
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    const response = await post({
      email: "rollback-capacity@example.com",
      requestType: "access",
      locale: "tr",
    });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual(UNAVAILABLE_BODY);
    expect(release).toHaveBeenCalledWith(true);
    expect(errors.join(" ")).not.toContain("rollback-capacity@example.com");
  });

  it("rate-limits a flood without throttling a second client", async () => {
    let limited = 0;
    for (let i = 0; i < 40; i += 1) {
      const res = await post({ email: `x${i}@example.com`, requestType: "access" }, {
        "x-forwarded-for": "203.0.113.9",
      });
      if (res.status === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
    const other = await post({ email: "other@example.com", requestType: "access" }, {
      "x-forwarded-for": "198.51.100.4",
    });
    expect(other.status).toBe(202);
  }, COUNTING_TEST_TIMEOUT_MS);

  it("rejects a foreign origin", async () => {
    expect((await post({ email: "a@b.co", requestType: "delete" }, { origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("PII stays out of the logs", () => {
  it("logs only a shape when the write fails", async () => {
    const errors: string[] = [];
    const { inspect } = await import("node:util");
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" "));
    });
    const { resetPool } = await import("@/server/db");
    await resetPool("intake");
    process.env.YULA_DATABASE_SCHEMA = "public";
    process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl("public", INTAKE_ROLE);

    await post({ email: "kaan.kocak@example.com", requestType: "delete" });
    const logged = errors.join("\n");
    expect(logged).not.toContain("kaan.kocak@example.com");
  });
});

// SEC-WEB-03: real limiter threshold and invalid-input classes for
// /api/data-request. Existing flood test only asserts "some 429"; the exact
// 30-per-60 s budget and the ordering against validation are pinned here.
describe("SEC-WEB-03 rate limit threshold", () => {
  const IP_A = { "x-forwarded-for": "203.0.113.60" };
  const IP_B = { "x-forwarded-for": "198.51.100.60" };
  const valid = (i: number) => ({ email: `dsr-limit-${i}@example.com`, requestType: "access" });

  it("accepts exactly 30 requests per client and answers the 31st with 429 rate_limited", async () => {
    for (let i = 1; i <= 30; i += 1) {
      const res = await post(valid(i), IP_A);
      expect(res.status, `request ${i}`).toBe(202);
    }
    const limited = await post(valid(31), IP_A);
    expect(limited.status).toBe(429);
    expect(await limited.text()).toBe(
      JSON.stringify({ error: "rate_limited", contact: "support@yulalab.com" }),
    );
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await post(valid(99), IP_B)).status).toBe(202);
  }, COUNTING_TEST_TIMEOUT_MS);

  it("does not spend the budget on malformed JSON, non-object JSON or unknown fields", async () => {
    for (let i = 0; i < 31; i += 1) {
      expect((await post("{not json", IP_A)).status).toBe(400);
      expect((await post({ email: "a@b.co", requestType: "access", extra: 1 }, IP_A)).status).toBe(400);
    }
    expect((await post(valid(1), IP_A)).status).toBe(202);
  }, COUNTING_TEST_TIMEOUT_MS);

  // Documents CURRENT behaviour, which differs from /api/leads: here the
  // limiter runs BEFORE email/requestType/locale validation, so those 400s
  // do consume the budget.
  it("spends the budget on field-value validation errors (limiter runs before them)", async () => {
    for (let i = 0; i < 30; i += 1) {
      expect((await post({ email: "a@b.co", requestType: "sell" }, IP_A)).status).toBe(400);
    }
    expect((await post(valid(1), IP_A)).status).toBe(429);
  }, COUNTING_TEST_TIMEOUT_MS);
});

describe("SEC-WEB-03 invalid input classes", () => {
  const SECRET = "SENTINEL-PERSONAL-VALUE";

  async function expectRejected(res: Response, status: number, error?: string) {
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    if (error !== undefined) expect(JSON.parse(text)).toEqual({ error });
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
  }

  it("rejects a body over 2 048 bytes with 413 too_large", async () => {
    const big = JSON.stringify({ email: "a@b.co", requestType: "access", locale: "tr", token: "t".repeat(2_100) });
    expect(Buffer.byteLength(big)).toBeGreaterThan(2_048);
    await expectRejected(await post(big), 413, "too_large");
  });

  it("rejects malformed JSON with 400 malformed_json", async () => {
    await expectRejected(await post(`{"email": "${SECRET}"`), 400, "malformed_json");
  });

  it.each([["array", "[1]"], ["null", "null"], ["string", `"${SECRET}"`]])(
    "rejects a JSON %s body with 400 malformed_json",
    async (_label, raw) => {
      await expectRejected(await post(raw), 400, "malformed_json");
    },
  );

  it.each([
    ["email", { email: SECRET, requestType: "access" }],
    ["requestType", { email: "a@b.co", requestType: SECRET }],
    ["locale", { email: "a@b.co", requestType: "access", locale: SECRET }],
  ])("rejects an invalid %s with 400 naming only the field", async (field, payload) => {
    await expectRejected(await post(payload), 400, field);
  });

  it("rejects an unknown field with 400 unknown_field and never echoes the attacker-chosen name (WEB-136)", async () => {
    // The sentinel is the FIELD NAME here: expectRejected fails if it appears anywhere in the body.
    await expectRejected(await post({ email: "a@b.co", requestType: "access", [SECRET]: 1 }), 400, "unknown_field");
  });
});

// WEB-059 P1: the durable counter in front of createDataRequest. Flag-gated;
// submissions only (the verification arm is not counted).
describe("durable request gate", () => {
  // The gate trusts only the address that the host's edge writes, never a
  // header a caller can send; `ip` here is what the host would report.
  const IP = "203.0.113.90";
  const valid = (i: number) => ({ email: `dsr-gate-${i}@example.com`, requestType: "access" });
  async function postFrom(ip: string | null, payload: unknown, headers: Record<string, string> = {}) {
    if (ip) process.env.YULA_PLATFORM = "cloudflare";
    try {
      return await post(payload, ip ? { ...headers, "cf-connecting-ip": ip } : headers);
    } finally {
      delete process.env.YULA_PLATFORM;
    }
  }

  beforeEach(async () => {
    await pool.query("TRUNCATE request_gate_buckets, request_gate_salts");
    const { resetRequestGateCache } = await import("@/server/request-gate");
    resetRequestGateCache();
    process.env.REQUEST_GATE_ENABLED = "1";
  });
  afterEach(() => {
    delete process.env.REQUEST_GATE_ENABLED;
  });

  it("answers the 5th submission from one IP in a day with 429, contact address and Retry-After (WEB-125: 4 a day)", async () => {
    for (let i = 1; i <= 4; i += 1) expect((await postFrom(IP, valid(i))).status, `request ${i}`).toBe(202);
    const refused = await postFrom(IP, valid(5));
    expect(refused.status).toBe(429);
    await expect(refused.json()).resolves.toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    const retry = Number(refused.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    // The DAY rule refused it: the wait may run to the end of the UTC day.
    expect(retry).toBeLessThanOrEqual(86_400);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(4);
    // Another client is unaffected; the counter holds no raw IP.
    expect((await postFrom("198.51.100.90", valid(7))).status).toBe(202);
    const { rows } = await pool.query("SELECT t::text AS row FROM request_gate_buckets t");
    expect(rows.every((r) => !r.row.includes("203.0.113") && !r.row.includes("198.51.100"))).toBe(true);
    // WEB-131: six real ALTCHA proofs are solved here (4 + the refused 5th + another client); same budget as the counting tests.
  }, COUNTING_TEST_TIMEOUT_MS);

  it("counts the wider IPv6 network too: many networks of one home are stopped, the next home is not (YL-072b)", async () => {
    const { GATE_RULES } = await import("@/server/request-gate");
    const limit = GATE_RULES.dataRequestHomeDay.limit;
    for (let n = 0; n < limit; n += 1) expect((await postFrom(`2001:db8:1:${n.toString(16)}::1`, valid(n))).status, `request ${n}`).toBe(202);
    expect((await postFrom("2001:db8:1:ff::1", valid(98))).status).toBe(429);
    expect((await postFrom("2001:db8:1:100::1", valid(99))).status).toBe(202);
    const { rows } = await pool.query("SELECT hits FROM request_gate_buckets WHERE scope = 'dsr_site_day'");
    expect(rows).toEqual([{ hits: limit + 1 }]);
  }, COUNTING_TEST_TIMEOUT_MS);

  it("cannot be dodged by forged forwarding headers: no platform address means one shared anonymous bucket", async () => {
    const { GATE_RULES } = await import("@/server/request-gate");
    for (let i = 1; i <= GATE_RULES.dataRequestAnonHour.limit; i += 1) {
      const res = await postFrom(null, valid(i), { "x-forwarded-for": `198.51.100.${i}` });
      expect(res.status, `request ${i}`).toBe(202);
    }
    const refused = await postFrom(null, valid(99), { "x-forwarded-for": "198.51.100.250" });
    expect(refused.status).toBe(429);
    // (spent ALTCHA proofs share the table under their own scope; they are not counter rows)
    const { rows } = await pool.query("SELECT scope FROM request_gate_buckets WHERE scope <> 'altcha_used'");
    expect(rows.map((r) => r.scope).sort()).toEqual(["dsr_anon_day", "dsr_anon_hour"]);
    // WEB-131: 15 + 1 real ALTCHA proofs are solved here; the default 5 s limit timed out locally
    // (CI passed). Same justified budget as the other counting tests; no expectation changed.
  }, COUNTING_TEST_TIMEOUT_MS);

  it("does not spend the counter on an invalid proof or a malformed email", async () => {
    for (let i = 0; i < 8; i += 1) expect((await postFrom(IP, { ...valid(i), altcha: "garbage" })).status).toBe(403);
    expect((await postFrom(IP, { email: "nope", requestType: "access" })).status).toBe(400);
    // Not even a spent-proof row: a refused proof touches nothing durable.
    expect((await pool.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
  });

  it("fails closed with the generic 503 and no row when the counter is unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The day's salt belongs to the counter only; the spent-proof ledger works without it.
    await pool.query("ALTER TABLE request_gate_salts RENAME TO request_gate_salts_off");
    try {
      const res = await postFrom(IP, valid(1));
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual(UNAVAILABLE_BODY);
      expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
    } finally {
      await pool.query("ALTER TABLE request_gate_salts_off RENAME TO request_gate_salts");
    }
  });

  it("does nothing while the flag is off", async () => {
    delete process.env.REQUEST_GATE_ENABLED;
    for (let i = 1; i <= 7; i += 1) expect((await postFrom(IP, valid(i))).status).toBe(202);
    expect(
      (await pool.query("SELECT count(*)::int AS n FROM request_gate_buckets WHERE scope <> 'altcha_used'")).rows[0].n,
    ).toBe(0);
  });
});
