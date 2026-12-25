import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";

/**
 * YL-092: how long a database connection lives.
 *
 * Node keeps one pool for the whole process (db.ts). A Cloudflare Worker cannot: a socket belongs to the request that
 * opened it and is closed with it. So there every request, timer run and piece of work behind an answer has pools of its
 * own, opened with the first `getPool` and closed at the end, after an error too.
 *
 * Every route that reaches the database is wrapped in `withDatabase`, and so is work handed to `after()`: it outlives the
 * request's own scope. tests/database-scope.test.ts goes through all callers of `getPool`.
 */
export type DatabaseScope = {
  /** The pool of this scope for one key (role, schema and address), made with the first call. */
  pool(key: string, make: () => Pool): Pool;
};

/** The time a polite goodbye may take. After that what is still open is let go: the runtime closes it with the request, and PostgreSQL rolls back. */
export const CLOSE_LIMIT_MS = 1_000;

const scopes = new AsyncLocalStorage<DatabaseScope>();

/** The runtime itself, not YULA_PLATFORM: rehearsals set that one under Node too. */
export function connectionsEndWithRequest(): boolean {
  return globalThis.navigator?.userAgent === "Cloudflare-Workers";
}

export function currentDatabaseScope(): DatabaseScope | undefined {
  return scopes.getStore();
}

function openScope(): DatabaseScope & { close(): Promise<void> } {
  const pools = new Map<string, Pool>();
  const clients = new Set<PoolClient>();
  let closed = false;
  return {
    pool(key, make) {
      if (closed) throw new Error("the database scope of this request is closed");
      let pool = pools.get(key);
      if (!pool) {
        pool = make();
        pool.on("connect", (client) => { clients.add(client); });
        pool.on("remove", (client) => { clients.delete(client); });
        pools.set(key, pool);
      }
      return pool;
    },
    async close() {
      closed = true;
      if (!pools.size) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const goodbye = Promise.allSettled([...pools.values()].map(async (pool) => pool.end()));
      await Promise.race([goodbye, new Promise((resolve) => { timer = setTimeout(resolve, CLOSE_LIMIT_MS); })]);
      clearTimeout(timer);
      // Still in use: `end()` of a client with a running statement cuts the connection. No goodbye may replace the answer.
      await Promise.race([Promise.allSettled([...clients].map(async (client) => (client as unknown as { end(): Promise<void> }).end())), null]);
    },
  };
}

/** Runs `work` with connections of its own where they end with the request; elsewhere it changes nothing. */
export function withDatabase<A extends unknown[], T>(work: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  return async (...args) => {
    if (!connectionsEndWithRequest()) return work(...args);
    const scope = openScope();
    try {
      return await scopes.run(scope, () => work(...args));
    } finally {
      await scope.close();
    }
  };
}
