import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./helpers/attribution-db";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { ORIGIN, SECRET_EMAIL, dsrBody, loggedText, send } from "./helpers/forms-requests";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { linkOf } from "./helpers/request-link";

installFakeTemplateIds();

/**
 * WEB-029, database-backed half of the /api/data-request negative suite
 * (CI, disposable PostgreSQL). Schema setup mirrors data-request-route.test.ts
 * so the role split is the shipped one. The no-database half is
 * forms-negative.test.ts.
 */
const SCHEMA = "t_forms_negative_dsr";
const INTAKE_ROLE = "t_forms_neg_dsr_intake";
const MAIL_ROLE = "t_forms_neg_dsr_mail";
const PURGE_ROLE = "t_forms_neg_dsr_purge";
let pool: Pool;
const UNAVAILABLE_BODY = { error: "temporarily_unavailable", contact: "support@yulalab.com" };

const roleLoginUrl = (schema: string, username: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.username = username;
  return url.toString();
};

const state = vi.hoisted(() => ({ failOn: undefined as RegExp | undefined }));
vi.mock("@/server/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/db")>();
  const { poolFailingOn: wrap } = await import("./helpers/forms-db");
  return {
    ...original,
    getPool: async (role: "intake" | "mail" | "purge") => {
      const real = await original.getPool(role);
      return state.failOn ? wrap(real, state.failOn) : real;
    },
  };
});

const count = async (table: string) => (await pool.query(`SELECT 1 FROM ${table}`)).rowCount;
const counts = async () => ({ requests: await count("data_requests"), outbox: await count("event_outbox") });
let spies: Array<ReturnType<typeof vi.spyOn>>;

beforeAll(async () => {
  pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 6 });
  const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
  const migrations = [
    "../db/migrations/0001_attribution.sql",
    "../db/migrations/0002_leads_consents_outbox.sql",
    "../db/migrations/0003_data_request_verification.sql",
  ].map(read).join("\n");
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
    ${read("../db/migrations/0004_access_boundary.sql")}
    ${read("../db/migrations/0009_request_gate.sql")}
    COMMIT;
  `);
});

afterAll(async () => {
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE};
    COMMIT;`);
  await pool.end();
});

beforeEach(async () => {
  spies = [
    vi.spyOn(console, "error").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "log").mockImplementation(() => {}),
  ];
  state.failOn = undefined;
  await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  await pool.query("TRUNCATE request_gate_buckets, request_gate_salts");
  process.env.YULA_DATABASE_SCHEMA = SCHEMA;
  process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl(SCHEMA, INTAKE_ROLE);
  process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
  process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  process.env.LEADS_ENABLED = "1";
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-12-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
  process.env.SENDGRID_API_KEY = "SG.test";
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
  delete process.env.ALTCHA_ENABLED; // a legal right is not cut off by the proof switch; see data-request-route.test.ts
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
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
    "SENDGRID_API_KEY",
    ...Object.values(MAIL_IDENTITY_ENV),
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR",
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN",
  ]) {
    delete process.env[key];
  }
  vi.restoreAllMocks();
});

/** Rows of a repeated form: the place of a mail, with nothing about the person (YL-092). */
const places = async () => (await pool.query(`SELECT 1 FROM event_outbox WHERE payload_json = '{"repeated": true}'`)).rowCount;

describe("a repeated data request", () => {
  it("the same request twice: both 202 with the identical body, one stored row, one mail and one place", async () => {
    const first = await send("dsr", dsrBody(), { "x-forwarded-for": "203.0.113.1" });
    const second = await send("dsr", dsrBody(), { "x-forwarded-for": "203.0.113.1" });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(await second.json()).toEqual(await first.json());
    expect([await counts(), await places()]).toEqual([{ requests: 1, outbox: 2 }, 1]);
  });

  it("6 identical requests at the same instant: all 202, one row and one mail (the recipient lock serialises them)", async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) => send("dsr", dsrBody(), { "x-forwarded-for": `203.0.113.${10 + i}` })),
    );
    expect(responses.map((r) => r.status)).toEqual(Array(6).fill(202));
    expect(new Set(await Promise.all(responses.map((r) => r.text()))).size).toBe(1);
    expect([await counts(), await places()]).toEqual([{ requests: 1, outbox: 6 }, 5]);
  });
});

describe("a write that fails half way leaves nothing behind", () => {
  it.each([
    ["the request row", /INSERT INTO data_requests/i],
    ["the outbox row", /INSERT INTO event_outbox/i],
  ])("failing on %s: the fixed 503 + contact, no request row, no outbox row, no address in a log", async (_label, pattern) => {
    state.failOn = pattern;
    const res = await send("dsr", dsrBody());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(UNAVAILABLE_BODY);
    expect(loggedText(...(spies as never[]))).not.toContain(SECRET_EMAIL);
    expect(loggedText(...(spies as never[]))).not.toContain("hunter2");
    expect(await counts()).toEqual({ requests: 0, outbox: 0 });
  });

  it("the retry after the outage stores one complete request", async () => {
    state.failOn = /INSERT INTO event_outbox/i;
    expect((await send("dsr", dsrBody(), { "x-forwarded-for": "203.0.113.40" })).status).toBe(503);
    state.failOn = undefined;
    expect((await send("dsr", dsrBody(), { "x-forwarded-for": "203.0.113.40" })).status).toBe(202);
    expect(await counts()).toEqual({ requests: 1, outbox: 1 });
  });
});

describe("open and closed mode against a live schema", () => {
  it("open: stored", async () => {
    expect((await send("dsr", dsrBody())).status).toBe(202);
    expect((await counts()).requests).toBe(1);
  });

  it.each([undefined, "0", "true"])("closed (LEADS_ENABLED=%j): 503 + contact and no row", async (value) => {
    if (value === undefined) delete process.env.LEADS_ENABLED;
    else process.env.LEADS_ENABLED = value;
    const res = await send("dsr", dsrBody());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_accepting_submissions", contact: "support@yulalab.com" });
    expect(await counts()).toEqual({ requests: 0, outbox: 0 });
  });

  it("closed does not break verification: an unknown token is still the 200 verified:false", async () => {
    delete process.env.LEADS_ENABLED;
    const res = await send("dsr", { token: linkOf("a".repeat(64)) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verified: false });
  });
});

describe("refusals never write", () => {
  it("403, 413 and malformed JSON leave the tables empty", async () => {
    expect((await send("dsr", dsrBody(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await send("dsr", dsrBody({ email: `${"a".repeat(3_000)}@example.com` }))).status).toBe(413);
    expect((await send("dsr", "{nope")).status).toBe(400);
    expect(await counts()).toEqual({ requests: 0, outbox: 0 });
  });
});
