import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { requireTestDatabaseUrl, testDatabaseUrl } from "./helpers/attribution-db";
import {
  EXIT,
  PLAN_BEGIN,
  PLAN_END,
  classify,
  loadOrder,
  main,
  parseArgs,
  sha256,
  stripOwnTransaction,
  writeGuard,
} from "../scripts/db/migrate.mjs";
import * as runner from "../scripts/db/migrate.mjs";

const ConnectionParameters = createRequire(import.meta.url)("pg/lib/connection-parameters") as new (config: unknown) => { ssl: unknown };

// WEB-183: scripts/db/migrate.mjs. Part 1 needs no database (digest, order, mode guards, read-only plan SQL).
// Part 2 runs the real runner against a disposable test PostgreSQL (CI provides it; it is red locally without one).
const ROOT = path.resolve(import.meta.dirname, "..");
const ORDER = path.join(ROOT, "db/operations/migration-order.json");
const MIGRATIONS = path.join(ROOT, "db/migrations");
const SCRIPT = path.join(ROOT, "scripts/db/migrate.mjs");
const exec = promisify(execFile);

const quiet = () => {
  const lines: string[] = [];
  return { lines, out: (line: string) => void lines.push(line) };
};

describe("migration runner (no database)", () => {
  const order = loadOrder(ORDER, MIGRATIONS);
  const row = (file: string, mode: "applied" | "baseline" = "applied", digest?: string) => ({
    name: file,
    sha256: digest ?? order.find((e) => e.file === file)!.sha256,
    mode,
  });

  it("takes its order from migration-order.json and a sha256 per file", () => {
    expect(order.map((e) => e.file)).toEqual([...order.map((e) => e.file)].sort());
    expect(order[0].file).toBe("0001_attribution.sql");
    expect(order.every((e) => /^[0-9a-f]{64}$/.test(e.sha256))).toBe(true);
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("marks only the 0004_studio_qualified_event row with the skip field", () => {
    expect(order.filter((e) => e.runner).map((e) => e.file)).toEqual(["0004_studio_qualified_event.sql"]);
  });

  it("classifies a fresh ledger as all pending and a full ledger as all applied", () => {
    expect(classify(order, []).entries.every((e) => e.status === "pending")).toBe(true);
    const full = classify(order, order.map((e) => row(e.file)));
    expect(full.problems).toEqual([]);
    expect(full.entries.every((e) => e.status === "applied")).toBe(true);
  });

  it("stops on a digest mismatch, a gap in the order and an unknown ledger row", () => {
    const mismatch = classify(order, [row("0001_attribution.sql", "applied", "0".repeat(64))]);
    expect(mismatch.problems.map((p) => p.kind)).toEqual(["ozet-uyusmazligi"]);
    const gap = classify(order, [row("0002_leads_consents_outbox.sql")]);
    expect(gap.problems.map((p) => [p.kind, p.file])).toEqual([["bosluk", "0001_attribution.sql"]]);
    const unknown = classify(order, [row("0001_attribution.sql"), { name: "9999_x.sql", sha256: "a".repeat(64), mode: "applied" }]);
    expect(unknown.problems.map((p) => p.kind)).toEqual(["belirsiz"]);
  });

  it("skips 0004_studio_qualified_event once 0005 or 0006 is recorded, and never reports it as a gap", () => {
    const names = order.map((e) => e.file);
    const upTo6 = names.slice(0, names.indexOf("0006_funnel_events_locales.sql") + 1).filter((n) => n !== "0004_studio_qualified_event.sql");
    const result = classify(order, upTo6.map((n) => row(n)));
    expect(result.problems).toEqual([]);
    expect(result.entries.find((e) => e.file === "0004_studio_qualified_event.sql")?.status).toBe("skipped");
    const baseline = classify(order, [row("0005_studio_acceptance_metric.sql", "baseline")]);
    expect(baseline.entries.find((e) => e.file === "0004_studio_qualified_event.sql")?.status).toBe("skipped");
  });

  it("strips exactly one own BEGIN;/COMMIT; pair and refuses anything else", () => {
    expect(stripOwnTransaction("BEGIN;\nSELECT 1;\nCOMMIT;\n", "x")).not.toMatch(/^(BEGIN|COMMIT);/m);
    expect(stripOwnTransaction("SELECT 1;\n", "x")).toBe("SELECT 1;\n");
    expect(() => stripOwnTransaction("BEGIN;\nBEGIN;\nCOMMIT;\n", "x")).toThrow();
    for (const entry of order) expect(() => stripOwnTransaction(entry.sql, entry.file)).not.toThrow();
  });

  it("refuses apply and baseline without YULA_MIGRATE_TARGET=test or with a non-local address (exit 2)", async () => {
    const local = "postgres://u:p@127.0.0.1:5432/db";
    expect(writeGuard({}, local)).toMatch(/YULA_MIGRATE_TARGET/);
    expect(writeGuard({ YULA_MIGRATE_TARGET: "live" }, local)).toMatch(/YULA_MIGRATE_TARGET/);
    expect(writeGuard({ YULA_MIGRATE_TARGET: "test" }, local)).toBeNull();
    expect(writeGuard({ YULA_MIGRATE_TARGET: "test" }, "postgres://u@/db?host=/tmp")).toBeNull();
    expect(writeGuard({ YULA_MIGRATE_TARGET: "test" }, "postgres://u:p@db.example.com:5432/db?sslmode=require")).toMatch(/not local/);
    const sink = quiet();
    const env = { MIGRATION_DATABASE_URL: local };
    expect(await main(["apply"], env, { out: sink.out, connect: async () => { throw new Error("must not connect"); } })).toBe(EXIT.REFUSED);
    expect(await main(["baseline", "--files", "0001_attribution.sql", "--confirm-applied-by-human"], env, { out: sink.out })).toBe(EXIT.REFUSED);
    const live = { ...env, YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: "postgres://u:p@db.example.com/db" };
    expect(await main(["apply"], live, { out: sink.out })).toBe(EXIT.REFUSED);
  });

  it("refuses the ?host= bypass and an empty host that falls back to PGHOST (fail closed)", async () => {
    const t = { YULA_MIGRATE_TARGET: "test" };
    expect(writeGuard(t, "postgres://u:p@127.0.0.1/db?host=db.example.com")).toMatch(/ambiguous/);
    expect(writeGuard(t, "postgres://u:p@localhost/db?host=db.example.com")).toMatch(/ambiguous/);
    expect(writeGuard(t, "postgres://u@/db?host=db.example.com")).toMatch(/ambiguous/);
    expect(writeGuard(t, "postgres://u@/db?host=/tmp&host=db.example.com")).toMatch(/repeated database URL parameter/);
    expect(writeGuard(t, "postgres://u@/db?hostaddr=10.0.0.5")).toMatch(/unsupported or repeated/);
    expect(writeGuard({ ...t, PGHOST: "db.example.com" }, "postgres://u@/db")).toMatch(/no host/);
    expect(writeGuard({ ...t, PGHOST: "db.example.com" }, "postgres://u:p@:5432/db")).toMatch(/not a valid URL/);
    expect(writeGuard({ ...t, PGHOSTADDR: "10.0.0.5" }, "postgres://u@127.0.0.1/db")).toMatch(/PGHOSTADDR/);
    const sink = quiet();
    const bypass = { ...t, MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db?host=db.example.com" };
    const never = async () => { throw new Error("must not connect"); };
    expect(await main(["apply"], bypass, { out: sink.out, connect: never })).toBe(EXIT.REFUSED);
    expect(sink.lines.join("\n")).toMatch(/ambiguous/);
    const empty = { ...t, PGHOST: "db.example.com", MIGRATION_DATABASE_URL: "postgres://u@/db" };
    expect(await main(["apply"], empty, { out: sink.out, connect: never })).toBe(EXIT.REFUSED);
  });

  // WEB-196: the gate hardening (negative tests first; each of these was accepted or mis-coded before).
  const T = { YULA_MIGRATE_TARGET: "test" };
  const never = async () => { throw new Error("must not connect"); };

  it("no longer exports the unused hostOf (the gate is the only host parser)", () => {
    expect("hostOf" in runner).toBe(false);
  });

  it("accepts only real loopback IPv4 (127.999.0.1 and non-canonical numeric forms are refused)", () => {
    for (const ok of ["127.0.0.1", "127.1.2.3", "localhost", "[::1]"]) expect(writeGuard(T, `postgres://u@${ok}/db`)).toBeNull();
    for (const bad of ["127.999.0.1", "127.1", "2130706433", "0x7f.0.0.1", "017700000001", "0.0.0.0", "localhost.", "localhost.evil.com", "127.0.0.1.nip.io", "[::ffff:7f00:1]"]) {
      expect(writeGuard(T, `postgres://u@${bad}/db`), bad).toMatch(/not local|no host|valid URL|sslmode/);
    }
  });

  it("refuses case and percent-encoded spellings of the host parameter, and every unknown query key", () => {
    for (const query of ["?HOST=db.example.com", "?%68ost=db.example.com", "?Host=/tmp", "?service=prod", "?hostaddr=10.0.0.5", "?dbname=other", "?ssl=true", "?options=-c%20x%3Dy"]) {
      expect(writeGuard(T, `postgres://u@127.0.0.1/db${query}`), query).not.toBeNull();
      expect(writeGuard(T, `postgres://u@/db${query}`), query).not.toBeNull();
    }
    expect(writeGuard(T, "postgres://u@127.0.0.1/db?sslmode=disable&application_name=ci")).toBeNull();
    expect(writeGuard(T, "postgres://u@127.0.0.1/db?sslmode=prefer")).toMatch(/sslmode must be/);
  });

  it("refuses PGSERVICE, PGSERVICEFILE and PGHOSTADDR even next to a loopback URL", () => {
    for (const name of ["PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR"]) {
      expect(writeGuard({ ...T, [name]: "x" }, "postgres://u@127.0.0.1/db"), name).toMatch(new RegExp(name));
    }
  });

  it("refuses a non-postgres scheme such as socket: (the driver would read the path as a socket)", () => {
    for (const url of ["socket://localhost/tmp/.s.PGSQL.5432", "http://localhost/db", "mysql://u@127.0.0.1/db"]) {
      expect(writeGuard(T, url), url).toMatch(/scheme must be postgres/);
    }
  });

  it("refuses NODE_PG_FORCE_NATIVE in every mode (libpq would read ?service= and multi-host)", async () => {
    expect(writeGuard({ ...T, NODE_PG_FORCE_NATIVE: "1" }, "postgres://u@127.0.0.1/db")).toMatch(/NODE_PG_FORCE_NATIVE/);
    const sink = quiet();
    for (const mode of ["plan", "apply"]) {
      const env = { ...T, NODE_PG_FORCE_NATIVE: "1", MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db" };
      expect(await main([mode], env, { out: sink.out, connect: never }), mode).toBe(EXIT.REFUSED);
    }
  });

  it("a malformed percent-escape is a refusal (exit 2), not a crash (exit 1)", async () => {
    const sink = quiet();
    for (const url of ["postgres://u@%zz/db", "postgres://u:%zz@127.0.0.1/db", "postgres://u@127.0.0.1/%zz"]) {
      expect(await main(["apply"], { ...T, MIGRATION_DATABASE_URL: url }, { out: sink.out, connect: never }), url).toBe(EXIT.REFUSED);
      expect(await main(["plan"], { MIGRATION_DATABASE_URL: url }, { out: sink.out, connect: never }), url).toBe(EXIT.REFUSED);
    }
  });

  it("connects with the explicit fields the gate checked, never with the raw connection string", async () => {
    const seen: unknown[] = [];
    const client = { query: async (sql: string) => ({ rows: /to_regclass/.test(sql) ? [{ oid: null }] : [] }), end: async () => undefined };
    const sink = quiet();
    const connect = async (_url: string, config: unknown) => { seen.push(config); return client; };
    await main(["plan"], { MIGRATION_DATABASE_URL: "postgres://us%40er:p%3Aw@127.0.0.1:6543/my%20db?sslmode=disable" }, { out: sink.out, connect });
    await main(["plan"], { MIGRATION_DATABASE_URL: "postgres://u@/db?host=/tmp/sock" }, { out: sink.out, connect });
    expect(seen[0]).toMatchObject({ host: "127.0.0.1", port: 6543, user: "us@er", password: "p:w", database: "my db", ssl: false });
    expect(seen[1]).toMatchObject({ host: "/tmp/sock", user: "u", database: "db" });
    for (const config of seen) expect(config).not.toHaveProperty("connectionString");
  });

  it("sslmode require and verify-full verify the certificate; disable is loopback only (exit 2 otherwise)", async () => {
    const ssl = (url: string) => (runner.parseTarget(url).config as { ssl?: unknown } | undefined)?.ssl;
    for (const mode of ["require", "verify-full"]) {
      expect(ssl(`postgres://u@127.0.0.1/db?sslmode=${mode}`), mode).toEqual({ rejectUnauthorized: true });
      expect(ssl(`postgres://u@db.example.com/db?sslmode=${mode}`), mode).toEqual({ rejectUnauthorized: true });
    }
    expect(ssl("postgres://u@127.0.0.1/db?sslmode=disable")).toBe(false);
    expect(ssl("postgres://u@127.0.0.1/db")).toBeUndefined();
    const sink = quiet();
    for (const mode of ["plan", "apply"]) {
      const env = { ...(mode === "apply" ? T : {}), MIGRATION_DATABASE_URL: "postgres://u@db.example.com/db?sslmode=disable" };
      expect(await main([mode], env, { out: sink.out, connect: never }), mode).toBe(EXIT.REFUSED);
    }
  });


  // WEB-204: remote TLS floor and ambient PG* variables.
  it("refuses a non-local URL without sslmode (plan and apply) before connecting, with the sslmode reason", async () => {
    const out: string[] = [];
    for (const mode of ["plan", "apply"]) {
      for (const url of ["postgres://u@db.example.com/db", "postgres://u@10.0.0.5:5432/db", "postgres://u@[2001:db8::1]/db"]) {
        const env = { ...(mode === "apply" ? T : {}), MIGRATION_DATABASE_URL: url };
        expect(await main([mode], env, { out: (l: string) => out.push(l), connect: never }), `${mode} ${url}`).toBe(EXIT.REFUSED);
      }
    }
    expect(out.length).toBe(6);
    for (const line of out) expect(line).toMatch(/non-local database URL must set sslmode=require or sslmode=verify-full/);
    expect(runner.parseTarget("postgres://u@db.example.com/db?sslmode=require").error).toBeUndefined();
    expect(runner.parseTarget("postgres://u@127.0.0.1/db").error).toBeUndefined();
    expect(runner.parseTarget("postgres://u@/db?host=/tmp/sock").error).toBeUndefined();
  });

  it("an inherited PGSSLMODE cannot weaken the target: pg resolves the explicit ssl, not the environment", () => {
    const saved = process.env.PGSSLMODE;
    try {
      for (const weak of ["disable", "no-verify", "prefer", "allow"]) {
        process.env.PGSSLMODE = weak;
        for (const mode of ["require", "verify-full"]) {
          const { config } = runner.parseTarget(`postgres://u@db.example.com/db?sslmode=${mode}`);
          expect(new ConnectionParameters(config).ssl, `${weak}/${mode}`).toEqual({ rejectUnauthorized: true });
        }
        const local = runner.parseTarget("postgres://u@127.0.0.1/db?sslmode=require").config;
        expect(new ConnectionParameters(local).ssl, weak).toEqual({ rejectUnauthorized: true });
      }
    } finally {
      if (saved === undefined) delete process.env.PGSSLMODE;
      else process.env.PGSSLMODE = saved;
    }
  });

  it("refuses PGPORT, PGUSER, PGDATABASE and PGOPTIONS in every mode, naming the variable", async () => {
    for (const name of ["PGPORT", "PGUSER", "PGDATABASE", "PGOPTIONS"]) {
      expect(writeGuard({ ...T, [name]: "x" }, "postgres://u@127.0.0.1/db"), name).toMatch(new RegExp(`${name}.*must be unset`));
      for (const mode of ["plan", "apply"]) {
        const out: string[] = [];
        const env = { ...(mode === "apply" ? T : {}), [name]: "x", MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db" };
        expect(await main([mode], env, { out: (l: string) => out.push(l), connect: never }), `${mode} ${name}`).toBe(EXIT.REFUSED);
        expect(out.join("\n")).toMatch(new RegExp(`${name}.*must be unset`));
      }
    }
    expect(runner.ambientRefusal({})).toBeNull();
  });

  it("plan keeps accepting a non-local address (the live read-only plan is YENI-24, not decided here)", async () => {
    const queries: string[] = [];
    const client = { query: async (sql: string) => { queries.push(sql); return { rows: /to_regclass/.test(sql) ? [{ oid: null }] : [] }; }, end: async () => undefined };
    const sink = quiet();
    const code = await main(["plan"], { MIGRATION_DATABASE_URL: "postgres://u@db.example.com/db?sslmode=verify-full" }, { out: sink.out, connect: async () => client });
    expect(code).toBe(EXIT.OK);
  });

  it("requires the explicit flag and file list for baseline", () => {
    expect(() => parseArgs(["baseline"])).toThrow();
    expect(() => parseArgs(["baseline", "--files", "a.sql"])).toThrow();
    expect(parseArgs(["baseline", "--files", "a.sql,b.sql", "--confirm-applied-by-human"]).files).toEqual(["a.sql", "b.sql"]);
    expect(() => parseArgs(["plan", "--files", "a.sql"])).toThrow();
  });

  it("plan runs only inside BEGIN READ ONLY ... ROLLBACK and issues no write", async () => {
    const queries: string[] = [];
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: /to_regclass/.test(sql) ? [{ oid: null }] : [] };
      },
      end: async () => undefined,
    };
    const sink = quiet();
    const code = await main(["plan"], { MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db" }, { out: sink.out, connect: async () => client });
    expect(code).toBe(EXIT.OK);
    expect(queries[0]).toBe(PLAN_BEGIN);
    expect(queries[queries.length - 1]).toBe(PLAN_END);
    expect(PLAN_BEGIN).toBe("BEGIN READ ONLY");
    expect(queries.filter((q) => /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|COMMIT)\b/i.test(q))).toEqual([]);
  });
});

// ---- Part 2: real PostgreSQL (CI) ----
const DB = "t_mig_db";
const SCHEMA = "t_mig";
const OWNER = "t_mig_owner";
const VIEW_OWNER = "t_mig_viewowner";
const INTAKE = "t_mig_intake";
const MAIL = "t_mig_mail";
const PURGE = "t_mig_purge";
const COUNT = "t_mig_count";
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT];

describe("migration runner (test database; verified in CI)", () => {
  let root: Pool;
  let admin: Pool;
  const tmp = mkdtempSync(path.join(tmpdir(), "yula-mig-"));
  const dbUrl = (user?: string) => {
    const url = new URL(testDatabaseUrl("public"));
    url.pathname = `/${DB}`;
    url.searchParams.delete("options");
    if (user) {
      url.username = user;
      url.password = "";
    }
    return url.toString();
  };
  const env = (extra: Record<string, string> = {}) => ({
    ...process.env,
    MIGRATION_DATABASE_URL: dbUrl(OWNER),
    YULA_MIGRATE_SCHEMA: SCHEMA,
    YULA_MIGRATE_INTAKE_ROLE: INTAKE,
    YULA_MIGRATE_MAIL_ROLE: MAIL,
    YULA_MIGRATE_PURGE_ROLE: PURGE,
    YULA_MIGRATE_COUNT_ROLE: COUNT,
    YULA_MIGRATE_VIEW_OWNER_ROLE: VIEW_OWNER,
    ...extra,
  });
  const run = async (mode: string, extra: Record<string, string> = {}) => {
    try {
      const { stdout } = await exec(process.execPath, [SCRIPT, mode], { env: env(extra) });
      return { code: 0, stdout };
    } catch (error) {
      const e = error as { code: number; stdout: string };
      return { code: e.code, stdout: e.stdout };
    }
  };
  const ledgerRows = async () =>
    (await admin.query(`SELECT name, sha256, mode FROM ${SCHEMA}.yulalab_migration_runner_ledger ORDER BY name`)).rows;
  const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);

  beforeAll(async () => {
    requireTestDatabaseUrl();
    root = new Pool({ connectionString: testDatabaseUrl("public"), max: 1 });
    await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await dropRoles().catch(() => undefined);
    await dropRoles();
    await root.query(`CREATE DATABASE ${DB}`);
    await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
    await root.query(`CREATE ROLE ${OWNER} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    await root.query(`CREATE ROLE ${VIEW_OWNER} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    for (const role of [INTAKE, MAIL, PURGE, COUNT]) {
      await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    }
    await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
    await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);
    const url = new URL(testDatabaseUrl("public"));
    url.pathname = `/${DB}`;
    url.searchParams.delete("options");
    admin = new Pool({ connectionString: url.toString(), max: 2 });
    await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
    // The founder's one-time set-up for 0008/0010: ADMIN on the view owner, no SET and no INHERIT.
    await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  }, 60_000);

  afterAll(async () => {
    await admin?.end();
    await root?.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await dropRoles();
    await root?.end();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("refuses apply without YULA_MIGRATE_TARGET and writes nothing", async () => {
    const result = await run("apply");
    expect(result.code).toBe(2);
    const exists = await admin.query(`SELECT to_regclass('${SCHEMA}.yulalab_migration_runner_ledger') AS oid`);
    expect(exists.rows[0].oid).toBeNull();
  });

  it("plan on an empty schema lists everything as pending and creates no table", async () => {
    const result = await run("plan");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/pending\s+0001_attribution\.sql/);
    const tables = await admin.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = '${SCHEMA}'::regnamespace`);
    expect(tables.rows[0].n).toBe(0);
  });

  it("applies 0001-0010 in order on an empty schema, cleanly", async () => {
    const result = await run("apply", { YULA_MIGRATE_TARGET: "test" });
    expect(result.stdout).toMatch(/applied\s+0010_purge_request_gate\.sql/);
    expect(result.code).toBe(0);
    const rows = await ledgerRows();
    expect(rows.map((r) => r.name)).toEqual(loadOrder(ORDER, MIGRATIONS).map((e) => e.file).sort());
    expect(rows.every((r) => r.mode === "applied")).toBe(true);
  }, 120_000);

  it("a second run applies nothing", async () => {
    const before = await ledgerRows();
    const result = await run("apply", { YULA_MIGRATE_TARGET: "test" });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/nothing to apply/);
    expect(await ledgerRows()).toEqual(before);
  }, 60_000);

  it("plan writes nothing: the ledger and its row count are unchanged", async () => {
    const before = await admin.query(`SELECT name, sha256, mode, applied_at FROM ${SCHEMA}.yulalab_migration_runner_ledger ORDER BY name`);
    const result = await run("plan");
    expect(result.code).toBe(0);
    expect(result.stdout).not.toMatch(/pending/);
    const after = await admin.query(`SELECT name, sha256, mode, applied_at FROM ${SCHEMA}.yulalab_migration_runner_ledger ORDER BY name`);
    expect(after.rows).toEqual(before.rows);
  });

  it("stops when the bytes of an applied file change", async () => {
    const copy = path.join(tmp, "migrations");
    cpSync(MIGRATIONS, copy, { recursive: true });
    appendFileSync(path.join(copy, "0002_leads_consents_outbox.sql"), "\n-- changed\n");
    for (const mode of ["plan", "apply"]) {
      const result = await run(mode, { YULA_MIGRATE_TARGET: "test", YULA_MIGRATE_MIGRATIONS_DIR: copy });
      expect(result.code, mode).toBe(1);
      expect(result.stdout).toMatch(/ozet-uyusmazligi: 0002_leads_consents_outbox\.sql/);
    }
  }, 60_000);

  it("skips 0004_studio_qualified_event after 0006 and leaves the allowlist alone", async () => {
    const definition = () =>
      admin.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'attributions_event_name_check' AND conrelid = '${SCHEMA}.attributions'::regclass`);
    const before = (await definition()).rows[0].def;
    await admin.query(`DELETE FROM ${SCHEMA}.yulalab_migration_runner_ledger WHERE name = '0004_studio_qualified_event.sql'`);
    const result = await run("apply", { YULA_MIGRATE_TARGET: "test" });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/skipped\s+0004_studio_qualified_event\.sql/);
    expect((await definition()).rows[0].def).toBe(before);
    expect((await ledgerRows()).some((r) => r.name === "0004_studio_qualified_event.sql")).toBe(false);
  }, 60_000);
});
