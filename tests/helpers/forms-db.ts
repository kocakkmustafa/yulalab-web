import type { Pool, PoolClient } from "pg";
import { SECRET_ERROR } from "./forms-requests";

/**
 * Test-only: wraps a real pool so that any statement matching `pattern` fails
 * with a driver-style error that quotes personal data (what a CHECK violation
 * does). Everything else runs for real, so the rows left behind are the rows a
 * production failure would leave behind.
 */
export function poolFailingOn(pool: Pool, pattern: RegExp): Pick<Pool, "connect" | "query"> {
  return {
    query: pool.query.bind(pool) as Pool["query"],
    connect: (async () => {
      const client = (await pool.connect()) as PoolClient;
      const originalQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
      const originalRelease = client.release.bind(client);
      (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
        const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? "";
        if (pattern.test(text)) {
          return Promise.reject(
            Object.assign(new Error(`${SECRET_ERROR} Failing row contains (SENTINEL-NAME-Zeynep, sentinel-person@example.com)`), {
              code: "23514",
            }),
          );
        }
        return originalQuery(...args);
      };
      (client as unknown as { release: (err?: boolean | Error) => void }).release = (err) => {
        (client as unknown as { query: unknown }).query = originalQuery;
        originalRelease(err as never);
      };
      return client;
    }) as Pool["connect"],
  };
}

/** `p`-th percentile (nearest rank) of a list of numbers; 0 for an empty list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}
