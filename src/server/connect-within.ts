import type { Pool, PoolClient } from "pg";
import { connectionsEndWithRequest } from "@/server/database-scope";

/**
 * YL-110: the wait for a connection has a limit of its own, apart from the statements that follow.
 *
 * A connection that arrives after the limit has carried no statement of ours, not even a BEGIN. It goes back to the pool in
 * good order and serves the next request. Only a connection with a statement under way is destroyed, by its caller.
 */
export async function connectWithin(db: Pick<Pool, "connect">, limitMs: number): Promise<PoolClient> {
  let givenUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arriving = db.connect().then((client) => {
    if (!givenUp) return client;
    client.release();
    throw new Error("connection arrived after the limit");
  });
  try {
    return await Promise.race([
      arriving,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          givenUp = true;
          reject(new Error("no connection within the limit"));
        }, limitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Below the 5 s after which the pool itself gives up (db.ts), and once per request: its later steps find the connection open. */
export const REQUEST_CONNECT_LIMIT_MS = 3_000;

/**
 * How long a form waits for its connection. On a Worker a connection ends with its request, so a late one can serve nobody
 * else: there the request that opened it waits longer. Elsewhere the pool keeps it, and the usual limit stays.
 */
export function connectLimitMs(usualMs: number): number {
  return connectionsEndWithRequest() ? Math.max(usualMs, REQUEST_CONNECT_LIMIT_MS) : usualMs;
}
