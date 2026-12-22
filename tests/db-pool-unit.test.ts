import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const created: Array<{ opts: Record<string, unknown>; end: ReturnType<typeof vi.fn> }> = [];
vi.mock("pg", () => ({
  Pool: class {
    end = vi.fn(async () => undefined);
    on = vi.fn();
    constructor(public opts: Record<string, unknown>) {
      created.push(this as never);
    }
  },
}));

import {
  databaseUrl,
  getPool,
  isDatabaseConfigured,
  isLocalHostForTest,
  resetPool,
  validateDatabaseRoleConfiguration,
} from "@/server/db";

// Not secrets: throwaway local-looking URLs that exist only in this file.
const INTAKE = "postgres://intake_user:x@db.example.test:5432/app";
const MAIL = "postgres://mail_user:x@db.example.test:5432/app";
const PURGE = "postgres://purge_user:x@db.example.test:5432/app";

function configure(over: Record<string, string> = {}) {
  const env: Record<string, string> = {
    YULA_DATABASE_SCHEMA: "yula_test",
    YULA_INTAKE_DATABASE_URL: INTAKE,
    YULA_MAIL_DATABASE_URL: MAIL,
    YULA_PURGE_DATABASE_URL: PURGE,
    ...over,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

describe("database role configuration (WEB-075)", () => {
  beforeEach(() => {
    created.length = 0;
    vi.unstubAllEnvs();
    for (const k of ["YULA_DATABASE_SCHEMA", "YULA_INTAKE_DATABASE_URL", "YULA_MAIL_DATABASE_URL", "YULA_PURGE_DATABASE_URL"]) {
      vi.stubEnv(k, "");
    }
  });
  afterEach(() => vi.unstubAllEnvs());

  it("treats an empty variable as undefined", () => {
    expect(databaseUrl("intake")).toBeUndefined();
    configure();
    expect(databaseUrl("intake")).toBe(INTAKE);
  });

  it("is ready with a schema and three distinct logins", () => {
    configure();
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: true });
    expect(isDatabaseConfigured("mail")).toBe(true);
  });

  it("names each refusal reason", () => {
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "missing_database_schema" });
    for (const schema of ["public", "pg_catalog", "information_schema", "Bad-Name", "1abc", "a".repeat(64)]) {
      configure({ YULA_DATABASE_SCHEMA: schema });
      expect(validateDatabaseRoleConfiguration(), schema).toEqual({ ready: false, reason: "unsafe_database_schema" });
    }
    configure({ YULA_PURGE_DATABASE_URL: "" });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "missing_role_database_url" });
    configure({ YULA_PURGE_DATABASE_URL: "not a url" });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "invalid_role_database_url" });
    configure({ YULA_PURGE_DATABASE_URL: "mysql://purge_user:x@h/app" });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "invalid_role_database_url" });
    configure({ YULA_PURGE_DATABASE_URL: "postgres://MAIL_USER:x@h/app" });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "shared_role_database_identity" });
  });

  it("refuses search_path overrides in the URL, but accepts the matching options", () => {
    configure({ YULA_PURGE_DATABASE_URL: `${PURGE}?search_path=public` });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "connection_schema_override" });
    configure({ YULA_PURGE_DATABASE_URL: `${PURGE}?options=-c%20search_path%3Dother` });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "connection_schema_override" });
    configure({ YULA_PURGE_DATABASE_URL: `${PURGE}?options=-c%20search_path%3Dyula_test` });
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: true });
  });

  it("with a role, requires only that role's URL (a Worker without purge works)", () => {
    configure({ YULA_PURGE_DATABASE_URL: "" });
    expect(validateDatabaseRoleConfiguration("intake")).toEqual({ ready: true });
    expect(isDatabaseConfigured("intake")).toBe(true);
    expect(isDatabaseConfigured("purge")).toBe(false);
    expect(validateDatabaseRoleConfiguration()).toMatchObject({ ready: false });
  });

  it("still refuses a shared login between two defined roles", () => {
    configure({ YULA_PURGE_DATABASE_URL: "", YULA_MAIL_DATABASE_URL: INTAKE });
    expect(validateDatabaseRoleConfiguration("intake")).toEqual({
      ready: false,
      reason: "shared_role_database_identity",
    });
  });
});

describe("getPool / resetPool (WEB-075)", () => {
  beforeEach(() => {
    created.length = 0;
    vi.unstubAllEnvs();
    configure();
  });
  afterEach(async () => {
    await resetPool("intake");
    await resetPool("mail");
    vi.unstubAllEnvs();
  });

  it("throws without leaking the URL when the configuration is unusable", () => {
    vi.stubEnv("YULA_DATABASE_SCHEMA", "");
    expect(() => getPool("intake")).toThrow("database role configuration is unavailable");
  });

  it("builds a one-connection pool pinned to the schema, with TLS for a remote host", () => {
    getPool("intake");
    expect(created).toHaveLength(1);
    expect(created[0].opts).toMatchObject({
      connectionString: INTAKE,
      max: 1,
      options: "-c search_path=yula_test",
      ssl: { rejectUnauthorized: true },
    });
  });

  it("caches per role, schema and URL", async () => {
    const a = getPool("intake");
    expect(getPool("intake")).toBe(a);
    expect(getPool("mail")).not.toBe(a);
    vi.stubEnv("YULA_DATABASE_SCHEMA", "other_schema");
    expect(getPool("intake")).not.toBe(a);
    expect(created).toHaveLength(3);
    // Back to the original schema so afterEach cleans every pool it made.
    await resetPool("intake");
    vi.stubEnv("YULA_DATABASE_SCHEMA", "yula_test");
  });

  // Wiring check: the pool options carry the decision. The decision itself is
  // unit-tested in tests/db-tls.test.ts.
  it("turns TLS off only for a local hostname", () => {
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", "postgres://intake_user:x@localhost:5432/app");
    getPool("intake");
    expect(created[0].opts.ssl).toBeUndefined();
  });

  it("resetPool ends and forgets the pool for the current URL only", async () => {
    const pool = getPool("intake");
    getPool("mail");
    await resetPool("intake");
    expect(created[0].end).toHaveBeenCalledTimes(1);
    expect(created[1].end).not.toHaveBeenCalled();
    expect(getPool("intake")).not.toBe(pool);
  });

  it("resetPool is a no-op without a URL, a schema or a cached pool", async () => {
    await resetPool("purge");
    vi.stubEnv("YULA_DATABASE_SCHEMA", "");
    await resetPool("intake");
    vi.stubEnv("YULA_DATABASE_SCHEMA", "yula_test");
    await resetPool("intake");
    expect(created).toHaveLength(0);
  });
});

// The plain hostname / "password contains localhost" / unparseable cases are
// already pinned in tests/db-tls.test.ts; only what that file does not cover
// stays here: the bracketed IPv6 loopback (the once-dead "[::1]" branch) and a
// non-loopback IPv6 literal.
describe("isLocalHost (cases not in db-tls.test.ts)", () => {
  it("accepts the bracketed IPv6 loopback", () => {
    expect(isLocalHostForTest("postgres://u:p@[::1]:5432/db")).toBe(true);
  });

  it("rejects a non-loopback IPv6 literal", () => {
    expect(isLocalHostForTest("postgres://u:p@[2001:db8::1]:5432/db")).toBe(false);
  });
});
