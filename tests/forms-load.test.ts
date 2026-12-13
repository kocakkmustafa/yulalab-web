import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { percentile } from "./helpers/forms-db";
import { ORIGIN, leadBody, send } from "./helpers/forms-requests";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  deriveDataRequestToken,
} from "@/server/data-request-token";

/**
 * WEB-029 measurement: N >= 200 requests against the disposable test database,
 * through the real route handlers, with bounded concurrency and the production
 * pool size (max 1 per instance, see src/server/db.ts).
 *
 *   reads  : 200 data-request verification lookups (one indexed UPDATE each)
 *   writes : 100 distinct leads (below the 120/day lead storage ceiling)
 *
 * Thresholds, never loosened here: unexpected-error rate < 1 %, read p95 <= 500 ms,
 * write p95 <= 1 000 ms. A response counts as expected when it is the documented
 * answer (200 for a lookup, 201 for a lead); a 429/5xx or a thrown error is
 * "unexpected". Set FORMS_LOAD_REPORT_ONLY=1 to print the numbers without
 * asserting them (use only if CI timing proves unstable; the measurement is then
 * "not verified", not "passed").
 *
 * The result is printed as one `FORMS_LOAD_RESULT {...}` JSON line.
 */
const SCHEMA = "t_forms_load";
const READS = 200;
const WRITES = 100;
const CONCURRENCY = 10;
const THRESHOLDS = { errorRate: 0.01, readP95Ms: 500, writeP95Ms: 1_000 } as const;
const REPORT_ONLY = process.env.FORMS_LOAD_REPORT_ONLY === "1";
const DSR_SECRET = "test-only-current-data-request-secret-32-bytes";
let pool: Pool;

const localLoginUrl = (schema: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.username = process.env.USER ?? "postgres";
  return url.toString();
};

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  for (const file of ["0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]) {
    await pool.query(readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8"));
  }
});

afterAll(async () => {
  await dropSchema(pool, SCHEMA);
});

beforeEach(async () => {
  await pool.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
  process.env.YULA_DATABASE_SCHEMA = SCHEMA;
  process.env.YULA_INTAKE_DATABASE_URL = localLoginUrl(SCHEMA);
  process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
  process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  process.env.LEADS_ENABLED = "1";
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-12-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = DSR_SECRET;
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
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  ]) {
    delete process.env[key];
  }
  vi.restoreAllMocks();
});

type Sample = { ms: number; expected: boolean };

/** Runs `total` jobs with at most `concurrency` in flight; a throw is an unexpected sample. */
async function drive(total: number, concurrency: number, job: (i: number) => Promise<boolean>): Promise<Sample[]> {
  const samples: Sample[] = [];
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= total) return;
      const started = performance.now();
      let expected = false;
      try {
        expected = await job(i);
      } catch {
        expected = false;
      }
      samples.push({ ms: performance.now() - started, expected });
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return samples;
}

const ipFor = (i: number, block: number) => `10.${block}.${Math.floor(i / 250)}.${(i % 250) + 1}`;

describe("form load (test database)", () => {
  it(`serves ${READS} reads and ${WRITES} writes within the error and latency thresholds`, async () => {
    const reads = await drive(READS, CONCURRENCY, async (i) => {
      const token = deriveDataRequestToken(randomUUID(), DSR_SECRET);
      const res = await send("dsr", { token }, { "x-forwarded-for": ipFor(i, 1) });
      return res.status === 200 && (await res.json()).verified === false;
    });
    const writes = await drive(WRITES, CONCURRENCY, async (i) => {
      const res = await send("leads", leadBody({ message: `Load test inquiry number ${i}` }), {
        "x-forwarded-for": ipFor(i, 2),
      });
      return res.status === 201;
    });

    const all = [...reads, ...writes];
    const unexpected = all.filter((s) => !s.expected).length;
    const result = {
      requests: all.length,
      concurrency: CONCURRENCY,
      poolMaxPerInstance: 1,
      unexpectedErrors: unexpected,
      errorRate: unexpected / all.length,
      read: {
        n: reads.length,
        p50Ms: Math.round(percentile(reads.map((s) => s.ms), 50)),
        p95Ms: Math.round(percentile(reads.map((s) => s.ms), 95)),
        maxMs: Math.round(Math.max(...reads.map((s) => s.ms))),
      },
      write: {
        n: writes.length,
        p50Ms: Math.round(percentile(writes.map((s) => s.ms), 50)),
        p95Ms: Math.round(percentile(writes.map((s) => s.ms), 95)),
        maxMs: Math.round(Math.max(...writes.map((s) => s.ms))),
      },
      thresholds: THRESHOLDS,
      mode: REPORT_ONLY ? "report-only (thresholds NOT asserted)" : "asserted",
    };
    // eslint-disable-next-line no-console
    console.info(`FORMS_LOAD_RESULT ${JSON.stringify(result)}`);

    // What was measured really happened, whatever the mode.
    expect(all.length).toBeGreaterThanOrEqual(200);
    if (REPORT_ONLY) return;

    expect(result.errorRate).toBeLessThan(THRESHOLDS.errorRate);
    expect(result.read.p95Ms).toBeLessThanOrEqual(THRESHOLDS.readP95Ms);
    expect(result.write.p95Ms).toBeLessThanOrEqual(THRESHOLDS.writeP95Ms);
    // And the writes are really there: every acknowledged lead is stored once.
    expect((await pool.query("SELECT 1 FROM leads")).rowCount).toBe(WRITES);
  }, 120_000);
});
