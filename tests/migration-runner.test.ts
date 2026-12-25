import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { requireTestDatabaseUrl, testDatabaseUrl } from "./helpers/attribution-db";
import { tolerateServerTermination } from "./helpers/pool-termination";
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

// WEB-233: variables the driver or Node would read on its own. The developer's shell must not change what these tests prove.
const AMBIENT_VARS = ["PGUSER", "PGPORT", "PGHOST", "PGPASSWORD", "PGPASSFILE", "PGSSLMODE", "PGDATABASE", "PGOPTIONS", "PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE"];
/** The environment of a spawned runner: the current one without any ambient connection variable, plus `extra`. */
const isolatedEnv = (extra: Record<string, string> = {}) => {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const name of AMBIENT_VARS) delete base[name];
  return { ...base, ...extra } as NodeJS.ProcessEnv;
};

// Exact refusal messages of the address gate (the tests below assert whole messages, never substrings).
const MSG_AMBIGUOUS = "the database address is ambiguous (`?host=` with a URL host, or a non-socket `?host=`): refused";
const MSG_UNSUPPORTED = "unsupported or repeated database URL parameter (only host, sslmode=disable|verify-full, application_name): refused";
const MSG_NO_HOST = "the database URL has no host (it would fall back to PGHOST): refused";
const MSG_INVALID_URL = "the database URL is not a valid URL";
const MSG_NOT_LOCAL =
  "the database address is not local (loopback, unix socket): the runner writes to a local or CI test database only (a loopback address also needs sslmode=verify-full or --throwaway-db: see docs/operations/migration-runner.md)";
const MSG_TARGET = "YULA_MIGRATE_TARGET must be exactly `test`: the runner writes to a test database only";
const MSG_NO_SSLMODE = "a non-local database URL must set sslmode=verify-full (without it the driver follows PGSSLMODE or connects without TLS): refused";
const MSG_NO_CREDENTIALS = "a non-local database URL must carry both a user name and a password (without them the driver falls back to USER, PGPASSWORD or PGPASSFILE): refused";
const MSG_DISABLE_REMOTE = "sslmode=disable is accepted for a loopback or socket target only: refused";

const quiet = () => {
  const lines: string[] = [];
  return { lines, out: (line: string) => void lines.push(line) };
};

describe("migration runner (no database)", () => {
  beforeEach(() => {
    for (const name of [...AMBIENT_VARS, "NODE_EXTRA_CA_CERTS", "NODE_OPTIONS", "NODE_USE_SYSTEM_CA", "SSL_CERT_FILE", "SSL_CERT_DIR"]) vi.stubEnv(name, undefined);
  });
  afterEach(() => vi.unstubAllEnvs());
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
    expect(writeGuard({}, local)).toBe(MSG_TARGET);
    expect(writeGuard({ YULA_MIGRATE_TARGET: "live" }, local)).toBe(MSG_TARGET);
    expect(writeGuard({ YULA_MIGRATE_TARGET: "test" }, local, "db")).toBeNull();
    expect(writeGuard({ YULA_MIGRATE_TARGET: "test" }, "postgres://u@/db?host=/tmp", "db")).toBeNull();
    expect(writeGuard({ YULA_MIGRATE_TARGET: "test" }, "postgres://u:p@db.example.com:5432/db?sslmode=verify-full")).toBe(MSG_NOT_LOCAL);
    const sink = quiet();
    const env = { MIGRATION_DATABASE_URL: local };
    expect(await main(["apply"], env, { out: sink.out, connect: async () => { throw new Error("must not connect"); } })).toBe(EXIT.REFUSED);
    expect(await main(["baseline", "--files", "0001_attribution.sql", "--confirm-applied-by-human"], env, { out: sink.out })).toBe(EXIT.REFUSED);
    // Credentials and sslmode are present, so this reaches the address gate itself (and nothing is connected).
    const live = { ...env, YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: "postgres://u:p@db.example.com/db?sslmode=verify-full" };
    sink.lines.length = 0;
    expect(await main(["apply"], live, { out: sink.out, connect: async () => { throw new Error("must not connect"); } })).toBe(EXIT.REFUSED);
    expect(sink.lines).toEqual([`REFUSED: ${MSG_NOT_LOCAL}`]);
  });

  it("refuses the ?host= bypass and an empty host that falls back to PGHOST (fail closed)", async () => {
    const t = { YULA_MIGRATE_TARGET: "test" };
    expect(writeGuard(t, "postgres://u:p@127.0.0.1/db?host=db.example.com")).toBe(MSG_AMBIGUOUS);
    expect(writeGuard(t, "postgres://u:p@localhost/db?host=db.example.com")).toBe(MSG_AMBIGUOUS);
    expect(writeGuard(t, "postgres://u@/db?host=db.example.com")).toBe(MSG_AMBIGUOUS);
    expect(writeGuard(t, "postgres://u@/db?host=/tmp&host=db.example.com")).toBe(MSG_UNSUPPORTED);
    expect(writeGuard(t, "postgres://u@/db?hostaddr=10.0.0.5")).toBe(MSG_UNSUPPORTED);
    expect(writeGuard({ ...t, PGHOST: "db.example.com" }, "postgres://u@/db")).toBe(MSG_NO_HOST);
    expect(writeGuard({ ...t, PGHOST: "db.example.com" }, "postgres://u:p@:5432/db")).toBe(MSG_INVALID_URL);
    expect(writeGuard({ ...t, PGHOSTADDR: "10.0.0.5" }, "postgres://u@127.0.0.1/db")).toBe("PGHOSTADDR/PGSERVICE/PGSERVICEFILE must be unset: the real host would not be the one in the URL");
    const sink = quiet();
    const bypass = { ...t, MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db?host=db.example.com" };
    const never = async () => { throw new Error("must not connect"); };
    expect(await main(["apply"], bypass, { out: sink.out, connect: never })).toBe(EXIT.REFUSED);
    expect(sink.lines).toEqual([`REFUSED: ${MSG_AMBIGUOUS}`]);
    sink.lines.length = 0;
    const empty = { ...t, PGHOST: "db.example.com", MIGRATION_DATABASE_URL: "postgres://u@/db" };
    expect(await main(["apply"], empty, { out: sink.out, connect: never })).toBe(EXIT.REFUSED);
    expect(sink.lines).toEqual([`REFUSED: ${MSG_NO_HOST}`]);
  });

  // WEB-196: the gate hardening (negative tests first; each of these was accepted or mis-coded before).
  const T = { YULA_MIGRATE_TARGET: "test" };
  // YL-051: the local targets below are all named `db` and explicitly chosen as throwaway (`--throwaway-db db`; no TLS on a test cluster).
  const guard = (env: Record<string, string | undefined>, url: string) => writeGuard(env, url, "db");
  const never = async () => { throw new Error("must not connect"); };

  it("no longer exports the unused hostOf (the gate is the only host parser)", () => {
    expect("hostOf" in runner).toBe(false);
  });

  it("accepts only real loopback IPv4 (127.999.0.1 and non-canonical numeric forms are refused)", () => {
    for (const ok of ["127.0.0.1", "127.1.2.3", "localhost", "[::1]"]) expect(guard(T, `postgres://u@${ok}/db`)).toBeNull();
    // Each spelling names its own credentials and sslmode, so it reaches the address check itself (the older loose pattern was
    // satisfied by the sslmode refusal and never exercised the loopback test); the exact reason is asserted.
    for (const bad of ["127.999.0.1", "127.1", "2130706433", "0x7f.0.0.1", "017700000001", "0.0.0.0", "localhost.", "localhost.evil.com", "127.0.0.1.nip.io", "[::ffff:7f00:1]"]) {
      expect(guard(T, `postgres://u:p@${bad}/db?sslmode=verify-full`), bad).toBe(MSG_NOT_LOCAL);
      expect(guard(T, `postgres://u@${bad}/db`), bad).toBe(MSG_NO_SSLMODE);
    }
  });

  it("refuses case and percent-encoded spellings of the host parameter, and every unknown query key", () => {
    const ambiguous = MSG_AMBIGUOUS;
    const unsupported = MSG_UNSUPPORTED;
    const expected: [string, string][] = [
      ["?HOST=db.example.com", unsupported],
      ["?%68ost=db.example.com", ambiguous],
      ["?Host=/tmp", unsupported],
      ["?service=prod", unsupported],
      ["?hostaddr=10.0.0.5", unsupported],
      ["?dbname=other", unsupported],
      ["?ssl=true", unsupported],
      ["?options=-c%20x%3Dy", unsupported],
    ];
    for (const [query, reason] of expected) {
      expect(guard(T, `postgres://u@127.0.0.1/db${query}`), query).toBe(reason);
      expect(guard(T, `postgres://u@/db${query}`), query).toBe(reason);
    }
    expect(guard(T, "postgres://u@127.0.0.1/db?sslmode=disable&application_name=ci")).toBeNull();
    expect(guard(T, "postgres://u@127.0.0.1/db?sslmode=prefer")).toMatch(/sslmode must be/);
  });

  it("refuses PGSERVICE, PGSERVICEFILE and PGHOSTADDR even next to a loopback URL", () => {
    for (const name of ["PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR"]) {
      expect(writeGuard({ ...T, [name]: "x" }, "postgres://u@127.0.0.1/db"), name).toMatch(new RegExp(name));
    }
  });

  it("refuses a non-postgres scheme such as socket: (the driver would read the path as a socket)", () => {
    for (const url of ["socket://localhost/tmp/.s.PGSQL.5432", "http://localhost/db", "mysql://u@127.0.0.1/db"]) {
      expect(guard(T, url), url).toMatch(/scheme must be postgres/);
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
    await main(["plan", "--throwaway-db", "my db"], { MIGRATION_DATABASE_URL: "postgres://us%40er:p%3Aw@127.0.0.1:6543/my%20db?sslmode=disable" }, { out: sink.out, connect });
    await main(["plan", "--throwaway-db", "db"], { MIGRATION_DATABASE_URL: "postgres://u@/db?host=/tmp/sock" }, { out: sink.out, connect });
    expect(seen[0]).toMatchObject({ host: "127.0.0.1", port: 6543, user: "us@er", password: "p:w", database: "my db", ssl: false });
    expect(seen[1]).toMatchObject({ host: "/tmp/sock", user: "u", database: "db" });
    for (const config of seen) expect(config).not.toHaveProperty("connectionString");
  });

  it("sslmode verify-full verifies the certificate; disable is loopback only (exit 2 otherwise)", async () => {
    const ssl = (url: string) => (runner.parseTarget(url).config as { ssl?: unknown } | undefined)?.ssl;
    expect(ssl("postgres://u@127.0.0.1/db?sslmode=verify-full")).toEqual({ rejectUnauthorized: true });
    expect(ssl("postgres://u:p@db.example.com/db?sslmode=verify-full")).toEqual({ rejectUnauthorized: true });
    expect(ssl("postgres://u@127.0.0.1/db?sslmode=disable")).toBe(false);
    expect(ssl("postgres://u@127.0.0.1/db")).toBeUndefined();
    const sink = quiet();
    for (const mode of ["plan", "apply"]) {
      const env = { ...(mode === "apply" ? T : {}), MIGRATION_DATABASE_URL: "postgres://u@db.example.com/db?sslmode=disable" };
      sink.lines.length = 0;
      expect(await main([mode], env, { out: sink.out, connect: never }), mode).toBe(EXIT.REFUSED);
      expect(sink.lines, mode).toEqual([`REFUSED: ${MSG_DISABLE_REMOTE}`]);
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
    for (const line of out) expect(line).toBe(`REFUSED: ${MSG_NO_SSLMODE}`);
    expect(runner.parseTarget("postgres://u:p@db.example.com/db?sslmode=verify-full").error).toBeUndefined();
    expect(runner.parseTarget("postgres://u@127.0.0.1/db").error).toBeUndefined();
    expect(runner.parseTarget("postgres://u@/db?host=/tmp/sock").error).toBeUndefined();
  });

  it("an inherited PGSSLMODE cannot weaken the target: pg resolves the explicit ssl, not the environment", () => {
    const saved = process.env.PGSSLMODE;
    try {
      for (const weak of ["disable", "no-verify", "prefer", "allow"]) {
        process.env.PGSSLMODE = weak;
        const { config } = runner.parseTarget("postgres://u:p@db.example.com/db?sslmode=verify-full");
        expect(new ConnectionParameters(config).ssl, weak).toEqual({ rejectUnauthorized: true });
        const local = runner.parseTarget("postgres://u@127.0.0.1/db?sslmode=verify-full").config;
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
    const code = await main(["plan"], { MIGRATION_DATABASE_URL: "postgres://u:p@db.example.com/db?sslmode=verify-full" }, { out: sink.out, connect: async () => client });
    expect(code).toBe(EXIT.OK);
  });

  // WEB-233 (a): a remote target names its own user and password.
  it("refuses a non-local URL without a user name or without a password (plan and apply), local targets keep working", async () => {
    const remote = ["postgres://db.example.com/db", "postgres://u@db.example.com/db", "postgres://u:@db.example.com/db", "postgres://:p@db.example.com/db", "postgres://@db.example.com/db"];
    for (const base of remote) {
      const url = `${base}?sslmode=verify-full`;
      expect(runner.parseTarget(url).error, url).toBe(MSG_NO_CREDENTIALS);
      for (const mode of ["plan", "apply"]) {
        const out: string[] = [];
        const env = { ...(mode === "apply" ? T : {}), MIGRATION_DATABASE_URL: url };
        expect(await main([mode], env, { out: (l: string) => out.push(l), connect: never }), `${mode} ${url}`).toBe(EXIT.REFUSED);
        expect(out, `${mode} ${url}`).toHaveLength(1);
        expect(out[0]).toBe(`REFUSED: ${MSG_NO_CREDENTIALS}`);
      }
    }
    const full = runner.parseTarget("postgres://us%40er:p%3Aw@db.example.com:6432/db?sslmode=verify-full");
    expect(full.error).toBeUndefined();
    expect(full.config).toMatchObject({ host: "db.example.com", port: 6432, user: "us@er", password: "p:w", database: "db" });
    for (const local of ["postgres://127.0.0.1/db", "postgres://u@127.0.0.1/db", "postgres://localhost/db", "postgres://u@/db?host=/tmp/sock", "postgres://:p@[::1]/db"]) {
      expect(runner.parseTarget(local).error, local).toBeUndefined();
    }
    expect(guard(T, "postgres://127.0.0.1/db")).toBeNull();
  });

  // WEB-233 (b): hostile ambient variables never change the target.
  it("a hostile environment holding PGUSER and PGPORT (next to PGHOST, PGPASSWORD, PGPASSFILE) is refused with that reason, in apply and plan, and never reaches the driver", async () => {
    const hostile = { PGUSER: "evil", PGPORT: "5999", PGHOST: "evil.example.com", PGPASSWORD: "evil", PGPASSFILE: "/tmp/evil" };
    for (const mode of ["plan", "apply"]) {
      const out: string[] = [];
      const env = { ...(mode === "apply" ? T : {}), ...hostile, MIGRATION_DATABASE_URL: "postgres://u:p@127.0.0.1:6543/db" };
      expect(await main([mode], env, { out: (l: string) => out.push(l), connect: never }), mode).toBe(EXIT.REFUSED);
      expect(out, mode).toEqual(["REFUSED: PGPORT/PGUSER must be unset: a remote target must come from the database URL alone (the driver would fill gaps from the environment; a local target may still take its user and password from the driver defaults)"]);
    }
  });

  it("the spawned runner (isolated environment) connects to the URL's port even when the developer's shell is hostile", async () => {
    vi.stubEnv("PGUSER", "evil");
    vi.stubEnv("PGPORT", "5999");
    vi.stubEnv("PGHOST", "evil.example.com");
    vi.stubEnv("PGPASSWORD", "evil");
    vi.stubEnv("PGSSLMODE", "disable");
    // WEB-256: a port the test itself proved closed (bound, then released), not an assumed one.
    const closedPort = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const clean = isolatedEnv({ MIGRATION_DATABASE_URL: `postgres://u:p@127.0.0.1:${closedPort}/db` });
    for (const name of AMBIENT_VARS) expect(clean, name).not.toHaveProperty(name);
    const settle = (run: Promise<{ stdout: string }>) =>
      run.then(
        (ok) => ({ code: 0, stdout: ok.stdout }),
        (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
      );
    const result = await settle(exec(process.execPath, [SCRIPT, "plan", "--throwaway-db", "db"], { env: clean }));
    // Nothing listens on the closed port: the driver is refused at the URL's own address, not at PGPORT/PGHOST.
    expect(result.code).toBe(EXIT.STOP);
    expect(result.stdout).toMatch(new RegExp(`^ERROR: connect ECONNREFUSED 127\\.0\\.0\\.1:${closedPort}$`, "m"));
    expect(result.stdout).not.toMatch(/5999|evil/);
    // The same hostile shell handed to the runner unfiltered is refused outright (nothing is connected).
    const raw = await settle(exec(process.execPath, [SCRIPT, "plan"], { env: { ...process.env, MIGRATION_DATABASE_URL: `postgres://u:p@127.0.0.1:${closedPort}/db` } }));
    expect(raw.code).toBe(EXIT.REFUSED);
    expect(raw.stdout).toMatch(/^REFUSED: PGPORT\/PGUSER must be unset/m);
  });

  // WEB-256: the flag path end to end. `main` reads the real `process.execArgv` of the spawned runner; the refusal comes before
  // any connection, so no database is needed.
  it("the spawned runner refuses a CA-widening node flag for a non-local target before connecting", async () => {
    const env = isolatedEnv({ MIGRATION_DATABASE_URL: "postgres://u:p@db.example.com/db?sslmode=verify-full" });
    const run = (args: string[]) =>
      exec(process.execPath, args, { env }).then(
        (ok) => ({ code: 0, stdout: ok.stdout }),
        (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
      );
    const flagged = await run(["--use-system-ca", SCRIPT, "plan"]);
    expect(flagged.code).toBe(EXIT.REFUSED);
    expect(flagged.stdout.trim()).toBe("REFUSED: --use-system-ca must be unset for a TLS-verified target (anything but a named throwaway test database): they can widen the trusted certificate authorities");
  });

  // WEB-233 (e): variables that widen the trusted CAs.
  it("refuses every CA-widening variable and flag for a non-local target (plan and apply), not for a local one", async () => {
    const remote = "postgres://u:p@db.example.com/db?sslmode=verify-full";
    const client = { query: async (sql: string) => ({ rows: /to_regclass/.test(sql) ? [{ oid: null }] : [] }), end: async () => undefined };
    const tgt = (url: string) => {
      const target = runner.parseTarget(url);
      if (target.error !== undefined) throw new Error(target.error);
      return target;
    };
    const remoteT = tgt(remote);
    const localT = tgt("postgres://u@127.0.0.1/db");
    const sockT = tgt("postgres://u@/db?host=/tmp/sock");
    for (const flag of ["--use-openssl-ca", "--use-system-ca"]) {
      expect(runner.trustRefusal({}, remoteT, [flag]), flag).toBe(`${flag} must be unset for a TLS-verified target (anything but a named throwaway test database): they can widen the trusted certificate authorities`);
      expect(runner.trustRefusal({}, localT, [flag], "db"), flag).toBeNull();
    }
    expect(runner.trustRefusal({}, remoteT, ["--use-bundled-ca", "--max-old-space-size=64"])).toBeNull();
    for (const name of ["NODE_EXTRA_CA_CERTS", "NODE_OPTIONS", "NODE_USE_SYSTEM_CA", "SSL_CERT_FILE", "SSL_CERT_DIR"]) {
      expect(runner.trustRefusal({ [name]: "x" }, remoteT), name).toBe(`${name} must be unset for a TLS-verified target (anything but a named throwaway test database): they can widen the trusted certificate authorities`);
      expect(runner.trustRefusal({ [name]: "x" }, localT, [], "db"), name).toBeNull();
      expect(runner.trustRefusal({ [name]: "x" }, sockT, [], "db"), name).toBeNull();
      const out: string[] = [];
      expect(await main(["plan"], { [name]: "x", MIGRATION_DATABASE_URL: remote }, { out: (l: string) => out.push(l), connect: never }), name).toBe(EXIT.REFUSED);
      expect(out, name).toEqual([`REFUSED: ${name} must be unset for a TLS-verified target (anything but a named throwaway test database): they can widen the trusted certificate authorities`]);
      const local = await main(["plan", "--throwaway-db", "db"], { [name]: "x", MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db" }, { out: () => undefined, connect: async () => client });
      expect(local, name).toBe(EXIT.OK);
    }
    // The process environment counts too, and both together are named.
    vi.stubEnv("NODE_OPTIONS", "--use-openssl-ca");
    const out: string[] = [];
    expect(await main(["plan"], { NODE_EXTRA_CA_CERTS: "/tmp/ca.pem", MIGRATION_DATABASE_URL: remote }, { out: (l: string) => out.push(l), connect: never })).toBe(EXIT.REFUSED);
    expect(out).toEqual(["REFUSED: NODE_EXTRA_CA_CERTS/NODE_OPTIONS must be unset for a TLS-verified target (anything but a named throwaway test database): they can widen the trusted certificate authorities"]);
    vi.stubEnv("NODE_OPTIONS", undefined);
    expect(await main(["plan"], { MIGRATION_DATABASE_URL: remote }, { out: () => undefined, connect: async () => client })).toBe(EXIT.OK);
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
    const code = await main(["plan", "--throwaway-db", "db"], { MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db" }, { out: sink.out, connect: async () => client });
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
const TALLY = "t_mig_tally";
const ROLES = [OWNER, VIEW_OWNER, INTAKE, MAIL, PURGE, COUNT, TALLY];

describe("migration runner (test database; verified in CI)", () => {
  let root: Pool;
  let admin: Pool;
  let closing = false;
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
    ...isolatedEnv(),
    MIGRATION_DATABASE_URL: dbUrl(OWNER),
    YULA_MIGRATE_SCHEMA: SCHEMA,
    YULA_MIGRATE_INTAKE_ROLE: INTAKE,
    YULA_MIGRATE_MAIL_ROLE: MAIL,
    YULA_MIGRATE_PURGE_ROLE: PURGE,
    YULA_MIGRATE_COUNT_ROLE: COUNT,
    YULA_MIGRATE_TALLY_ROLE: TALLY,
    YULA_MIGRATE_VIEW_OWNER_ROLE: VIEW_OWNER,
    ...extra,
  });
  const run = async (mode: string, extra: Record<string, string> = {}) => {
    try {
      // YL-051: the CI cluster has no TLS; this database is created and dropped by this suite, so it is named as the throwaway one.
      const { stdout } = await exec(process.execPath, [SCRIPT, mode, "--throwaway-db", DB], { env: env(extra) });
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
    for (const role of [INTAKE, MAIL, PURGE, COUNT, TALLY]) {
      await root.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    }
    await root.query(`ALTER ROLE ${COUNT} CONNECTION LIMIT 2`);
    await root.query(`ALTER ROLE ${TALLY} CONNECTION LIMIT 8`);
    await root.query(`ALTER ROLE ${COUNT} SET statement_timeout = '10s'`);
    const url = new URL(testDatabaseUrl("public"));
    url.pathname = `/${DB}`;
    url.searchParams.delete("options");
    admin = tolerateServerTermination(new Pool({ connectionString: url.toString(), max: 2 }), () => closing);
    await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${OWNER}`);
    // The founder's one-time set-up for 0008/0010: ADMIN on the view owner, no SET and no INHERIT.
    await admin.query(`GRANT ${VIEW_OWNER} TO ${OWNER} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  }, 60_000);

  afterAll(async () => {
    closing = true;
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
