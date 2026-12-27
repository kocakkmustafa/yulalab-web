/** The smallest Worker around src/server/db.ts, for tests/database-scope-worker.test.ts. Never deployed. */
import { withDatabase } from "../../src/server/database-scope";
import { getPool } from "../../src/server/db";
import { together } from "../../src/server/together";

type Context = { waitUntil(work: Promise<unknown>): void };

/** OpenNext keeps the settings and bindings of a request here. */
let bindings: Record<string, unknown> = {};
Object.defineProperty(globalThis, Symbol.for("__cloudflare-context__"), { get: () => ({ env: bindings }) });

async function answer(request: Request, context: Context): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const pool = await getPool(pathname === "/mail" ? "mail" : "intake");
  if (pathname === "/form-steps") {
    // What a form does before it is stored, in the order of the routes (YL-110).
    // Loaded here as the site loads a route: these files draw random values, which the runtime allows inside a request only.
    const [{ claimOnce }, { consumeRequestGate }] = await Promise.all([import("../../src/server/once-claim"), import("../../src/server/request-gate")]);
    const now = new Date();
    const first = await claimOnce(pool, "t_worker", searchParams.get("token") ?? "", 600, { now });
    const gate = await consumeRequestGate(pool, "198.51.100.41", [{ scope: "t_worker", limit: 100, windowSeconds: 3600 }], { now });
    return Response.json({ first, allowed: gate.allowed });
  }
  if (pathname === "/questions") {
    const client = await pool.connect();
    try {
      for (let i = 0; i < 20; i += 1) await client.query("SELECT $1::int AS n", [i]);
      return Response.json({ asked: 20 });
    } finally {
      client.release();
    }
  }
  if (pathname === "/trips") {
    const client = await pool.connect();
    try {
      await together(client, [() => client.query("BEGIN"), () => client.query("SELECT $1::text AS first_trip", ["a"])]);
      const [second, last] = await together(client, [
        () => client.query("SELECT $1::int AS second_trip", [2]),
        () => client.query("INSERT INTO notes VALUES ($1) RETURNING note", ["trips"]), () => client.query("COMMIT"),
      ]);
      return Response.json({ answers: [second.rows[0].second_trip, last.rows[0].note], inOneTrip: (client as { pipeline?: boolean }).pipeline });
    } finally {
      client.release();
    }
  }
  if (pathname === "/given-up") {
    // A question that takes longer than we wait for it; the request itself lives on for a while.
    const client = await pool.connect();
    const answer = await client.query("SELECT pg_sleep(5)").then(() => "answered", () => "given up");
    client.release(true);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    return Response.json({ answer });
  }
  if (pathname === "/transaction") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const first = await client.query("SELECT pg_backend_pid() AS pid");
      const second = await client.query("SELECT pg_backend_pid() AS pid, pg_sleep(0.2)");
      await client.query("COMMIT");
      return Response.json({ oneConnection: first.rows[0].pid === second.rows[0].pid });
    } finally {
      client.release();
    }
  }
  if (pathname === "/left-open") {
    // The worst caller: ends with an error inside a transaction and never gives the connection back.
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO notes VALUES ('left-open')");
    throw new Error("ended half-way");
  }
  if (pathname === "/behind") {
    context.waitUntil(withDatabase(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await (await getPool("intake")).query("INSERT INTO notes VALUES ('behind')");
    })());
    return Response.json({ answered: true });
  }
  await pool.query("INSERT INTO notes VALUES ($1)", [searchParams.get("note") ?? "plain"]);
  const { rows } = await pool.query("SELECT current_setting('search_path') AS path");
  return Response.json(rows[0]);
}

const wrapped = withDatabase((request: Request, context: Context) => answer(request, context));

const worker = {
  async fetch(request: Request, env: Record<string, unknown>, context: Context): Promise<Response> {
    bindings = env;
    for (const [name, value] of Object.entries(env)) if (typeof value === "string") process.env[name] = value;
    try {
      return await (new URL(request.url).pathname === "/unwrapped" ? answer : wrapped)(request, context);
    } catch (error) {
      return Response.json({ error: (error as Error).message }, { status: 503 });
    }
  },
};
export default worker;
