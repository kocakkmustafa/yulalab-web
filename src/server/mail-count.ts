import { DRAIN_DB_TIMEOUT_MS, type Queryable } from "@/server/mail-budget";

/**
 * How many mails left in each hour, in two numbers (YL-062, table `mail_quota_hours`): a month's count has to outlive the
 * queue rows. No address, no request, no lead. It counts always, also without a quota, and it never decides whether a
 * mail leaves: a count that fails is one fixed log line, and the mail goes.
 */
export type CountedMail = "verification" | "staff";

/** Well inside the time of one statement, so that a slow count ends on the server and not with our connection. */
const COUNT_LIMIT_MS = 300;
const limits = (statementMs: number, lockMs: number) =>
  `SET LOCAL statement_timeout = ${statementMs}; SET LOCAL lock_timeout = ${lockMs}`;
const hourOf = (at: string) => `date_trunc('hour', ${at}, 'UTC')`;

/** In the transaction that sets the send marker, whose time is `now()`. True: it is counted if that transaction commits. */
export async function countMail(db: Queryable, kind: CountedMail): Promise<boolean> {
  try {
    await db.query(`SAVEPOINT mail_count; ${limits(COUNT_LIMIT_MS, COUNT_LIMIT_MS)};
      INSERT INTO mail_quota_hours AS counted (hour, ${kind}) VALUES (${hourOf("now()")}, 1)
          ON CONFLICT (hour) DO UPDATE SET ${kind} = counted.${kind} + 1;
      RELEASE SAVEPOINT mail_count; ${limits(DRAIN_DB_TIMEOUT_MS, DRAIN_DB_TIMEOUT_MS - 100)}`);
    return true;
  } catch {
    await db.query("ROLLBACK TO SAVEPOINT mail_count"); // Its limits go with it. Throws only if the connection is lost.
    console.error("a mail could not be counted for the quota: it is sent, the count of this hour is too low");
    return false;
  }
}

/**
 * One empty row for the running hour, in every run: it says "counted, and nothing left". Without it a site that sends no
 * mail for a while would look as if nobody had counted, and a month limit would be refused (acceptedMailQuota).
 */
export async function keepCounting(db: Queryable): Promise<void> {
  try {
    await db.query(`SAVEPOINT mail_count; ${limits(COUNT_LIMIT_MS, COUNT_LIMIT_MS)};
      INSERT INTO mail_quota_hours (hour) VALUES (${hourOf("now()")}) ON CONFLICT DO NOTHING;
      RELEASE SAVEPOINT mail_count; ${limits(DRAIN_DB_TIMEOUT_MS, DRAIN_DB_TIMEOUT_MS - 100)}`);
  } catch {
    await db.query("ROLLBACK TO SAVEPOINT mail_count"); // The next run writes it. A mail that cannot be counted has its own log line.
  }
}

/**
 * A mail that certainly never left takes no place. After the transaction that recorded that, as a statement of its own:
 * if it fails, the count stays one too high, which is the safe side.
 */
export async function uncountMail(db: Queryable, kind: CountedMail, markedAt: string): Promise<void> {
  try {
    await db.query(
      `UPDATE mail_quota_hours SET ${kind} = ${kind} - 1 WHERE hour = ${hourOf("$1::timestamptz")} AND ${kind} > 0`,
      [markedAt]);
  } catch {
    console.error("a mail that was not sent could not be taken off the quota count: the count of that hour is too high");
  }
}

/** Longer than any month, so the running one and the one before it are whole. The database refuses to delete younger rows. */
export const MAIL_COUNT_RETENTION_HOURS = 62 * 24;

/** For the purge role. Null: the table does not exist (migration 0021), so there is nothing to delete. */
export async function purgeMailCounts(db: Queryable, now: Date): Promise<number | null> {
  const { rows } = await db.query<{ found: boolean }>("SELECT to_regclass('mail_quota_hours') IS NOT NULL AS found");
  if (!rows[0]?.found) return null;
  const deleted = await db.query("DELETE FROM mail_quota_hours WHERE hour <= $1::timestamptz - interval '1 hour' * $2",
    [now, MAIL_COUNT_RETENTION_HOURS]);
  return deleted.rowCount ?? 0;
}
