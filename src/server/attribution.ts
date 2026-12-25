import type { Pool } from "pg";
import type { EventPayload } from "@/lib/analytics/events";
import { COUNT_TIME_ZONE, RAW_RETENTION_DAYS, rotatingSessionHash, purgeAtFor, startOfCountDay } from "@/lib/analytics/session-hash";

export type RecordOptions = {
  /** Injected so tests can pin a day boundary instead of racing midnight. */
  now: Date;
  secret: string;
};

/**
 * Writes one validated event.
 *
 * The payload is already validated by parseEventPayload() before it gets
 * here, and the schema validates it again. That duplication is deliberate:
 * the application check gives the caller a useful 400, the database check
 * makes the rule true for every writer, including ones that do not exist
 * yet.
 *
 * Note what is NOT written: no IP address, no user agent, no raw session
 * token, no time of day. The roadmap forbids retaining the first two, and the third only
 * ever exists in memory long enough to be hashed.
 *
 * False: the day has no room left (trigger of migration 0027), so the database left the row out without an error.
 */
export async function recordAttribution(
  pool: Pool,
  payload: EventPayload,
  { now, secret }: RecordOptions,
): Promise<boolean> {
  const sessionHash = rotatingSessionHash(payload.session, now, secret);
  const day = startOfCountDay(now);

  const { rowCount } = await pool.query(
    `INSERT INTO attributions (
       event_version, session_id_hash, event_name, product_slug, locale,
       source, medium, campaign, content,
       page_path, target_url, target_category,
       created_at, purge_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      payload.v,
      sessionHash,
      payload.event,
      payload.product ?? null,
      payload.locale,
      payload.source ?? null,
      payload.medium ?? null,
      payload.campaign ?? null,
      payload.content ?? null,
      payload.page,
      payload.target ?? null,
      payload.targetCategory ?? null,
      day,
      purgeAtFor(day),
    ],
  );
  return rowCount !== 0;
}

export type VisitLine = {
  /** Calendar day in Istanbul, YYYY-MM-DD. */
  day: string;
  /** null: all events of the day together. */
  event: string | null;
  product: string | null;
  /** Browser tabs that did this on this day, each counted once. Not persons. */
  visits: number;
  /** Stored messages. More than `visits` when a tab did it again or a message arrived twice. */
  messages: number;
};

/**
 * YL-079: the totals, one line per day and one per day, event and product. Reads only.
 * The report itself calls `visit_totals()` in the database (migration 0024). This is the same reading at any moment, for a login that
 * sees the whole table: the tests use it, and tests/visit-totals-db.test.ts holds the two together.
 *
 * - A visit is one session value on one day, so a message that arrives twice, a second click or a reload changes
 *   nothing. The value is made for the same Istanbul day that is counted here (session-hash.ts).
 * - The first day is the oldest one of which nothing can have been deleted yet; the running day is not over.
 * - `row_security = off` does not lift a right. It makes PostgreSQL refuse with 42501 where the login would see only
 *   a part of the rows, or none, and a wrong 0 would look like a quiet day.
 */
export async function readVisits(pool: Pool, now: Date): Promise<VisitLine[]> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL row_security = off");
    const { rows } = await client.query<VisitLine>(
      `SELECT day::text, event_name AS event, product_slug AS product,
              count(DISTINCT session_id_hash)::int AS visits, count(*)::int AS messages
         FROM (SELECT (created_at AT TIME ZONE $2)::date AS day, event_name, product_slug, session_id_hash
                 FROM attributions
                WHERE created_at >= (($1::timestamptz AT TIME ZONE $2)::date - $3::int)::timestamp AT TIME ZONE $2
                  AND created_at <= $1) AS counted
        GROUP BY GROUPING SETS ((day), (day, event_name, product_slug))
        ORDER BY day, grouping(event_name) DESC, event_name, product_slug NULLS FIRST`,
      [now, COUNT_TIME_ZONE, RAW_RETENTION_DAYS - 1],
    );
    await client.query("COMMIT");
    return rows;
  } catch (error) {
    broken = error as Error;
    throw error;
  } finally {
    // After an error the connection is closed, not handed back with an open transaction.
    client.release(broken);
  }
}

/**
 * Deletes raw rows past their 30-day retention. Returns the number removed
 * so a scheduled run can be observed rather than assumed — a purge job that
 * silently does nothing looks identical to one that works.
 */
export async function purgeExpiredAttributions(pool: Pool, now: Date): Promise<number> {
  const result = await pool.query("DELETE FROM attributions WHERE purge_at <= $1", [now]);
  return result.rowCount ?? 0;
}
