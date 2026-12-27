/**
 * "Use once" ledger on the request-gate table (WEB-059 P2).
 *
 * A proof-of-work solution is valid for its whole lifetime, so without a
 * record of use one solved challenge could be replayed for every submission
 * until it expires. claimOnce() writes the digest of a spent token with ONE
 * insert that fails closed if the token is already there. It reuses
 * `request_gate_buckets` (migration 0009): the key is a hex digest by CHECK,
 * `expires_at` is capped at 48 h by CHECK, and the existing sweep and purge
 * delete expired rows — no second table, nothing to add to the purge.
 *
 * What is stored: a SHA-256 of a public value (the challenge signature),
 * a scope and two timestamps. Not the nonce, the solution, the derived key,
 * the form or the visitor.
 *
 * Same failure discipline as request-gate.ts: statement_timeout lets the
 * server cancel, and a connection whose statement overruns the JS budget is
 * destroyed, never returned to a pool that holds exactly one. A connection that
 * only arrives late has carried nothing and is kept (connect-within.ts).
 */
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { connectLimitMs, connectWithin } from "@/server/connect-within";

const SCOPE = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_TTL_SECONDS = 24 * 3600;
const DEFAULT_TIMEOUT_MS = 1_000;

export class OnceClaimUnavailableError extends Error {
  constructor() {
    super("once-claim unavailable");
    this.name = "OnceClaimUnavailableError";
  }
}

const CLAIM = `
  INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
  VALUES ($1, $2, $3::timestamptz, 1, $3::timestamptz + $4::int * interval '1 second')
  ON CONFLICT (key) DO NOTHING
  RETURNING key`;

/** Hex digest the table accepts as a key. Exported for tests. */
export function onceKey(scope: string, token: string): string {
  return createHash("sha256").update(`once\u001f${scope}\u001f${token}`).digest("hex");
}

/**
 * true  = first use, now recorded.
 * false = already used (replay).
 * Throws OnceClaimUnavailableError when the database cannot answer in time.
 */
export async function claimOnce(
  db: Pick<Pool, "connect">,
  scope: string,
  token: string,
  ttlSeconds: number,
  { now, timeoutMs = DEFAULT_TIMEOUT_MS }: { now: Date; timeoutMs?: number },
): Promise<boolean> {
  if (
    !SCOPE.test(scope) ||
    token.length === 0 ||
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > MAX_TTL_SECONDS ||
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60_000
  ) {
    throw new OnceClaimUnavailableError();
  }

  const budgetMs = timeoutMs + 250;
  let client: PoolClient;
  try {
    client = await connectWithin(db, connectLimitMs(budgetMs));
  } catch {
    throw new OnceClaimUnavailableError();
  }
  let released = false;
  const release = (destroy: boolean) => {
    if (released) return;
    released = true;
    client.release(destroy);
  };
  let timer: NodeJS.Timeout | undefined;

  const work = (async (): Promise<boolean> => {
    await client.query(`BEGIN; SET LOCAL statement_timeout = ${timeoutMs}`);
    const result = await client.query(CLAIM, [onceKey(scope, token), scope, now, ttlSeconds]);
    await client.query("COMMIT");
    return result.rowCount === 1;
  })();

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          release(true);
          reject(new OnceClaimUnavailableError());
        }, budgetMs);
      }),
    ]);
  } catch {
    release(true);
    throw new OnceClaimUnavailableError();
  } finally {
    if (timer) clearTimeout(timer);
    work.catch(() => undefined);
    release(false);
  }
}
