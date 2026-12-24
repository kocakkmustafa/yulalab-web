import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startWire } from "../scripts/ops/load/stand";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";

/*
 * YL-092: database connections on the Workers runtime itself, against PostgreSQL. The runtime closes a socket with the
 * request that opened it, so what counts here cannot be seen under Node. The Worker is tests/fixtures/database-worker.ts.
 */
const root = path.resolve(import.meta.dirname, "..");
const SCHEMA = "t_database_scope";
const APPLICATION = "yl092-scope";

describe("database connections in the Workers runtime", () => {
  let pool: Pool;
  let out: string;
  let wire: Awaited<ReturnType<typeof startWire>>;
  let server: ChildProcess;
  let base: string;
  let log = "";

  beforeAll(async () => {
    out = mkdtempSync(path.join(tmpdir(), "yl092-scope-"));
    pool = await createIsolatedSchema(SCHEMA);
    await pool.query("CREATE TABLE notes (note text NOT NULL)");
    const url = new URL(testDatabaseUrl(SCHEMA));
    wire = await startWire(Number(url.port || 5432));
    url.host = `127.0.0.1:${wire.port}`;
    url.searchParams.set("application_name", APPLICATION);
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as { port: number };
        probe.close(() => resolve(free));
      });
    });
    base = `http://127.0.0.1:${port}`;
    writeFileSync(path.join(out, "wrangler.json"), JSON.stringify({
      name: "database-scope", main: path.join(root, "tests/fixtures/database-worker.ts"),
      compatibility_date: "2026-12-01", compatibility_flags: ["nodejs_compat"],
      vars: { YULA_DATABASE_SCHEMA: SCHEMA, YULA_INTAKE_DATABASE_URL: String(url) },
    }));
    server = spawn(process.execPath, [
      path.join(root, "node_modules/wrangler/bin/wrangler.js"), "dev", "--config", path.join(out, "wrangler.json"),
      "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0", "--persist-to", out,
      "--show-interactive-dev-session=false",
    ], { cwd: out, env: { PATH: process.env.PATH, HOME: out, CI: "1", WRANGLER_SEND_METRICS: "false" } as unknown as NodeJS.ProcessEnv });
    for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
    await vi.waitFor(() => {
      if (server.exitCode !== null) throw new Error(`wrangler ended:\n${log}`);
      expect(log).toContain("Ready on");
    }, { timeout: 60_000, interval: 200 });
  }, 90_000);

  afterAll(async () => {
    if (server && server.exitCode === null) {
      const ended = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGINT");
      await ended;
    }
    await wire?.stop();
    rmSync(out, { recursive: true, force: true });
    await dropSchema(pool, SCHEMA);
  }, 30_000);

  async function ask(where: string): Promise<{ status: number; body: Record<string, unknown> }> {
    const answer = await fetch(base + where, { signal: AbortSignal.timeout(20_000) });
    return { status: answer.status, body: await answer.json() as Record<string, unknown> };
  }
  const notes = async (note: string) => (await pool.query("SELECT 1 FROM notes WHERE note = $1", [note])).rowCount;
  const noneOpen = () => vi.waitFor(async () => {
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1", [APPLICATION]);
    expect(rows[0].n).toBe(0);
  }, { timeout: 5_000, interval: 50 });

  it("answers one request after the other, in the schema of the site", async () => {
    for (let i = 0; i < 5; i += 1) expect(await ask("/?note=row")).toEqual({ status: 200, body: { path: SCHEMA } });
    expect(await notes("row")).toBe(5);
    await noneOpen();
  }, 60_000);

  it("answers many at the same moment, each transaction on one connection", async () => {
    const answers = await Promise.all(Array.from({ length: 10 }, () => ask("/transaction")));
    expect(answers).toEqual(Array.from({ length: 10 }, () => ({ status: 200, body: { oneConnection: true } })));
    await noneOpen();
  }, 60_000);

  it("answers again as soon as the database is back", async () => {
    wire.set("away");
    expect((await ask("/")).status).toBe(503);
    wire.set("clear");
    for (let i = 0; i < 3; i += 1) expect((await ask("/")).status).toBe(200);
    await noneOpen();
  }, 60_000);

  it("closes a connection that a failed request left inside a transaction, and stores nothing of it", async () => {
    expect(await ask("/left-open")).toEqual({ status: 503, body: { error: "ended half-way" } });
    await noneOpen();
    expect(await notes("left-open")).toBe(0);
    expect((await ask("/")).status).toBe(200);
  }, 60_000);

  it("gives work behind the answer a connection of its own, and closes that one too", async () => {
    expect(await ask("/behind")).toEqual({ status: 200, body: { answered: true } });
    await vi.waitFor(async () => expect(await notes("behind")).toBe(1), { timeout: 5_000, interval: 50 });
    await noneOpen();
  }, 60_000);

  it("refuses a caller outside a request scope", async () => {
    expect(await ask("/unwrapped")).toEqual({ status: 503, body: { error: "database used outside withDatabase" } });
  }, 60_000);

  it("never waits for anything of another request", () => {
    expect(log).not.toMatch(/different request|code had hung|will never generate a response/i);
  });
});
