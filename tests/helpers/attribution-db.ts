import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";

/**
 * Per-suite database isolation.
 *
 * Both attribution suites talk to the same real PostgreSQL, and vitest runs
 * test FILES in parallel. Sharing one table meant one suite's `TRUNCATE`
 * deleted rows the other had just written — a failure that appeared only in
 * the full run and vanished when either file was run alone.
 *
 * Serialising the files would have hidden the problem rather than removed
 * it. Instead each suite gets its own schema via the connection's
 * `search_path`, so the isolation is a property of the setup rather than of
 * the execution order. Note the manual %20 encoding: URLSearchParams emits
 * `+` for a space, and pg's connection-string parser calls
 * decodeURIComponent, which leaves `+` as a literal plus and produces an
 * unparseable option.
 */
export const TEST_DATABASE_URL_ENV = "ATTRIBUTION_TEST_DATABASE_URL";

/**
 * The database the DB-backed suites run against. There is NO default
 * connection: a missing value used to fall back to postgres://localhost:5432,
 * which on a shared development machine is somebody else's server (these
 * suites DROP and re-create schemas), so a forgotten variable could write to a
 * database nobody chose. Fail closed instead, and say what to do.
 */
type EnvLike = Readonly<Record<string, string | undefined>>;

export function requireTestDatabaseUrl(env: EnvLike = process.env): string {
  const url = env[TEST_DATABASE_URL_ENV]?.trim();
  if (!url) {
    throw new Error(
      `${TEST_DATABASE_URL_ENV} is not set, so no database test will connect (there is no default connection). ` +
        "These suites DROP and re-create schemas: run them in CI, which provides a disposable PostgreSQL, " +
        `or export ${TEST_DATABASE_URL_ENV} for a throwaway database that you own (see .env.example). ` +
        "Do not point it at a shared server. To run only tests that need no database, name those test files.",
    );
  }
  return url;
}

export function testDatabaseUrl(schema: string, env: EnvLike = process.env): string {
  const base = requireTestDatabaseUrl(env);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
}

export function migrationSql(): string {
  return readFileSync(
    path.resolve(import.meta.dirname, "../../db/migrations/0001_attribution.sql"),
    "utf8",
  );
}

export function funnelMigrationSql(): string {
  return readFileSync(
    path.resolve(import.meta.dirname, "../../db/migrations/0006_funnel_events_locales.sql"),
    "utf8",
  );
}

/** Fresh schema + migration. Throws if PostgreSQL is unreachable — never skips. */
export async function createIsolatedSchema(
  schema: string,
  options: { funnel?: boolean } = {},
): Promise<Pool> {
  // max 6 so a test can hold connections busy — proving a transaction is
  // real under concurrency needs spare capacity, and max:2 made those tests
  // measure pool exhaustion instead.
  const pool = new Pool({ connectionString: testDatabaseUrl(schema), max: 6 });
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.query(`CREATE SCHEMA ${schema}`);
  await pool.query(migrationSql());
  // Opt-in: older suites replay 0004/0005 over this schema, which would
  // otherwise overwrite the 0006 CHECKs. 0006 only rewrites attributions' event_name and locale CHECKs, so it
  // applies cleanly directly on 0001 and gives these suites the shipped shape.
  if (options.funnel) await pool.query(funnelMigrationSql());
  return pool;
}

export async function dropSchema(pool: Pool, schema: string): Promise<void> {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
}
