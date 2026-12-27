import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool, resetPool } from "@/server/db";
import { claimOnce, OnceClaimUnavailableError } from "@/server/once-claim";
import { consumeRequestGate, RequestGateUnavailableError, resetRequestGateCache, type GateRule } from "@/server/request-gate";
import { testDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-110: a connection that takes its time, against a real PostgreSQL behind a small relay that holds back only the opening
 * of each connection. The pool is the site's own (db.ts).
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const SCHEMA = "t_connect_within";
const APPLICATION = "yl110-connect";
const ROLES = ["intake", "mail", "purge"].map((role) => `${SCHEMA}_${role}`);
const RULE: GateRule = { scope: "t_connect", limit: 1_000, windowSeconds: 3600 };
const migration = (name: string) => readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${name}`), "utf8");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let admin: Pool;
let relay: Awaited<ReturnType<typeof startRelay>>;

async function startRelay(databasePort: number, databaseHost: string) {
  const state = { openAfterMs: 0, opened: 0 };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((site) => {
    state.opened += 1;
    sockets.add(site);
    site.pause();
    site.on("error", () => {}).on("close", () => sockets.delete(site));
    setTimeout(() => {
      if (site.destroyed) return;
      const database = net.connect(databasePort, databaseHost);
      database.on("error", () => {}).on("close", () => site.destroy());
      site.on("close", () => database.destroy());
      site.pipe(database).pipe(site);
    }, state.openAfterMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    state, port: (server.address() as net.AddressInfo).port, open: () => sockets.size,
    stop: () => { for (const socket of sockets) socket.destroy(); server.close(); },
  };
}

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 2 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  for (const role of ROLES) await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  await admin.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA};
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
    ${["intake", "mail", "purge"].map((role, i) => `SELECT set_config('yulalab.${role}_role', '${ROLES[i]}', false);`).join("\n")}
    ${["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql", "0004_access_boundary.sql", "0009_request_gate.sql"].map(migration).join("\n")}
    COMMIT;`);
  const { hostname, port } = new URL(testDatabaseUrl(SCHEMA));
  relay = await startRelay(Number(port || 5432), hostname.replace(/^\[|\]$/g, ""));
});

afterAll(async () => {
  relay?.stop();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${ROLES.join(", ")}`);
  await admin.end();
});

afterEach(async () => {
  await resetPool("intake");
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  await admin.query("TRUNCATE request_gate_buckets, request_gate_salts");
  resetRequestGateCache();
  relay.state.opened = 0;
});

async function sitePool(): Promise<Pool> {
  const url = new URL(testDatabaseUrl(SCHEMA));
  Object.assign(url, { hostname: "127.0.0.1", port: String(relay.port), username: ROLES[0] });
  url.searchParams.set("application_name", APPLICATION);
  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", url.toString());
  for (const other of ["MAIL", "PURGE"]) vi.stubEnv(`YULA_${other}_DATABASE_URL`, "");
  return getPool("intake");
}

/** What the server sees of our connections. */
const sessions = async () => (await admin.query<{ state: string }>(
  "SELECT state FROM pg_stat_activity WHERE application_name = $1", [APPLICATION])).rows.map((row) => row.state);
const hits = async () => Number((await admin.query("SELECT coalesce(sum(hits), 0) AS n FROM request_gate_buckets")).rows[0].n);

const steps = {
  "use-once claim": {
    run: (db: Pick<Pool, "connect">, n: number, timeoutMs?: number) => claimOnce(db, "t_connect", `token-${n}`, 600, { now: new Date(), timeoutMs }),
    refusal: OnceClaimUnavailableError,
  },
  "request gate": {
    run: async (db: Pick<Pool, "connect">, _n: number, timeoutMs?: number) =>
      (await consumeRequestGate(db, "198.51.100.40", [RULE], { now: new Date(), timeoutMs })).allowed,
    refusal: RequestGateUnavailableError,
  },
};

describe.each(Object.entries(steps))("%s and the time a connection takes", (_name, { run, refusal }) => {
  const outcome = (db: Pick<Pool, "connect">, n: number, timeoutMs?: number) => run(db, n, timeoutMs).then(
    (ok) => (ok ? "served" : "no"),
    (error: unknown) => (error instanceof refusal ? "refused" : `other: ${String(error)}`),
  );

  it("keeps a connection that arrives late: the first request is refused in time, the next ones use it", async () => {
    relay.state.openAfterMs = 1_500;
    const pool = await sitePool();
    const said: string[] = [];
    const took: number[] = [];
    for (let n = 0; n < 6; n += 1) {
      const started = performance.now();
      said.push(await outcome(pool, n));
      took.push(performance.now() - started);
    }
    expect({ said, opened: relay.state.opened }).toEqual({ said: ["refused", ...Array(5).fill("served")], opened: 1 });
    expect(Math.max(...took)).toBeLessThan(2_600);
    expect(await hits()).toBe(5); // The refused one is counted nowhere.
  });

  it("gives a connection that arrived just in time the whole budget for its statements", async () => {
    relay.state.openAfterMs = 1_500;
    const pool = await sitePool();
    // 2,250 ms for connecting; the statements take at least 900 ms more, together above 2,250.
    const slowly = { connect: async () => {
      const client = await pool.connect();
      return { query: async (...args: unknown[]) => { await pause(300); return (client.query as (...a: unknown[]) => unknown)(...args); },
        release: (broken?: boolean) => client.release(broken) } as unknown as PoolClient;
    } };
    expect(await outcome(slowly, 0, 2_000)).toBe("served");
    expect(pool.idleCount).toBe(1);
  });

  it("destroys a connection whose statement is still under way, and nothing of it is stored", async () => {
    relay.state.openAfterMs = 0;
    const pool = await sitePool();
    const blocker = await admin.connect();
    // A server that does not keep its own limit: only the budget here is left.
    const without = { connect: async () => {
      const client = await pool.connect();
      const query = (text: string, values?: unknown[]) => client.query(text.replace(/SET LOCAL statement_timeout = \d+/, "SELECT 1"), values);
      return { query, release: (broken?: boolean) => client.release(broken) } as unknown as PoolClient;
    } };
    try {
      await blocker.query("BEGIN; LOCK TABLE request_gate_buckets IN ACCESS EXCLUSIVE MODE");
      expect(await outcome(without, 0, 1_000)).toBe("refused");
      expect([pool.totalCount, pool.idleCount]).toEqual([0, 0]);
      await vi.waitFor(() => expect(relay.open()).toBe(0), { timeout: 5_000 });
      await blocker.query("COMMIT");
      expect(await outcome(pool, 1)).toBe("served");
      expect(relay.state.opened).toBe(2);
      await vi.waitFor(async () => expect(await sessions()).toEqual(["idle"]), { timeout: 5_000 });
      expect(await hits()).toBe(1); // The second one's.
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
    }
  });

  it("leaks nothing in 200 requests that all give up waiting, and hands out no open transaction", async () => {
    relay.state.openAfterMs = 700;
    const pool = await sitePool();
    // Ten at a time; each gives up after 251 ms, long before the connection is there.
    const said: string[] = [];
    for (let n = 0; n < 200; n += 10) {
      if (n) { // Take the connection away, so that every round has to open one.
        const client = await pool.connect();
        client.release(true);
      }
      said.push(...await Promise.all(Array.from({ length: 10 }, (_, i) => outcome(pool, n + i, 1))));
      // The late connection goes from one waiting place to the next and rests at the end.
      await vi.waitFor(() => expect([pool.totalCount, pool.idleCount, pool.waitingCount]).toEqual([1, 1, 0]), { timeout: 10_000 });
    }
    expect(said).toEqual(Array(200).fill("refused"));
    expect(await hits()).toBe(0);
    await vi.waitFor(async () => expect(await sessions()).toEqual(["idle"]), { timeout: 5_000 });
    expect(relay.open()).toBe(1);
    const client = await pool.connect();
    try {
      // Outside a transaction each statement has a time of its own.
      const { rows: [first] } = await client.query("SELECT now() AS at");
      await pause(5);
      const { rows: [second] } = await client.query("SELECT now() AS at");
      expect(second.at.getTime()).toBeGreaterThan(first.at.getTime());
    } finally {
      client.release();
    }
    relay.state.openAfterMs = 0;
    expect(await outcome(pool, 999)).toBe("served");
    await resetPool("intake");
    await vi.waitFor(async () => expect([relay.open(), await sessions()]).toEqual([0, []]), { timeout: 5_000 });
  });
});
