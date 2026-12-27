import { randomUUID } from "node:crypto";
import {
  type ClientSource, DRAIN_CONNECT_TIMEOUT_MS, DRAIN_DB_TIMEOUT_MS, MailDrainTimeoutError, acquireClient, boundedQueries, type Queryable,
} from "@/server/mail-budget";

/**
 * YL-061c1: the mail drain's consumer lease, one row in `mail_drain_lease` (migration 0014). It replaces a session
 * advisory lock, which a transaction pooler (Cloudflare Hyperdrive) does not keep: nothing here needs two transactions
 * to run on the same connection. All times are the database's.
 */

/** Longer than the longest drain, and renewed before every send: a crashed run blocks mail for at most this long. */
export const DRAIN_LEASE_MS = 60_000;

/**
 * BEGIN with server-side limits. SET LOCAL ends with the transaction, so it is right on a pooled connection too. A
 * statement our closed socket left waiting ends by itself, and so does a transaction whose drain died during its send.
 */
export const BEGIN_BOUNDED = `BEGIN; SET LOCAL statement_timeout = ${DRAIN_DB_TIMEOUT_MS}; `
  + `SET LOCAL lock_timeout = ${DRAIN_DB_TIMEOUT_MS - 100}; SET LOCAL idle_in_transaction_session_timeout = 15000`;

export class MailLeaseLostError extends Error {
  readonly name = "MailLeaseLostError";
}

/** `connectMs`: what is left for connecting. That time moves the deadline of the statements; without it both share the deadline. */
type Clock = { deadline: number; connectMs?: number };

/** Runs `work` on one bounded connection; a timed-out connection is destroyed, never reused. */
async function onConnection<T>(pool: ClientSource, work: (db: Queryable) => Promise<T>, clock: Clock): Promise<T> {
  const asked = performance.now();
  const client = await acquireClient(pool, clock.connectMs === undefined ? clock.deadline : asked + clock.connectMs);
  if (clock.connectMs !== undefined) {
    const waited = performance.now() - asked;
    clock.connectMs -= waited;
    clock.deadline += waited;
  }
  let failed = true;
  try {
    const result = await work(boundedQueries(client, clock.deadline, () => {}));
    failed = false;
    return result;
  } finally {
    client.release(failed ? true : undefined); // Closing the connection also rolls back an open transaction.
  }
}

export type LeaseTake = { owner: string; takenOver: boolean } | "busy";

/**
 * Take the lease if it is free or expired. `busy`: a live drain holds it. Throws when the answer is unknown, and when
 * something that is not a live drain keeps the row or the table locked: that must never look like a healthy `busy`.
 *
 * YL-092: a step that got no answer in its second is asked again until the deadline, on a new connection. A COMMIT waits for
 * the disk of the database, and on a busy one that took longer: the run gave up and left a lease behind that nobody held.
 * The name of the owner is this run's own for all its tries, so it knows the lease it has taken without hearing of it.
 *
 * YL-110: connecting has 5 s of its own for all tries together, the statements keep their 4 s. When the 5 s are used up the run ends.
 */
export async function takeDrainLease(pool: ClientSource): Promise<LeaseTake> {
  const clock: Clock = { deadline: performance.now() + 4 * DRAIN_DB_TIMEOUT_MS, connectMs: DRAIN_CONNECT_TIMEOUT_MS };
  const run = { owner: randomUUID(), takenOver: false };
  const unanswered = (error: unknown) =>
    error instanceof MailDrainTimeoutError && error.stage !== "connect" && performance.now() < clock.deadline;
  for (;;) {
    try {
      return await tryTake(pool, run, clock);
    } catch (error) {
      if (unanswered(error)) continue;
      if ((error as { code?: unknown } | null)?.code !== "55P03") throw error; // 55P03: locked, by someone else or by our own last try
      try {
        if (await heldByAnother(pool, run.owner, clock)) return "busy";
      } catch (unknown) {
        if (unanswered(unknown)) continue;
        throw unknown;
      }
      // Free, expired or ours, yet locked: most likely it is being taken right now. Look again until the deadline.
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

async function heldByAnother(pool: ClientSource, owner: string, clock: Clock): Promise<boolean> {
  return onConnection(pool, async (db) => {
    await db.query(BEGIN_BOUNDED);
    const { rows } = await db.query<{ live: boolean }>(
      "SELECT coalesce(expires_at > clock_timestamp() AND owner <> $1, false) AS live FROM mail_drain_lease WHERE name = 'mail-drain'", [owner],
    );
    await db.query("COMMIT");
    return rows[0]?.live;
  }, clock);
}

/** `run.takenOver` outlives a try whose answer never came: the next one finds only its own name in the row. */
async function tryTake(pool: ClientSource, run: { owner: string; takenOver: boolean }, clock: Clock): Promise<LeaseTake> {
  return onConnection(pool, async (db) => {
    await db.query(BEGIN_BOUNDED);
    const { rows } = await db.query<{ held: boolean; live: boolean; mine: boolean }>(
      `SELECT owner IS NOT NULL AS held, coalesce(expires_at > clock_timestamp(), false) AS live, coalesce(owner = $1, false) AS mine
         FROM mail_drain_lease WHERE name = 'mail-drain' FOR UPDATE NOWAIT`, [run.owner],
    );
    if (!rows[0]) throw new Error("mail drain lease row is missing");
    const { held, live, mine } = rows[0];
    const busy = live && !mine;
    if (!busy) {
      if (!mine) run.takenOver = held;
      await db.query(
        `UPDATE mail_drain_lease SET owner = $1, acquired_at = clock_timestamp(),
                expires_at = clock_timestamp() + interval '1 millisecond' * $2 WHERE name = 'mail-drain'`,
        [run.owner, DRAIN_LEASE_MS],
      );
    }
    await db.query("COMMIT");
    return busy ? "busy" : run;
  }, clock);
}

/**
 * The fence, in the row's own transaction right before its send: a drain whose lease expired or was taken over throws
 * and sends nothing. A write on purpose: a pooler may answer a plain SELECT from a cache.
 */
export async function renewDrainLease(db: Queryable, owner: string): Promise<void> {
  const { rowCount } = await db.query(
    `UPDATE mail_drain_lease SET expires_at = clock_timestamp() + interval '1 millisecond' * $2
      WHERE name = 'mail-drain' AND owner = $1 AND expires_at > clock_timestamp()`,
    [owner, DRAIN_LEASE_MS],
  );
  if (rowCount !== 1) throw new MailLeaseLostError("mail drain lease lost");
}

/**
 * Only the owner's own lease is released; anything else throws. Asked again when no answer came: a lease that is free by
 * then is the one this run gave back.
 */
export async function releaseDrainLease(pool: ClientSource, owner: string): Promise<void> {
  const deadline = performance.now() + 2 * DRAIN_DB_TIMEOUT_MS;
  for (let unanswered = false; ; unanswered = true) {
    try {
      return await onConnection(pool, async (db) => {
        const { rowCount } = await db.query(
          `UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL
            WHERE name = 'mail-drain' AND owner = $1`,
          [owner],
        );
        if (rowCount === 1) return;
        if (unanswered) {
          const { rows } = await db.query<{ free: boolean }>("SELECT owner IS NULL AS free FROM mail_drain_lease WHERE name = 'mail-drain'");
          if (rows[0]?.free) return;
        }
        throw new MailLeaseLostError("mail drain lease lost");
      }, { deadline });
    } catch (error) {
      if (!(error instanceof MailDrainTimeoutError) || performance.now() >= deadline) throw error;
    }
  }
}
