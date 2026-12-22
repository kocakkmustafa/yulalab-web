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
