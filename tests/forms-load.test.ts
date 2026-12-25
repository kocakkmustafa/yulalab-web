import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { percentile } from "./helpers/forms-db";
import { ORIGIN, leadBody, send } from "./helpers/forms-requests";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  deriveDataRequestToken,
} from "@/server/data-request-token";
import { linkOf } from "./helpers/request-link";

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
 * The code is read before the clock starts. The first ten requests used to carry the translation of the route files by the
 * test tool (0.5 to 1.5 s on a busy Mac). Ten of 200 is exactly the 5 % that p95 leaves out, so one more slow request made
 * p95 the time of the translation; ten of 100 writes is more than 5 %. The site is translated when it is built. What a route
 * file does while it loads is therefore not timed here either. The first requests still open the database connection, and all
 * 300 count.
 *
 * `bareQuestion` is what the emptiest question ("SELECT 1", a connection of its own) took meanwhile. It decides nothing: a
 * limit that is missed stays red. A form asks several questions and waits behind nine others for the one connection, so when
 * the empty question is slow as well, the computer was busy: repeat the file when it is calm. On GitHub red is a finding.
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

const INTAKE_ROLE = "t_forms_load_intake";
const MAIL_ROLE = "t_forms_load_mail";
const PURGE_ROLE = "t_forms_load_purge";

const roleLoginUrl = (schema: string, username: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.username = username;
  return url.toString();
};

// The verification lookup reads columns that only the later migrations add
// (verification_sent_at is 0004), so the schema mirrors the shipped role split,
// exactly as data-request-route.test.ts and forms-negative-dsr-db.test.ts do.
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
  await pool.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
  await pool.query("TRUNCATE request_gate_buckets, request_gate_salts");
  process.env.YULA_DATABASE_SCHEMA = SCHEMA;
  process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl(SCHEMA, INTAKE_ROLE);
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

/** The emptiest question to the same database, again and again beside the measurement. It is only reported: one that fails is counted, never thrown. */
function askBeside(): () => Promise<{ n: number; failed: number; p50Ms: number; p95Ms: number }> {
  let on = true;
  let failed = 0;
  const took: number[] = [];
  let late: ReturnType<typeof setTimeout> | undefined;
  const asking = (async () => {
    while (on) {
      const at = performance.now();
      try {
        await Promise.race([pool.query("SELECT 1"), new Promise((_, reject) => { late = setTimeout(() => reject(new Error("no answer")), 5_000); })]);
        took.push(performance.now() - at);
      } catch {
        failed += 1;
      } finally {
        clearTimeout(late);
      }
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  })();
  return async () => {
    on = false;
    await asking;
    const tenth = (p: number) => Math.round(percentile(took, p) * 10) / 10;
    return { n: took.length, failed, p50Ms: tenth(50), p95Ms: tenth(95) };
  };
}

const ipFor = (i: number, block: number) => `10.${block}.${Math.floor(i / 250)}.${(i % 250) + 1}`;

describe("form load (test database)", () => {
  it(`serves ${READS} reads and ${WRITES} writes within the error and latency thresholds`, async () => {
    await Promise.all([import("@/app/api/data-request/route"), import("@/app/api/leads/route")]);
    const bareQuestion = askBeside();
    const reads = await drive(READS, CONCURRENCY, async (i) => {
      const token = linkOf(deriveDataRequestToken(randomUUID(), "nobody@example.test", DSR_SECRET), DSR_SECRET);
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
      bareQuestion: await bareQuestion(),
      thresholds: THRESHOLDS,
      mode: REPORT_ONLY ? "report-only (thresholds NOT asserted)" : "asserted",
    };
    // eslint-disable-next-line no-console
    console.info(`FORMS_LOAD_RESULT ${JSON.stringify(result)}`);

    // What was measured really happened, whatever the mode.
    expect(all.length).toBeGreaterThanOrEqual(200);
    if (REPORT_ONLY) return;

    const { n, failed, p50Ms, p95Ms } = result.bareQuestion;
    const beside = `an empty question ${n ? `took ${p50Ms} ms, p95 ${p95Ms} ms` : "got no answer"} (${n} answered, ${failed} failed)`;
    expect(result.errorRate, `error rate; ${beside}`).toBeLessThan(THRESHOLDS.errorRate);
    expect(result.read.p95Ms, `read p95; ${beside}`).toBeLessThanOrEqual(THRESHOLDS.readP95Ms);
    expect(result.write.p95Ms, `write p95; ${beside}`).toBeLessThanOrEqual(THRESHOLDS.writeP95Ms);
    // And the writes are really there: every acknowledged lead is stored once.
    expect((await pool.query("SELECT 1 FROM leads")).rowCount).toBe(WRITES);
  }, 120_000);
});
