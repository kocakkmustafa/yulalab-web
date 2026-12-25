import type { Pool } from "pg";

/**
 * PostgreSQL reports a backend killed by an administrator (`DROP DATABASE ... WITH (FORCE)`, a server shutdown) as
 * SQLSTATE 57P01. When such a backend is an idle pooled client, pg-pool emits "error" on the pool; a pool without an
 * "error" listener turns that into an uncaught exception and vitest fails the whole run although every test passed.
 *
 * This listener swallows exactly one case: SQLSTATE 57P01 while `isClosing()` is true (the suite's teardown, after it
 * decided to drop its own database). Everything else is rethrown, which is what an unlistened pool would do: any other
 * error code, an error without a code, and 57P01 while the tests are still running (a real, unexpected termination).
 * pg-pool hangs the whole client on that error, with its address and what it was given to sign in; an uncaught error is
 * printed whole, so the client is taken off first (the rule of src/server/db.ts, YL-078).
 */
export function tolerateServerTermination(pool: Pool, isClosing: () => boolean): Pool {
  return pool.on("error", (error: Error & { code?: string }) => {
    if (isClosing() && error.code === "57P01") return;
    delete (error as { client?: unknown }).client;
    throw error;
  });
}
