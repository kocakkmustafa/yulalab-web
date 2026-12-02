import type { Pool } from "pg";

/**
 * PostgreSQL reports a backend killed by an administrator (`DROP DATABASE ... WITH (FORCE)`, a server shutdown) as
 * SQLSTATE 57P01. When such a backend is an idle pooled client, pg-pool emits "error" on the pool; a pool without an
 * "error" listener turns that into an uncaught exception and vitest fails the whole run although every test passed.
 *
 * This listener swallows exactly one case: SQLSTATE 57P01 while `isClosing()` is true (the suite's teardown, after it
 * decided to drop its own database). Everything else is rethrown, which is what an unlistened pool would do: any other
 * error code, an error without a code, and 57P01 while the tests are still running (a real, unexpected termination).
 */
export function tolerateServerTermination(pool: Pool, isClosing: () => boolean): Pool {
  return pool.on("error", (error: Error & { code?: string }) => {
    if (isClosing() && error.code === "57P01") return;
    throw error;
  });
}
