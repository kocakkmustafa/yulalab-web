import { randomUUID } from "node:crypto";
import { type ClientSource, DRAIN_DB_TIMEOUT_MS, acquireClient, boundedQueries, type Queryable } from "@/server/mail-budget";

/**
 * YL-061c1: the consumer lease of the mail drain, one row in `mail_drain_lease`
 * (migration 0014). It replaces a session advisory lock, which a transaction
 * pooler (Cloudflare Hyperdrive) does not keep. Nothing here needs two
 * transactions to run on the same connection, and all times are the database's.
 */

/**
 * Longer than the longest drain (DRAIN_TIME_BUDGET_MS plus take and release),
 * and renewed before every send. A crashed run blocks mail for at most this
 * long. The table refuses a lease of more than five minutes.
 */
export const DRAIN_LEASE_MS = 60_000;

/**
 * BEGIN with server-side limits. SET LOCAL ends with the transaction, so it is
 * right on a pooled connection too: a statement our closed socket left waiting
 * ends by itself, and so does a transaction whose drain died during its send
 * (longer than SEND_TIMEOUT_MS), which would otherwise keep its row locks.
 */
export const BEGIN_BOUNDED = `BEGIN; SET LOCAL statement_timeout = ${DRAIN_DB_TIMEOUT_MS}; `
  + `SET LOCAL lock_timeout = ${DRAIN_DB_TIMEOUT_MS - 100}; SET LOCAL idle_in_transaction_session_timeout = 15000`;

export class MailLeaseLostError extends Error {
  constructor() {
    super("mail drain lease lost");
    this.name = "MailLeaseLostError";
  }
}

/** Runs `work` on one bounded connection; a timed-out connection is destroyed, never reused. */
async function onConnection<T>(pool: ClientSource, work: (db: Queryable) => Promise<T>): Promise<T> {
  const deadline = performance.now() + 4 * DRAIN_DB_TIMEOUT_MS;
  const client = await acquireClient(pool, deadline);
  let failed = true;
  try {
    const result = await work(boundedQueries(client, deadline, () => {}));
    failed = false;
    return result;
  } finally {
    client.release(failed ? true : undefined); // Closing the connection also rolls back an open transaction.
  }
}

export type LeaseTake = { owner: string; takenOver: boolean } | "busy";

/** Take the lease if it is free or expired. `busy`: a live drain holds it. Throws when the answer is unknown. */
export async function takeDrainLease(pool: ClientSource): Promise<LeaseTake> {
  const owner = randomUUID();
  try {
    return await onConnection(pool, async (db) => {
      await db.query(BEGIN_BOUNDED);
      const { rows } = await db.query<{ held: boolean; live: boolean }>(
        `SELECT owner IS NOT NULL AS held, coalesce(expires_at > clock_timestamp(), false) AS live
           FROM mail_drain_lease WHERE name = 'mail-drain' FOR UPDATE NOWAIT`,
      );
      if (!rows[0]) throw new Error("mail drain lease row is missing");
      if (!rows[0].live) {
        await db.query(
          `UPDATE mail_drain_lease
              SET owner = $1, acquired_at = clock_timestamp(),
                  expires_at = clock_timestamp() + interval '1 millisecond' * $2
            WHERE name = 'mail-drain'`,
          [owner, DRAIN_LEASE_MS],
        );
      }
      await db.query("COMMIT");
      return rows[0].live ? "busy" : { owner, takenOver: rows[0].held };
    });
  } catch (error) {
    // 55P03: the row is locked, so another drain is taking, renewing or using it right now.
    if ((error as { code?: unknown } | null)?.code === "55P03") return "busy";
    throw error;
  }
}

/**
 * The fence. Runs in the row's own transaction, immediately before its send: a
 * drain whose lease expired or was taken over throws here and sends nothing.
 * It is a write on purpose: a pooler may answer a plain SELECT from a cache.
 */
export async function renewDrainLease(db: Queryable, owner: string): Promise<void> {
  const { rowCount } = await db.query(
    `UPDATE mail_drain_lease
        SET expires_at = clock_timestamp() + interval '1 millisecond' * $2
      WHERE name = 'mail-drain' AND owner = $1 AND expires_at > clock_timestamp()`,
    [owner, DRAIN_LEASE_MS],
  );
  if (rowCount !== 1) throw new MailLeaseLostError();
}

/** Only the owner's own lease is released; anything else throws. */
export async function releaseDrainLease(pool: ClientSource, owner: string): Promise<void> {
  await onConnection(pool, async (db) => {
    const { rowCount } = await db.query(
      `UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL
        WHERE name = 'mail-drain' AND owner = $1`,
      [owner],
    );
    if (rowCount !== 1) throw new MailLeaseLostError();
  });
}
