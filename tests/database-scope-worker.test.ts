import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPostgres, startWire } from "../scripts/ops/load/stand";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";

/*
 * YL-092: database connections on the Workers runtime itself, against PostgreSQL. The runtime closes a socket with the
 * request that opened it, so what counts here cannot be seen under Node. The Worker is tests/fixtures/database-worker.ts.
 */
const root = path.resolve(import.meta.dirname, "..");
const SCHEMA = "t_database_scope";
const APPLICATION = "yl092-scope";

type Answer = { status: number; body: Record<string, unknown> };
/** The Worker as `wrangler dev` bundles it, with these settings and bindings. */
async function startWorker(settings: Record<string, unknown>) {
  const out = mkdtempSync(path.join(tmpdir(), "yl092-scope-"));
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
  writeFileSync(path.join(out, "wrangler.json"), JSON.stringify({
    name: "database-scope", main: path.join(root, "tests/fixtures/database-worker.ts"),
    compatibility_date: "2026-12-01", compatibility_flags: ["nodejs_compat"], ...settings,
  }));
  const server: ChildProcess = spawn(process.execPath, [
    path.join(root, "node_modules/wrangler/bin/wrangler.js"), "dev", "--config", path.join(out, "wrangler.json"),
    "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0", "--persist-to", out, "--show-interactive-dev-session=false",
  ], { cwd: out, env: { PATH: process.env.PATH, HOME: out, CI: "1", WRANGLER_SEND_METRICS: "false" } as unknown as NodeJS.ProcessEnv });
  let log = "";
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
  const stop = async () => {
    if (server.exitCode === null) {
      const ended = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGINT");
      await ended;
    }
    rmSync(out, { recursive: true, force: true });
  };
  try {
    await vi.waitFor(() => {
      if (server.exitCode !== null) throw new Error("ended");
      expect(log).toContain("Ready on");
    }, { timeout: 60_000, interval: 200 });
  } catch (cause) {
    await stop();
    throw new Error(`wrangler did not start:\n${log.slice(-2_000)}`, { cause });
  }
  return {
    stop, log: () => log,
    async ask(where: string): Promise<Answer> {
      const answer = await fetch(`http://127.0.0.1:${port}${where}`, { signal: AbortSignal.timeout(20_000) });
      return { status: answer.status, body: await answer.json() as Record<string, unknown> };
    },
  };
}
type Worker = Awaited<ReturnType<typeof startWorker>>;

/** In front of the wire: notes each piece as it comes, and whether it ends with "that is all" (Sync: S, its length 4). `open`: connections; `opening`: how long each takes, and how many there were. */
async function noting(port: number) {
  const pieces: { text: string; whole: boolean }[] = [];
  const open = new Set<object>();
  const opening = { afterMs: 0, all: 0 };
  const server = createServer(async (site) => {
    opening.all += 1;
    open.add(site);
    site.on("error", () => {}).on("close", () => open.delete(site));
    if (opening.afterMs) {
      site.pause();
      await new Promise((resolve) => setTimeout(resolve, opening.afterMs));
      if (site.destroyed) return;
      site.resume();
    }
    const on = connect(port, "127.0.0.1");
    site.on("data", (chunk: Buffer) => {
      pieces.push({ text: chunk.toString("latin1"), whole: chunk.subarray(-5).equals(Buffer.from([0x53, 0, 0, 0, 4])) });
      on.write(chunk);
    });
    on.on("data", (chunk) => site.write(chunk));
    for (const [one, other] of [[site, on], [on, site]]) one.on("error", () => {}).on("close", () => other.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { pieces, open, opening, port: (server.address() as { port: number }).port, end: () => server.close() };
}

describe("database connections in the Workers runtime", () => {
  let pool: Pool;
  let wire: Awaited<ReturnType<typeof startWire>> & { pieces: { text: string; whole: boolean }[] };
  let front: Awaited<ReturnType<typeof noting>>;
  let worker: Worker;
  const ask = (where: string) => worker.ask(where);

  beforeAll(async () => {
    pool = await createIsolatedSchema(SCHEMA);
    await pool.query("CREATE TABLE notes (note text NOT NULL)");
    await pool.query(`CREATE TABLE request_gate_buckets (key text PRIMARY KEY, scope text NOT NULL, window_start timestamptz NOT NULL,
      hits integer NOT NULL, expires_at timestamptz NOT NULL); CREATE TABLE request_gate_salts (day date PRIMARY KEY, salt bytea NOT NULL)`);
    const url = new URL(testDatabaseUrl(SCHEMA));
    const behind = await startWire(Number(url.port || 5432));
    front = await noting(behind.port);
    wire = Object.assign(behind, { pieces: front.pieces });
    url.host = `127.0.0.1:${front.port}`;
    url.searchParams.set("application_name", APPLICATION);
    worker = await startWorker({ vars: { YULA_DATABASE_SCHEMA: SCHEMA, YULA_INTAKE_DATABASE_URL: String(url) } });
  }, 90_000);

  afterAll(async () => {
    await worker?.stop();
    front?.end();
    await wire?.stop();
    await dropSchema(pool, SCHEMA);
  }, 30_000);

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

  it("asks each question in one piece: a piece that follows a small one waits 40 ms for its receipt on Linux, inside the lock all forms share", async () => {
    // Between two answers of the database: how many pieces came. The kernel may join pieces, never split one this small.
    wire.pieces.length = 0;
    expect(await ask("/questions")).toEqual({ status: 200, body: { asked: 20 } });
    const questions = wire.pieces.filter(({ text }) => text.includes("SELECT $1::int AS n"));
    expect(questions).toHaveLength(20);
    expect(questions.filter(({ whole }) => !whole)).toEqual([]);
  }, 60_000);

  it("asks the questions of one trip in one piece, the COMMIT with them", async () => {
    wire.pieces.length = 0;
    expect(await ask("/trips")).toEqual({ status: 200, body: { answers: [2, "trips"], inOneTrip: true } });
    const asked = wire.pieces.map(({ text }) => text.match(/BEGIN|first_trip|second_trip|INSERT|COMMIT/g)).filter(Boolean);
    expect(asked).toEqual([["BEGIN", "first_trip"], ["second_trip", "INSERT", "COMMIT"]]);
    expect(await notes("trips")).toBe(1);
    await noneOpen();
  }, 60_000);

  it("closes the connection of a question it gave up on at once, not only with the end of the request", async () => {
    await vi.waitFor(() => expect(front.open.size).toBe(0), { timeout: 5_000 });
    let ended = false;
    const asked = ask("/given-up").finally(() => { ended = true; });
    await vi.waitFor(() => expect(front.open.size).toBe(1), { timeout: 5_000, interval: 20 });
    await vi.waitFor(() => expect(front.open.size).toBe(0), { timeout: 8_000, interval: 20 });
    expect(ended).toBe(false);
    expect(await asked).toEqual({ status: 200, body: { answer: "given up" } });
  }, 60_000);

  it("a form waits longer for its connection than for an answer: here nobody else could use a late one (YL-110)", async () => {
    await vi.waitFor(() => expect(front.open.size).toBe(0), { timeout: 5_000 });
    Object.assign(front.opening, { afterMs: 1_500, all: 0 });
    try {
      for (let i = 0; i < 4; i += 1) expect(await ask(`/form-steps?token=slow-${i}`)).toEqual({ status: 200, body: { first: true, allowed: true } });
      expect(await ask("/form-steps?token=slow-0")).toEqual({ status: 200, body: { first: false, allowed: true } });
      expect(front.opening.all).toBe(5); // One connection for each request, none in vain.
      front.opening.afterMs = 6_000;
      const started = performance.now();
      expect(await ask("/form-steps?token=too-slow")).toEqual({ status: 503, body: { error: "once-claim unavailable" } });
      expect(performance.now() - started).toBeLessThan(5_000); // 3 s, and 1 s at most for the goodbye.
    } finally {
      front.opening.afterMs = 0;
    }
    await vi.waitFor(() => expect(front.open.size).toBe(0), { timeout: 10_000 }); // The last one is let through after 6 s only.
    await noneOpen();
    expect((await pool.query("SELECT 1 FROM request_gate_buckets WHERE scope = 't_worker'")).rowCount).toBe(5); // Four proofs and one count.
  }, 60_000);

  it("refuses a caller outside a request scope", async () => {
    expect(await ask("/unwrapped")).toEqual({ status: 503, body: { error: "database used outside withDatabase" } });
  }, 60_000);

  it("never waits for anything of another request", () => {
    expect(worker.log()).not.toMatch(/different request|code had hung|will never generate a response/i);
  });
});

describe("through a Hyperdrive binding (switched off on the site)", () => {
  let postgres: Awaited<ReturnType<typeof startPostgres>>;
  let admin: Pool;
  let worker: Worker;

  beforeAll(async () => {
    postgres = await startPostgres({ tls: true });
    admin = new Pool({ connectionString: postgres.url, max: 1 });
    await admin.query(`CREATE SCHEMA ${SCHEMA}; CREATE TABLE ${SCHEMA}.notes (note text NOT NULL);
      CREATE ROLE scope_intake LOGIN; CREATE ROLE scope_mail LOGIN; CREATE ROLE scope_other LOGIN;
      GRANT USAGE ON SCHEMA ${SCHEMA} TO scope_intake, scope_mail, scope_other; GRANT SELECT, INSERT ON ${SCHEMA}.notes TO scope_intake, scope_mail, scope_other;
      ALTER ROLE scope_other SET search_path = ${SCHEMA}`);
    const through = (binding: string, user: string) => ({
      binding, id: "0".repeat(32), localConnectionString: Object.assign(new URL(postgres.url), { username: user, password: "x", search: "?sslmode=require" }).toString(),
    });
    worker = await startWorker({
      vars: {
        YULA_DATABASE_SCHEMA: SCHEMA, YULA_INTAKE_DATABASE_URL: "postgres://scope_intake@hyperdrive.invalid/postgres",
        YULA_MAIL_DATABASE_URL: "postgres://scope_mail@hyperdrive.invalid/postgres",
      },
      hyperdrive: [through("YULA_INTAKE_HYPERDRIVE", "scope_intake"), through("YULA_MAIL_HYPERDRIVE", "scope_other")],
    });
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    await admin?.end();
    await postgres?.stop();
  }, 30_000);

  it("sends no statement before the database has named the right login and our schema", async () => {
    expect(await worker.ask("/")).toEqual({ status: 503, body: { error: "database behind Hyperdrive refused: schema" } });
    expect(await worker.ask("/mail")).toEqual({ status: 503, body: { error: "database behind Hyperdrive refused: login" } });
    expect((await admin.query(`SELECT 1 FROM ${SCHEMA}.notes`)).rowCount).toBe(0);
  }, 60_000);

  it("then serves requests as the direct way does", async () => {
    await admin.query(`ALTER ROLE scope_intake SET search_path = ${SCHEMA}`);
    for (let i = 0; i < 3; i += 1) expect(await worker.ask("/")).toEqual({ status: 200, body: { path: SCHEMA } });
    const answers = await Promise.all(Array.from({ length: 5 }, () => worker.ask("/transaction")));
    expect(answers).toEqual(Array.from({ length: 5 }, () => ({ status: 200, body: { oneConnection: true } })));
    expect((await admin.query(`SELECT 1 FROM ${SCHEMA}.notes`)).rowCount).toBe(3);
    // Whether Hyperdrive passes on several questions at once is not known: there each waits for the last one.
    expect(await worker.ask("/trips")).toEqual({ status: 200, body: { answers: [2, "trips"], inOneTrip: false } });
  }, 60_000);
});
