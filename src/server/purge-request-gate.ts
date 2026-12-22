/**
 * The daily deletion of ended request counts, spent proofs and old day salts (YL-061f), for /api/purge.
 *
 * What is due: a count or a proof 15 minutes after its end, a salt once its UTC day is two days old. The end is read by
 * the EARLIER of the caller's clock and the database's, so one clock that runs ahead deletes nothing early; with the 15
 * minutes the database may be that far ahead of the web servers too. Migration 0018 holds the purge role to the same
 * rule and gives the manual purge_expired() the same numbers.
 *
 * The role may read `expires_at` and `day`, nothing else, so a step is chosen by end time: the oldest STEP_ROWS ends and
 * whatever ended in the same millisecond. Nearly all daily counts of a day end together, at 00:15 UTC, and so go in one
 * step; no form uses those any more. Every step is its own transaction: a form waits for one step at most, and an error
 * later in the run does not bring deleted rows back. A row that a form renews meanwhile has a new end, and
 * PostgreSQL checks the condition again on that version, so it stays. No deadlock with a form: of the rows one request
 * locks only the hourly count can be due, because a daily count ends after its last use (request-gate.ts).
 */
import type { Pool } from "pg";

export const GATE_PURGE_MARGIN_MINUTES = 15;
const STEP_ROWS = 1_000;
/** At least 200,000 rows a run; what is left goes the next day and shows in `remaining`. */
const MAX_STEPS = 200;

const ENDED = `least($1::timestamptz, now()) - interval '${GATE_PURGE_MARGIN_MINUTES} minutes'`;
const DELETE_STEP = `
  DELETE FROM request_gate_buckets
   WHERE expires_at <= (SELECT max(oldest.expires_at)
                          FROM (SELECT expires_at FROM request_gate_buckets
                                 WHERE expires_at <= ${ENDED} ORDER BY expires_at LIMIT $2) AS oldest)`;
const DELETE_SALTS = "DELETE FROM request_gate_salts WHERE day < (least($1::timestamptz, now()) AT TIME ZONE 'UTC')::date - 1";
/**
 * Yesterday's run should have taken these: due for more than 24 hours and 15 minutes. Not more, because daily counts fall
 * due at 00:30 UTC, half an hour before the run. A run that starts over 15 minutes late can so raise a false alarm.
 */
const COUNT_OVERDUE = `
  SELECT ((SELECT count(expires_at) FROM request_gate_buckets WHERE expires_at <= ${ENDED} - interval '24 hours 15 minutes')
        + (SELECT count(day) FROM request_gate_salts
            WHERE day < ((least($1::timestamptz, now()) - interval '24 hours 15 minutes') AT TIME ZONE 'UTC')::date - 1))::int AS n`;
const COUNT_ALL = "SELECT count(expires_at)::int AS n FROM request_gate_buckets";

/** Numbers of rows only: no key, scope or time of a single row. */
export type GatePurgeResult = {
  /** Counts and proofs deleted by this run. */
  deleted: number;
  salts: number;
  /** Rows found that an earlier daily run should have deleted: above zero means that a run was missed. */
  overdue: number;
  /** Rows left after the run, running counts included. */
  remaining: number;
};

export async function purgeRequestGate(
  pool: Pick<Pool, "connect">,
  now: Date,
  { stepRows = STEP_ROWS, maxSteps = MAX_STEPS }: { stepRows?: number; maxSteps?: number } = {},
): Promise<GatePurgeResult> {
  const db = await pool.connect();
  let poisoned = false;
  const count = async (sql: string, values: unknown[]) => (await db.query<{ n: number }>(sql, values)).rows[0].n;
  /** One transaction under the lock that every purge takes first, so two purges never work side by side. */
  const step = async (sql: string, values: unknown[]): Promise<number> => {
    await db.query("BEGIN; SET LOCAL lock_timeout = '5s'; SELECT pg_advisory_xact_lock(hashtextextended('yulalab:purge-data-requests', 0))");
    const result = await db.query(sql, values);
    await db.query("COMMIT");
    return result.rowCount ?? 0;
  };
  try {
    const overdue = await count(COUNT_OVERDUE, [now]);
    let deleted = 0;
    for (let i = 0; i < maxSteps; i += 1) {
      const rows = await step(DELETE_STEP, [now, stepRows]);
      deleted += rows;
      if (rows === 0) break; // not "fewer than a step": a form may have renewed one of the rows meanwhile
    }
    const salts = await step(DELETE_SALTS, [now]);
    return { deleted, salts, overdue, remaining: await count(COUNT_ALL, []) };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => { poisoned = true; });
    throw error;
  } finally {
    db.release(poisoned ? true : undefined);
  }
}
