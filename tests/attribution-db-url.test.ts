import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// This file needs NO database. Constructing a pool at all would mean a test
// reached for a connection, so make that a hard failure.
const poolConstructed = vi.fn();
vi.mock("pg", () => ({
  Pool: class {
    constructor() {
      poolConstructed();
      throw new Error("attribution-db-url.test must never open a database connection");
    }
  },
}));

import {
  TEST_DATABASE_URL_ENV,
  requireTestDatabaseUrl,
  testDatabaseUrl,
} from "./helpers/attribution-db";

const TESTS_DIR = import.meta.dirname;

describe("test database URL fails closed", () => {
  it("throws, naming the variable and what to do, when it is unset", () => {
    expect(() => requireTestDatabaseUrl({})).toThrowError(TEST_DATABASE_URL_ENV);
    expect(() => requireTestDatabaseUrl({})).toThrowError(/no default connection/);
    expect(() => requireTestDatabaseUrl({})).toThrowError(/CI/);
    expect(() => requireTestDatabaseUrl({})).toThrowError(/throwaway database/);
  });

  it("treats an empty or blank value as unset", () => {
    expect(() => requireTestDatabaseUrl({ [TEST_DATABASE_URL_ENV]: "" })).toThrowError(TEST_DATABASE_URL_ENV);
    expect(() => requireTestDatabaseUrl({ [TEST_DATABASE_URL_ENV]: "   " })).toThrowError(TEST_DATABASE_URL_ENV);
  });

  it("never falls back to a local or shared server", () => {
    // The error must be thrown at all (a silent fallback would never reach the message checks below).
    expect(() => requireTestDatabaseUrl({})).toThrow();
    let message = "";
    try {
      requireTestDatabaseUrl({});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toMatch(/postgres:\/\/localhost/);
    expect(message).not.toMatch(/:5432/);
  });

  it("uses the given URL exactly when it is set", () => {
    const url = "postgres://ci:secret@db.example.test:6543/disposable_test";
    expect(requireTestDatabaseUrl({ [TEST_DATABASE_URL_ENV]: url })).toBe(url);
    expect(requireTestDatabaseUrl({ [TEST_DATABASE_URL_ENV]: `  ${url}\n` })).toBe(url);
  });

  it("keeps the per-suite schema option on top of the given URL", () => {
    const url = "postgres://ci:secret@db.example.test:6543/disposable_test";
    const expectedOptions = `options=${encodeURIComponent("-c search_path=t_suite")}`;
    expect(testDatabaseUrl("t_suite", { [TEST_DATABASE_URL_ENV]: url })).toBe(`${url}?${expectedOptions}`);
    expect(testDatabaseUrl("t_suite", { [TEST_DATABASE_URL_ENV]: `${url}?sslmode=disable` })).toBe(
      `${url}?sslmode=disable&${expectedOptions}`,
    );
    expect(() => testDatabaseUrl("t_suite", {})).toThrowError(TEST_DATABASE_URL_ENV);
  });

  describe("without an explicit environment argument (the real process.env)", () => {
    let saved: string | undefined;
    beforeEach(() => {
      saved = process.env[TEST_DATABASE_URL_ENV];
      delete process.env[TEST_DATABASE_URL_ENV];
    });
    afterEach(() => {
      if (saved === undefined) delete process.env[TEST_DATABASE_URL_ENV];
      else process.env[TEST_DATABASE_URL_ENV] = saved;
    });

    it("throws when the process has no value", () => {
      expect(() => requireTestDatabaseUrl()).toThrowError(TEST_DATABASE_URL_ENV);
      expect(() => testDatabaseUrl("t_suite")).toThrowError(TEST_DATABASE_URL_ENV);
    });

    it("returns the process value when present", () => {
      process.env[TEST_DATABASE_URL_ENV] = "postgres://ci@db.example.test/x";
      expect(requireTestDatabaseUrl()).toBe("postgres://ci@db.example.test/x");
    });
  });

  it("opened no database connection", () => {
    expect(poolConstructed).not.toHaveBeenCalled();
  });
});

describe("no test file carries its own default connection", () => {
  const files = readdirSync(TESTS_DIR, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.test\.tsx?$|helpers[\\/][^\\/]+\.ts$/.test(name))
    .filter((name) => path.basename(name) !== "attribution-db-url.test.ts");

  it("scans the test sources", () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files).toContain(path.join("helpers", "attribution-db.ts"));
  });

  it("reads the variable only inside the helper and never with a fallback", () => {
    const offenders: string[] = [];
    // The variable by name, or through the helper's exported constant.
    const envName = /ATTRIBUTION_TEST_DATABASE_URL|TEST_DATABASE_URL_ENV/;
    for (const name of files) {
      const source = readFileSync(path.join(TESTS_DIR, name), "utf8");
      const isHelper = name === path.join("helpers", "attribution-db.ts");
      if (/postgres(?:ql)?:\/\/localhost:5432\/yula_attribution_test/.test(source)) offenders.push(`${name}: default URL`);
      // Any connection-string literal used as a fallback, whatever its host or database.
      if (/(?:\?\?|\|\|)\s*(?:"|'|`)postgres(?:ql)?:\/\//.test(source)) offenders.push(`${name}: fallback connection literal`);
      for (const line of source.split("\n")) {
        // `x ?? y` and `x || y` on a line that reads the variable (bracket or dot form, or the exported constant).
        if (envName.test(line) && /(?:\?\?|\|\|)/.test(line)) offenders.push(`${name}: env fallback (${line.trim()})`);
      }
      if (!isHelper) {
        // Direct reads: dot form, bracket form, destructuring, or reaching in with the helper's constant.
        if (/process\.env\s*\.\s*ATTRIBUTION_TEST_DATABASE_URL/.test(source)) offenders.push(`${name}: reads env directly (dot)`);
        if (/process\.env\s*\[/.test(source) && envName.test(source)) offenders.push(`${name}: reads env directly (bracket)`);
        if (/\{[^}]*ATTRIBUTION_TEST_DATABASE_URL[^}]*\}\s*=\s*process\.env/.test(source)) offenders.push(`${name}: reads env directly (destructuring)`);
        if (/\bTEST_DATABASE_URL_ENV\b/.test(source)) offenders.push(`${name}: reaches for the env constant`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // The RLS suites create their own database (CREATE DATABASE t_rls_db / the purge gate's DB) and the t_* roles on
  // a "root" pool. Every such pool, role and database is created in a file that gets its URL from the helper, so
  // with the variable unset the helper throws before any connection is attempted.
  it("every file that opens a pool or creates a database or role takes its URL from the helper", () => {
    const touchesDatabase = /new\s+(?:Pool|Client|hostilePool)\s*\(|CREATE\s+(?:DATABASE|ROLE)\b|DROP\s+DATABASE\b/;
    const viaHelper = /from\s+["']\.\/helpers\/attribution-db["']/;
    const offenders: string[] = [];
    let checked = 0;
    for (const name of files) {
      if (name === path.join("helpers", "attribution-db.ts")) continue;
      // Points at port 1 and is never used to connect (it tests the pool wrapper itself).
      if (name === "pool-termination.test.ts") continue;
      // Wraps a pool its caller made; the only match is a comment naming DROP DATABASE.
      if (name === path.join("helpers", "pool-termination.ts")) continue;
      const source = readFileSync(path.join(TESTS_DIR, name), "utf8");
      if (!touchesDatabase.test(source)) continue;
      checked += 1;
      if (!viaHelper.test(source)) offenders.push(name);
    }
    expect(checked).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });

  it("the RLS suites' database and role creation sits behind the helper's URL", () => {
    for (const name of ["read-live-state.test.ts", "purge-request-gate.test.ts"]) {
      const source = readFileSync(path.join(TESTS_DIR, name), "utf8");
      expect(source, name).toMatch(/new Pool\(\{ connectionString: testDatabaseUrl\("public"\)/);
      expect(source, name).toMatch(/CREATE DATABASE|DROP DATABASE IF EXISTS/);
    }
  });
});
