import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { poolFailingOn } from "./helpers/forms-db";
import {
  ORIGIN,
  SECRET_EMAIL,
  SECRET_MESSAGE,
  SECRET_NAME,
  leadBody,
  loggedText,
  send,
  sizedStream,
  sendStream,
} from "./helpers/forms-requests";

/**
 * WEB-029, database-backed half of the /api/leads negative suite. Needs the
 * disposable test PostgreSQL (CI); it never runs against anything else
 * (requireTestDatabaseUrl fails closed). The no-database half is
 * forms-negative.test.ts.
 */
const SCHEMA = "t_forms_negative_leads";
let pool: Pool;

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

const localLoginUrl = (schema: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.username = process.env.USER ?? "postgres";
  return url.toString();
};

const count = async (table: string) => (await pool.query(`SELECT 1 FROM ${table}`)).rowCount;
const counts = async () => ({
  leads: await count("leads"),
  consents: await count("lead_consents"),
  outbox: await count("event_outbox"),
});

let spies: Array<ReturnType<typeof vi.spyOn>>;

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  await pool.query(
    readFileSync(path.resolve(import.meta.dirname, "../db/migrations/0002_leads_consents_outbox.sql"), "utf8"),
  );
});

afterAll(async () => {
  await dropSchema(pool, SCHEMA);
});

beforeEach(async () => {
  spies = [
    vi.spyOn(console, "error").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "log").mockImplementation(() => {}),
  ];
  state.failOn = undefined;
  await pool.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
  process.env.YULA_DATABASE_SCHEMA = SCHEMA;
  process.env.YULA_INTAKE_DATABASE_URL = localLoginUrl(SCHEMA);
  process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
  process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  process.env.LEADS_ENABLED = "1";
  delete process.env.ALTCHA_ENABLED;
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
  ]) {
    delete process.env[key];
  }
  vi.restoreAllMocks();
});

describe("a repeated submission stores one lead", () => {
  it("the same request twice: one row each, and the second answer equals the first", async () => {
    const first = await send("leads", leadBody(), { "x-forwarded-for": "203.0.113.1" });
    const second = await send("leads", leadBody(), { "x-forwarded-for": "203.0.113.1" });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(await first.json());
    expect(await counts()).toEqual({ leads: 1, consents: 1, outbox: 1 });
  });

  it("8 identical requests at the same instant (a double-click, a retrying proxy): all 201, one receipt, one row each", async () => {
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) => send("leads", leadBody(), { "x-forwarded-for": `203.0.113.${10 + i}` })),
    );
    expect(responses.map((r) => r.status)).toEqual(Array(8).fill(201));
    const receipts = new Set((await Promise.all(responses.map((r) => r.json()))).map((b) => b.receiptId));
    expect(receipts.size).toBe(1);
    expect(await counts()).toEqual({ leads: 1, consents: 1, outbox: 1 });
  });

  it("different content from the same person is NOT swallowed as a duplicate", async () => {
    await send("leads", leadBody(), { "x-forwarded-for": "203.0.113.30" });
    const other = await send("leads", leadBody({ message: "A different question entirely." }), {
      "x-forwarded-for": "203.0.113.30",
    });
    expect(other.status).toBe(201);
    expect((await counts()).leads).toBe(2);
  });
});

describe("a write that fails half way leaves nothing behind", () => {
  it.each([
    ["the consent row", /INSERT INTO lead_consents/i],
    ["the outbox row", /INSERT INTO event_outbox/i],
  ])("failing on %s: 503, fixed body, no lead, no consent, no outbox row, nothing personal in body or logs", async (_label, pattern) => {
    state.failOn = pattern;
    const res = await send("leads", leadBody());
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "storage_unavailable" });
    for (const secret of [SECRET_NAME, SECRET_EMAIL, SECRET_MESSAGE, "hunter2"]) {
      expect(text).not.toContain(secret);
      expect(loggedText(...(spies as never[]))).not.toContain(secret);
    }
    expect(await counts()).toEqual({ leads: 0, consents: 0, outbox: 0 });
  });

  it("the visitor's retry after the outage stores exactly one complete lead (no ghost from the failed attempt)", async () => {
    state.failOn = /INSERT INTO event_outbox/i;
    expect((await send("leads", leadBody(), { "x-forwarded-for": "203.0.113.40" })).status).toBe(503);
    state.failOn = undefined;
    const retry = await send("leads", leadBody(), { "x-forwarded-for": "203.0.113.40" });
    expect(retry.status).toBe(201);
    expect(await counts()).toEqual({ leads: 1, consents: 1, outbox: 1 });
  });

  it("the database refuses connections (nothing listening): 503, fixed body, and the failure does not hang", async () => {
    // Port 1 on loopback: refused immediately, no shared server is contacted.
    process.env.YULA_INTAKE_DATABASE_URL = `postgres://${process.env.USER ?? "postgres"}@127.0.0.1:1/forms_negative?options=${encodeURIComponent(`-c search_path=${SCHEMA}`)}`;
    const started = performance.now();
    const res = await send("leads", leadBody());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "storage_unavailable" });
    expect(performance.now() - started).toBeLessThan(6_000);
    expect(loggedText(...(spies as never[]))).not.toContain(SECRET_EMAIL);
    expect(await counts()).toEqual({ leads: 0, consents: 0, outbox: 0 });
  });
});

describe("open and closed mode against a live schema", () => {
  it("open (LEADS_ENABLED=1): a valid lead is stored", async () => {
    expect((await send("leads", leadBody())).status).toBe(201);
    expect((await counts()).leads).toBe(1);
  });

  it.each([undefined, "0", "true"])("closed (LEADS_ENABLED=%j): 503 and not one row, even for a valid lead", async (value) => {
    if (value === undefined) delete process.env.LEADS_ENABLED;
    else process.env.LEADS_ENABLED = value;
    const res = await send("leads", leadBody());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_accepting_submissions" });
    expect(await counts()).toEqual({ leads: 0, consents: 0, outbox: 0 });
  });
});

describe("refusals never write", () => {
  it("403, 413, malformed, honeypot and a refused origin together leave the tables empty", async () => {
    expect((await send("leads", leadBody(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await send("leads", leadBody({ message: "x".repeat(17_000) }))).status).toBe(413);
    const { stream } = sizedStream(100_000);
    expect((await sendStream("leads", stream, { "content-length": "5" })).status).toBe(413);
    expect((await send("leads", "{not json")).status).toBe(400);
    expect((await send("leads", leadBody({ website: "bot" }))).status).toBe(201); // decoy
    expect(await counts()).toEqual({ leads: 0, consents: 0, outbox: 0 });
  });
});
