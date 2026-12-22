import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker, { runPurge } from "../workers/purge/src/index";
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

  it("with the switch on but no access or schema the invocation fails, so it shows as an error", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(worker.scheduled({}, { YULA_PURGE_ENABLED: "1" })).rejects.toThrow("purge answered 503");
    await expect(worker.scheduled({}, { ...ready, YULA_DATABASE_SCHEMA: undefined })).rejects.toThrow("purge answered 503");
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

  /** Starts the Worker as wrangler bundles it, fires its timer once, returns the status and what it logged. */
  async function fire(enabled: string) {
    const port = await freePort();
    const vars = { YULA_PURGE_ENABLED: enabled, YULA_PURGE_DATABASE_URL: testDatabaseUrl(SCHEMA), YULA_DATABASE_SCHEMA: SCHEMA };
    const child = spawn(process.execPath, [
      path.join(root, "node_modules/wrangler/bin/wrangler.js"), "dev", "--local", "--test-scheduled", "--ip", "127.0.0.1",
      "--port", String(port), "--inspector-port", "0", "--persist-to", out, "--show-interactive-dev-session=false", "--config", path.join(dir, "wrangler.jsonc"),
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
    await vi.waitFor(() => expect(log).toMatch(/^purge(:| skipped)/m), { timeout: 10_000 });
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
});
