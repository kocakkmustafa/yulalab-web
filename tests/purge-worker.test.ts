import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, type Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker, { runPurge } from "../workers/purge/src/index";
import { purgeAddress, type Said } from "../workers/purge/src/hyperdrive";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";

/*
 * YL-045: the daily deletion timer (workers/purge). Closed without the switch, unreachable from outside, holds the one
 * access that may delete and no other, runs the site's own purge route. The last block runs the bundled Worker in the
 * real runtime against a real PostgreSQL.
 */
const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "workers/purge");
const text = (file: string) => readFileSync(path.join(root, file), "utf8");
const config = JSON.parse(text("workers/purge/wrangler.jsonc").replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;
const NAMES = ["YULA_PURGE_ENABLED", "YULA_PURGE_DATABASE_URL", "YULA_DATABASE_SCHEMA", "CRON_SECRET"];
const ready = { YULA_PURGE_ENABLED: "1", YULA_PURGE_DATABASE_URL: "postgres://purge@invalid.invalid/x", YULA_DATABASE_SCHEMA: "t_none" };

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of NAMES) delete process.env[name];
});

describe("closed until the founder's word", () => {
  it.each([undefined, "", "0", "true", " 1", "on"])("deletes nothing with the switch %j", async (value) => {
    const route = vi.fn();
    expect(await runPurge({ ...ready, YULA_PURGE_ENABLED: value }, route)).toBe("purge_disabled");
    expect(route).not.toHaveBeenCalled();
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(worker.scheduled({}, { ...ready, YULA_PURGE_ENABLED: value })).resolves.toBeUndefined();
  });
});

describe("one run", () => {
  it("opens the route with a new secret each time and leaves none behind", async () => {
    const seen: string[] = [];
    const route = vi.fn(async (request: Request) => {
      expect(request.headers.get("authorization")).toBe(`Bearer ${process.env.CRON_SECRET}`);
      expect(process.env.YULA_PURGE_DATABASE_URL).toBe(ready.YULA_PURGE_DATABASE_URL);
      seen.push(process.env.CRON_SECRET!);
      return Response.json({});
    });
    expect([await runPurge(ready, route), await runPurge(ready, route)]).toEqual([200, 200]);
    expect(new Set(seen).size).toBe(2);
    expect(seen[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(process.env.CRON_SECRET).toBeUndefined();
  });

  it("keeps no value of an earlier run", async () => {
    process.env.YULA_PURGE_DATABASE_URL = "postgres://older@invalid.invalid/x";
    process.env.YULA_DATABASE_SCHEMA = "older";
    const seen: unknown[] = [];
    await runPurge({ YULA_PURGE_ENABLED: "1" }, async () => {
      seen.push(process.env.YULA_PURGE_DATABASE_URL, process.env.YULA_DATABASE_SCHEMA);
      return Response.json({});
    });
    expect(seen).toEqual([undefined, undefined]);
  });

  it("a step without its table is no good run, and is named", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runPurge(ready, async () => Response.json({ purged: 0, mailCounts: null }))).toBe(503);
    expect(error).toHaveBeenCalledWith("purge found no table for:", "mailCounts");
    expect(await runPurge(ready, async () => Response.json({ purged: 0, mailCounts: 0 }))).toBe(200);
  });

  it("with the switch on but no access or schema the invocation fails, so it shows as an error", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(worker.scheduled({}, { YULA_PURGE_ENABLED: "1" })).rejects.toThrow("purge answered 503");
    await expect(worker.scheduled({}, { ...ready, YULA_DATABASE_SCHEMA: undefined })).rejects.toThrow("purge answered 503");
  });
});

describe("through Hyperdrive (off unless the address names it)", () => {
  const named = "postgres://purge@hyperdrive.invalid/site";
  const binding = { connectionString: "postgresql://purge:made-up@abc.hyperdrive.local:5432/site" };
  const right: Said = { login: "purge", database: "site", path: "t_none", encrypted: true };

  it("leaves every ordinary address as it is, and asks nothing", async () => {
    const ask = vi.fn();
    for (const address of [undefined, "", "no address", ready.YULA_PURGE_DATABASE_URL, "postgres://purge@hyperdrive.invalid.example/site"]) {
      expect(await purgeAddress(address, "t_none", binding, ask)).toBe(address);
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it("refuses an ordinary address that turns the check of the server off, without repeating it", async () => {
    for (const end of ["sslmode=no-verify", "sslmode=disable", "sslmode=prefer", "ssl=false", "sslmode=require&uselibpqcompat=true", "sslmode=verify-full&sslmode=disable", "host=elsewhere"]) {
      await expect(purgeAddress(`${ready.YULA_PURGE_DATABASE_URL}?${end}`, "t_none", binding), end).rejects.toThrow(/^purge refused: the address turns the check of the server off$/);
    }
    expect(await purgeAddress(`${ready.YULA_PURGE_DATABASE_URL}?sslmode=verify-full`, "t_none", binding)).toContain("verify-full");
  });

  it("gives the binding's way once the database has proven itself; the driver then speaks no TLS to Hyperdrive", async () => {
    const way = await purgeAddress(named, "t_none", binding, async () => right);
    expect(way).toBe("postgresql://purge:made-up@abc.hyperdrive.local:5432/site?sslmode=disable");
    // The site's pool asks for TLS with every address that is not local (src/server/db.ts); the address has the last word.
    const client = new Client({ connectionString: way, ssl: { rejectUnauthorized: true } }) as unknown as { connectionParameters: { ssl: unknown } };
    expect(client.connectionParameters.ssl).toBe(false);
  });

  it.each<[string, Partial<Said>]>([["login", { login: "mail" }], ["database", { database: "other" }], ["schema", { path: '"$user", public' }], ["encryption", { encrypted: false }], ["encryption", { encrypted: null }], ["login", { login: undefined }]])(
    "refuses a wrong %s (%j)", async (word, wrong) => {
      await expect(purgeAddress(named, "t_none", binding, async () => ({ ...right, ...wrong }))).rejects.toThrow(`purge behind Hyperdrive refused: ${word}`);
    });

  it("refuses an address with a password, a missing binding and a silent database, and never repeats an address", async () => {
    const answers = await Promise.all([
      purgeAddress("postgres://purge:made-up@hyperdrive.invalid/site", "t_none", binding, async () => right),
      purgeAddress("postgres://purge@hyperdrive.invalid/", "t_none", binding, async () => right),
      purgeAddress(`${named}?sslmode=disable`, "t_none", binding, async () => right),
      purgeAddress(named, "t_none", undefined, async () => right),
      purgeAddress(named, "t_none", { connectionString: 5 }, async () => right),
      purgeAddress(named, "t_none", binding, async () => { throw new Error("made-up at abc.hyperdrive.local"); }),
    ].map((one) => one.then(() => "went through", (error: Error) => error.message)));
    expect(answers).toEqual(["address", "address", "address", "binding", "binding", "no answer"].map((why) => `purge behind Hyperdrive refused: ${why}`));
  });

  it("a refusal ends the run before the route is called", async () => {
    const route = vi.fn();
    await expect(runPurge({ ...ready, YULA_PURGE_DATABASE_URL: named }, route)).rejects.toThrow("refused: binding");
    expect(route).not.toHaveBeenCalled();
    expect(await runPurge({ ...ready, YULA_PURGE_ENABLED: "0", YULA_PURGE_DATABASE_URL: named }, route)).toBe("purge_disabled");
  });
});

describe("the files", () => {
  it("is its own Worker, daily, with no address, no binding and no value", () => {
    expect(config).toEqual({
      $schema: "../../node_modules/wrangler/config-schema.json",
      name: "yulalab-purge", main: "src/index.ts", compatibility_date: "2026-12-01", compatibility_flags: ["nodejs_compat"],
      alias: { "next/server": "./src/next-server.ts" }, workers_dev: false, preview_urls: false,
      triggers: { crons: ["0 1 * * *"] }, keep_vars: true, observability: { enabled: true },
    });
    expect(readdirSync(dir).filter((name) => name !== ".wrangler").sort()).toEqual(["src", "wrangler.jsonc"]);
    expect(text("src/server/db.ts")).not.toContain("YULA_PURGE_HYPERDRIVE"); // the site knows no such way
    expect(Object.keys(worker)).toEqual(["scheduled"]); // no fetch handler
  });

  it("runs the site's own route, so a new purge step needs nothing here", () => {
    const code = text("workers/purge/src/index.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).toContain('import { GET } from "../../../src/app/api/purge/route"');
    expect(code).not.toMatch(/\bfetch\b|INTAKE|MAIL/);
    const route = text("src/app/api/purge/route.ts");
    expect(route).toContain('import { NextResponse } from "next/server"');
    expect(new Set(route.match(/NextResponse\.\w+/g))).toEqual(new Set(["NextResponse.json"])); // all that next-server.ts offers
  });

  it("the site Worker gets neither the access nor the switch", () => {
    for (const file of ["wrangler.jsonc", "wrangler.production.jsonc", "workers/mail-trigger/wrangler.jsonc"]) {
      // The closed switch may be written down for the day of the move (scripts/ops/cut-over-list.mjs).
      expect(text(file).replace(/^\s*\/\/.*$/gm, "").replace('"YULA_PURGE_ENABLED": "0"', ""), file).not.toMatch(/PURGE/);
    }
  });
});

describe("in the Workers runtime, against PostgreSQL", () => {
  const SCHEMA = "t_purge_worker";
  let pool: Pool;
  let out: string;
  let server: ChildProcess | undefined;

  beforeAll(async () => {
    out = mkdtempSync(path.join(tmpdir(), "yl045-purge-"));
    pool = await createIsolatedSchema(SCHEMA);
    await pool.query(text("db/migrations/0002_leads_consents_outbox.sql"));
    await pool.query(text("db/migrations/0003_data_request_verification.sql"));
    await pool.query(`ALTER TABLE data_requests ADD COLUMN verification_sent_at timestamptz, ADD COLUMN verification_token_key_id text,
      ADD COLUMN verification_queue_expires_at timestamptz, ADD COLUMN purge_at timestamptz`);
    await applyMailDrainMigrations(pool);
    await pool.query("CREATE TABLE request_gate_buckets (expires_at timestamptz); CREATE TABLE request_gate_salts (day date)");
    // Later migrations, only what the purge reads; without them a run is red and names them (the case above).
    await pool.query("CREATE TABLE mail_quota_hours (hour timestamptz); CREATE TABLE field_speed_counts (week date); CREATE TABLE data_request_proofs (closed_on date)");
  });
  afterAll(async () => {
    for (const folder of [out, path.join(dir, ".wrangler")]) rmSync(folder, { recursive: true, force: true });
    await dropSchema(pool, SCHEMA);
  });
  afterEach(async () => {
    const child = server;
    server = undefined;
    if (!child || child.exitCode !== null) return;
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGINT");
    await ended;
  });

  const freePort = () => new Promise<number>((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

  /** wrangler's local stand-in wants a password in the address; this server asks nobody for one. */
  const withPassword = (address: string) => {
    const url = new URL(address);
    url.password ||= "none";
    url.search = "";
    return url.toString();
  };

  /** Starts the Worker as wrangler bundles it, fires its timer once, returns the status and what it logged. */
  async function fire(enabled: string, behind?: { address: string; schema: string; real?: string }) {
    const port = await freePort();
    let file = path.join(dir, "wrangler.jsonc");
    if (behind) {
      file = path.join(out, "wrangler.json");
      writeFileSync(file, JSON.stringify({ ...config, $schema: undefined, main: path.join(dir, "src/index.ts"), alias: { "next/server": path.join(dir, "src/next-server.ts") },
        hyperdrive: [{ binding: "YULA_PURGE_HYPERDRIVE", id: "0".repeat(32), localConnectionString: behind.real ?? withPassword(testDatabaseUrl(SCHEMA)) }] }));
    }
    const vars = behind ? { YULA_PURGE_ENABLED: enabled, YULA_PURGE_DATABASE_URL: behind.address, YULA_DATABASE_SCHEMA: behind.schema } : { YULA_PURGE_ENABLED: enabled, YULA_PURGE_DATABASE_URL: testDatabaseUrl(SCHEMA), YULA_DATABASE_SCHEMA: SCHEMA };
    const child = spawn(process.execPath, [
      path.join(root, "node_modules/wrangler/bin/wrangler.js"), "dev", "--local", "--test-scheduled", "--ip", "127.0.0.1",
      "--port", String(port), "--inspector-port", "0", "--persist-to", out, "--show-interactive-dev-session=false", "--config", file,
      ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]),
    ], { cwd: out, env: { PATH: process.env.PATH, HOME: out, CI: "1", WRANGLER_SEND_METRICS: "false" } as unknown as NodeJS.ProcessEnv });
    server = child;
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    await vi.waitFor(() => {
      if (child.exitCode !== null) throw new Error(`wrangler ended:\n${log}`);
      expect(log).toContain("Ready on");
    }, { timeout: 60_000, interval: 200 });
    const answer = await fetch(`http://127.0.0.1:${port}/__scheduled?cron=0+1+*+*+*`);
    await answer.text();
    await vi.waitFor(() => expect(log).toMatch(/^purge(:| skipped)|refused: \w+/m), { timeout: 10_000 });
    return { status: answer.status, log };
  }

  it("deletes nothing while closed, and only the expired rows once open", async () => {
    await pool.query("INSERT INTO request_gate_buckets VALUES (now() - interval '3 days'), (now() + interval '1 day')");
    const rows = async () => (await pool.query("SELECT 1 FROM request_gate_buckets")).rowCount;

    const closed = await fire("0");
    expect(closed.log).toContain("purge skipped: purge disabled");
    expect(await rows()).toBe(2);
    server?.kill("SIGINT");

    const open = await fire("1");
    expect(open.log).toContain("purge: 200");
    expect(await rows()).toBe(1);
  }, 180_000);

  // The stand-in passes the connection on without TLS, so the last question has to refuse it: that shows the three before were answered right.
  it("a real binding: asks the database first, and deletes nothing when one answer is wrong", async () => {
    await pool.query("INSERT INTO request_gate_buckets VALUES (now() - interval '3 days')");
    const before = (await pool.query("SELECT 1 FROM request_gate_buckets")).rowCount;
    const own = new URL(testDatabaseUrl(SCHEMA));
    const address = `postgres://${own.username}@hyperdrive.invalid${own.pathname}`;
    expect((await fire("1", { address, schema: "t_elsewhere" })).log).toContain("purge behind Hyperdrive refused: schema");
    server?.kill("SIGINT");
    // The login of this test has no path of its own: PostgreSQL's default is named here, to come as far as the last question.
    expect((await fire("1", { address, schema: '"$user", public' })).log).toContain("purge behind Hyperdrive refused: encryption");
    expect((await pool.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(before);
  }, 180_000);

  // With a login that has its path. Where the server of this run speaks TLS the way is encrypted and the due row goes; where it does not
  // (GitHub's service container), the same run has to be refused. Which of the two it was stands in the server's own answer.
  it("a real binding: deletes what is due only where the way to the database is encrypted", async () => {
    const role = "t_purge_behind";
    const drop = `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN DROP OWNED BY ${role}; DROP ROLE ${role}; END IF; END $$`;
    const encrypted = (await pool.query<{ ssl: string }>("SHOW ssl")).rows[0].ssl === "on";
    await pool.query(drop);
    // No superuser: the rights table of another test file on the same server would rightly call that one red.
    await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD 'none'`);
    try {
      await pool.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${role}`);
      await pool.query(`GRANT SELECT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${role}`);
      await pool.query(`ALTER ROLE ${role} SET search_path = ${SCHEMA}`);
      await pool.query("DELETE FROM request_gate_buckets");
      await pool.query("INSERT INTO request_gate_buckets VALUES (now() - interval '3 days'), (now() + interval '1 day')");
      const real = new URL(withPassword(testDatabaseUrl(SCHEMA)));
      real.username = role;
      real.password = "none";
      real.search = encrypted ? "?sslmode=require" : "";
      const { log } = await fire("1", { address: `postgres://${role}@hyperdrive.invalid${real.pathname}`, schema: SCHEMA, real: real.toString() });
      expect(log).toContain(encrypted ? "purge: 200" : "purge behind Hyperdrive refused: encryption");
      expect((await pool.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(encrypted ? 1 : 2);
    } finally {
      server?.kill("SIGINT");
      await pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1", [role]);
      await pool.query(drop);
    }
  }, 180_000);
});
