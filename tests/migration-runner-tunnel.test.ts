import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { EXIT, THROWAWAY_FLAG, main, parseArgs, parseTarget, tlsRefusal, trustRefusal, writeGuard } from "../scripts/db/migrate.mjs";

// YL-051 (WEB-255/204): an address that looks local (an ssh tunnel or port-forward on 127.0.0.1, a proxy socket) may lead to a remote
// database. Unencrypted local is accepted only for an explicitly chosen throwaway test database (`--throwaway-db <name>` on this very
// command), never by host name alone. No database is needed: every refusal comes before the driver is called.
const SCRIPT = path.resolve(import.meta.dirname, "../scripts/db/migrate.mjs");
const exec = promisify(execFile);
const AMBIENT = ["PGUSER", "PGPORT", "PGHOST", "PGPASSWORD", "PGPASSFILE", "PGSSLMODE", "PGDATABASE", "PGOPTIONS", "PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE"];
const TRUST = ["NODE_EXTRA_CA_CERTS", "NODE_OPTIONS", "NODE_USE_SYSTEM_CA", "SSL_CERT_FILE", "SSL_CERT_DIR"];

const MSG_TUNNEL =
  "a loopback or socket address may be an ssh tunnel, port-forward or proxy to a remote database: without sslmode=verify-full it is accepted only for an explicitly chosen throwaway test database (pass --throwaway-db <the database name in the URL>): refused";
const MSG_FLAG_REMOTE = "--throwaway-db is only for a loopback or socket test database: it is refused next to a non-local target";
const MSG_MISMATCH = "--throwaway-db must equal the database name in the URL exactly (it names a different database): refused";
const MSG_NO_DB = "--throwaway-db must equal the database name in the URL exactly (the URL names no database): refused";
const MSG_RESERVED = (name: string) => `--throwaway-db cannot name ${name} (a managed live database often has that name): use a dedicated test database`;
const MSG_NOT_LOCAL =
  "the database address is not local (loopback, unix socket): the runner writes to a local or CI test database only (a loopback address also needs sslmode=verify-full or --throwaway-db: see docs/operations/migration-runner.md)";
const MSG_NO_SSLMODE = "a non-local database URL must set sslmode=verify-full (without it the driver follows PGSSLMODE or connects without TLS): refused";
const MSG_DISABLE_REMOTE = "sslmode=disable is accepted for a loopback or socket target only: refused";
const MSG_REQUIRE = "sslmode must be disable or verify-full (require is not accepted: name verify-full): refused";
const MSG_TRUST = (name: string) => `${name} must be unset for a TLS-verified target (anything but a named throwaway test database): they can widen the trusted certificate authorities`;

const T = { YULA_MIGRATE_TARGET: "test" };
const never = async () => {
  throw new Error("must not connect");
};
const fakeClient = () => ({ query: async (sql: string) => ({ rows: /to_regclass/.test(sql) ? [{ oid: null }] : [] }), end: async () => undefined });
const argvFor = (mode: string, extra: string[] = []) =>
  mode === "baseline" ? [mode, "--files", "0001_attribution.sql", "--confirm-applied-by-human", ...extra] : [mode, ...extra];
/** Runs `main` and returns the exit code, the printed lines and the configs handed to the driver. */
const runMain = async (mode: string, env: Record<string, string>, extra: string[] = []) => {
  const lines: string[] = [];
  const seen: Record<string, unknown>[] = [];
  const code = await main(argvFor(mode, extra), env, {
    out: (line) => void lines.push(line),
    connect: async (_url, config) => {
      seen.push(config);
      return fakeClient();
    },
  });
  return { code, lines, seen };
};
const target = (url: string) => {
  const parsed = parseTarget(url);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return parsed;
};
const localTargets = (db: string) => [`postgres://u@127.0.0.1:6543/${db}`, `postgres://u@localhost/${db}`, `postgres://u@[::1]:5432/${db}`, `postgres://u@127.4.5.6/${db}`, `postgres://u@/${db}?host=/tmp/sock`];

describe("YL-051 loopback tunnel boundary", () => {
  beforeEach(() => {
    for (const name of [...AMBIENT, ...TRUST, "NODE_PG_FORCE_NATIVE"]) vi.stubEnv(name, undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("positive: --throwaway-db naming the URL's database works on a loopback or socket address without TLS (plan, apply, baseline)", async () => {
    const urls = [...localTargets("scratch"), ...localTargets("scratch").filter((u) => !u.includes("?")).map((u) => `${u}?sslmode=disable`)];
    for (const url of urls) {
      expect(writeGuard(T, url, "scratch"), url).toBeNull();
      for (const mode of ["plan", "apply", "baseline"]) {
        const { code, lines, seen } = await runMain(mode, { ...(mode === "plan" ? {} : T), MIGRATION_DATABASE_URL: url }, [THROWAWAY_FLAG, "scratch"]);
        expect(lines.filter((l) => /^(REFUSED|ERROR|STOP)/.test(l)), `${mode} ${url}`).toEqual([]);
        expect(code, `${mode} ${url}`).toBe(EXIT.OK);
        expect(seen, `${mode} ${url}`).toHaveLength(1);
        expect(seen[0].database).toBe("scratch");
        expect(seen[0].ssl === undefined || seen[0].ssl === false, url).toBe(true);
      }
    }
    // A named throwaway target is also exempt from the CA-variable refusal (it does not rely on TLS).
    expect((await runMain("plan", { NODE_EXTRA_CA_CERTS: "/tmp/ca.pem", MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/scratch" }, [THROWAWAY_FLAG, "scratch"])).code).toBe(EXIT.OK);
  });

  it("negative: localhost, 127.0.0.1, ::1 and a socket without --throwaway-db and without verify-full fail closed before connecting", async () => {
    for (const url of [...localTargets("db"), "postgres://u@127.0.0.1/db?sslmode=disable", "postgres://u@localhost/db?sslmode=disable", "postgres://u@[::1]/db?sslmode=disable"]) {
      expect(writeGuard(T, url), url).toBe(MSG_TUNNEL);
      for (const mode of ["plan", "apply", "baseline"]) {
        const lines: string[] = [];
        const env = { ...(mode === "plan" ? {} : T), MIGRATION_DATABASE_URL: url };
        expect(await main(argvFor(mode), env, { out: (l) => void lines.push(l), connect: never }), `${mode} ${url}`).toBe(EXIT.REFUSED);
        expect(lines, `${mode} ${url}`).toEqual([`REFUSED: ${MSG_TUNNEL}`]);
      }
    }
  });

  it("the opt-in is a command-line flag only: an environment variable of that name (a stale shell export) changes nothing", async () => {
    vi.stubEnv("YULA_MIGRATE_THROWAWAY_DB", "db");
    const env = { YULA_MIGRATE_THROWAWAY_DB: "db", MIGRATION_DATABASE_URL: "postgres://u@127.0.0.1/db" };
    const { code, lines, seen } = await runMain("plan", env);
    expect([code, lines, seen.length]).toEqual([EXIT.REFUSED, [`REFUSED: ${MSG_TUNNEL}`], 0]);
  });

  it("negative: --throwaway-db must name the URL's database exactly, must not be a reserved name, and takes exactly one value", async () => {
    const url = "postgres://u@127.0.0.1/db";
    for (const [name, message] of [
      ["live", MSG_MISMATCH],
      ["DB", MSG_MISMATCH],
      ["db ", MSG_MISMATCH],
      ["", MSG_MISMATCH],
    ] as const) {
      expect(writeGuard(T, url, name), JSON.stringify(name)).toBe(message);
      const { code, lines, seen } = await runMain("plan", { MIGRATION_DATABASE_URL: url }, [THROWAWAY_FLAG, name]);
      expect([code, lines, seen.length], JSON.stringify(name)).toEqual([EXIT.REFUSED, [`REFUSED: ${message}`], 0]);
    }
    expect(writeGuard(T, "postgres://u@127.0.0.1", "scratch")).toBe(MSG_NO_DB);
    expect(writeGuard(T, "postgres://u@127.0.0.1/", "scratch")).toBe(MSG_NO_DB);
    for (const reserved of ["postgres", "template0", "template1"]) {
      const { code, lines, seen } = await runMain("apply", { ...T, MIGRATION_DATABASE_URL: `postgres://u@127.0.0.1/${reserved}` }, [THROWAWAY_FLAG, reserved]);
      expect([code, lines, seen.length], reserved).toEqual([EXIT.REFUSED, [`REFUSED: ${MSG_RESERVED(reserved)}`], 0]);
      expect(trustRefusal({ NODE_OPTIONS: "x" }, target(`postgres://u@127.0.0.1/${reserved}`), [], reserved), reserved).toBe(MSG_TRUST("NODE_OPTIONS"));
    }
    for (const argv of [["plan", THROWAWAY_FLAG], ["plan", THROWAWAY_FLAG, "--files"], ["plan", THROWAWAY_FLAG, "a", THROWAWAY_FLAG, "a"]]) {
      expect(() => parseArgs(argv), argv.join(" ")).toThrow(/--throwaway-db takes exactly one database name, once/);
      expect(await main(argv, { MIGRATION_DATABASE_URL: url }, { out: () => undefined, connect: never }), argv.join(" ")).toBe(EXIT.USAGE);
    }
  });

  it("a loopback target with sslmode=verify-full and no opt-in is accepted (the certificate must match the loopback name)", async () => {
    const url = "postgres://u@127.0.0.1:6543/db?sslmode=verify-full";
    expect(writeGuard(T, url)).toBeNull();
    const { code, seen } = await runMain("apply", { ...T, MIGRATION_DATABASE_URL: url });
    expect(code).toBe(EXIT.OK);
    expect(seen[0]).toMatchObject({ host: "127.0.0.1", port: 6543, database: "db", ssl: { rejectUnauthorized: true } });
  });

  it("a loopback verify-full target refuses every CA-widening variable and flag; only a named throwaway database is exempt", async () => {
    const url = "postgres://u@localhost/db?sslmode=verify-full";
    for (const name of TRUST) {
      expect(trustRefusal({ [name]: "x" }, target(url), [], undefined), name).toBe(MSG_TRUST(name));
      expect(trustRefusal({ [name]: "x" }, target("postgres://u@/db?host=/tmp/sock"), [], undefined), name).toBe(MSG_TRUST(name));
      expect(trustRefusal({ [name]: "x" }, target(url), [], "db"), name).toBeNull();
      expect(trustRefusal({ [name]: "x" }, target(url), [], "other"), name).toBe(MSG_TRUST(name));
      const { code, lines, seen } = await runMain("apply", { ...T, [name]: "x", MIGRATION_DATABASE_URL: url });
      expect([code, lines, seen.length], name).toEqual([EXIT.REFUSED, [`REFUSED: ${MSG_TRUST(name)}`], 0]);
    }
    expect(trustRefusal({}, target("postgres://u@127.0.0.1/db"), ["--use-system-ca"])).toBe(MSG_TRUST("--use-system-ca"));
  });

  it("negative: a remote target without verify-full fails (no sslmode, disable, require), in plan and apply", async () => {
    for (const [query, message] of [
      ["", MSG_NO_SSLMODE],
      ["?sslmode=disable", MSG_DISABLE_REMOTE],
      ["?sslmode=require", MSG_REQUIRE],
    ] as const) {
      const url = `postgres://u:p@db.example.com:5432/db${query}`;
      expect(parseTarget(url).error, url).toBe(message);
      for (const mode of ["plan", "apply"]) {
        const lines: string[] = [];
        const env = { ...(mode === "apply" ? T : {}), MIGRATION_DATABASE_URL: url };
        expect(await main([mode], env, { out: (l) => void lines.push(l), connect: never }), `${mode} ${url}`).toBe(EXIT.REFUSED);
        expect(lines, `${mode} ${url}`).toEqual([`REFUSED: ${message}`]);
      }
    }
    // `require` is refused for a loopback target too: only the name that means the check is accepted.
    expect(parseTarget("postgres://u@127.0.0.1/db?sslmode=require").error).toBe(MSG_REQUIRE);
  });

  it("negative: --throwaway-db next to a non-local host fails (plan: its own reason; apply/baseline: the address gate)", async () => {
    for (const host of ["db.example.com", "10.0.0.5", "[2001:db8::1]", "127.0.0.1.nip.io"]) {
      const url = `postgres://u:p@${host}/scratch?sslmode=verify-full`;
      expect(tlsRefusal("scratch", target(url)), host).toBe(MSG_FLAG_REMOTE);
      const plan = await runMain("plan", { MIGRATION_DATABASE_URL: url }, [THROWAWAY_FLAG, "scratch"]);
      expect([plan.code, plan.lines, plan.seen.length], host).toEqual([EXIT.REFUSED, [`REFUSED: ${MSG_FLAG_REMOTE}`], 0]);
      for (const mode of ["apply", "baseline"]) {
        const write = await runMain(mode, { ...T, MIGRATION_DATABASE_URL: url }, [THROWAWAY_FLAG, "scratch"]);
        expect([write.code, write.lines, write.seen.length], `${mode} ${host}`).toEqual([EXIT.REFUSED, [`REFUSED: ${MSG_NOT_LOCAL}`], 0]);
      }
    }
    // Without the flag the same remote verify-full plan still runs (the live read-only plan path is unchanged).
    expect((await runMain("plan", { MIGRATION_DATABASE_URL: "postgres://u:p@db.example.com/scratch?sslmode=verify-full" })).code).toBe(EXIT.OK);
  });

  it("the spawned runner refuses a plain loopback URL (no flag, no TLS) with exit 2 even with the variable exported, and never dials it", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of [...AMBIENT, ...TRUST]) delete env[name];
    env.YULA_MIGRATE_THROWAWAY_DB = "db";
    // Port 9 (discard) on loopback: if the runner dialled it the result would be a connection error (exit 1), not exit 2.
    env.MIGRATION_DATABASE_URL = "postgres://u:p@127.0.0.1:9/db";
    const result = await exec(process.execPath, [SCRIPT, "plan"], { env }).then(
      (ok) => ({ code: 0, stdout: ok.stdout }),
      (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
    );
    expect(result.code).toBe(EXIT.REFUSED);
    expect(result.stdout.trim()).toBe(`REFUSED: ${MSG_TUNNEL}`);
  });
});
