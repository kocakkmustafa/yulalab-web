import type { Queryable as QuotaQueries } from "@/server/mail-budget";
import {
  type ActiveMailQuota, activeMailQuota, logRefusedMonth, type MailQuota, type QuotaPeriod, readMailQuota,
} from "@/server/mail-quota";
import { type Asking, together } from "@/server/together";

// Daily mail budgets and storage ceilings (WEB-059 P4 / P4b). Admission
// budgets, not a drain batch or delivery guarantee: the scheduler must drain
// often enough before intake is activated.
//
// TWO SEPARATE BUCKETS, so lead traffic can never starve data requests:
//
//  - MAIL_RUN_LIMIT 100 mails per rolling 24 h in total: the ceiling the mail
//    provider plan and a human inbox can honestly absorb.
//  - LEAD bucket, LEAD_MAIL_LIMIT 40: LEAD_INSTANT_LIMIT 39 instant notes to our
//    own inbox plus LEAD_DIGEST_RESERVE 1 summary mail. A lead is NEVER refused
//    because this bucket is full: it is stored, its note is DEFERRED and goes out
//    in the summary (at most one every 24 h; see mail.ts).
//  - DATA-REQUEST bucket, DATA_REQUEST_MAIL_LIMIT 60 (= 100 - 40): the
//    verification mails of data requests, a legal right. Nothing a lead does
//    can spend it, and its mails are sent before any lead note or summary.
//    A request is NEVER dropped because this bucket is full (WEB-059 P4b
//    decision): the answer stays 202, the request is stored and its
//    verification mail is DEFERRED until a place frees up (a rolling 24 h
//    count of delivered ones, enforced by the drain), and the lead summary
//    names "ertelenmiş veri talebi: n". The deferred queue is bounded
//    (DATA_REQUEST_DEFERRED_QUEUE_CAP 60 = about a day of sending): past it,
//    and at the storage ceiling, the request is refused (429 + contact),
//    because a 202 must only go to a request whose mail leaves in reasonable
//    time. Capacity does not depend on the address, and a repeated form takes a
//    place like a new one (YL-092), so a refusal is the same for everyone and
//    tells nobody whether an address is known. Every deferral and refusal raises an alert row
//    (raiseAlert) so the warning mail goes out without any deferred lead.
//  - Per-address sub-quotas live in request-gate.ts GATE_RULES (5 leads/day per
//    address = 12.5 % of the 40-mail lead bucket).
//
// STORAGE CEILING, because with notes deferred the mail budget no longer
// limits how many leads are stored:
//  - LEAD_DAILY_ROW_CAP 120 leads per rolling 24 h. Reason: a lead is at most
//    name 120 + e-mail 254 + company 160 + message 4000 characters, about
//    4.5 KB of text in the common single-byte case (up to ~18 KB in the
//    worst multi-byte case) plus ~1.5 KB of consent, outbox and index rows, so
//    ~6 KB. Leads are kept 180 days: 120/day * 180 d * 6 KB ~ 130 MB, a
//    quarter of a 500 MB free database (432 MB even at the multi-byte worst
//    case, still inside it). It is three times the instant-note budget and
//    far above a real day for this site. Past it: 429 + the contact address.
//  - DATA_REQUEST_DAILY_ROW_CAP 300 requests per rolling 24 h (five times the
//    mail bucket; ~1 KB each, kept 30 days: 300 * 30 * 1 KB ~ 9 MB, noise in
//    a 500 MB database). Past it: 429 + the contact address (never 202 for
//    a request that is not stored: a legal request must not be dropped
//    silently); the route logs a fixed line and the lead summary carries a
//    UYARI. Also capped by the hourly global limit in data-requests.ts
//    (same 429); the request body is capped at 2 KB (route) and the lead
//    body at 16 KB.
export const MAIL_RUN_LIMIT = 100;
export const LEAD_MAIL_LIMIT = 40;
export const LEAD_DIGEST_RESERVE = 1;
export const LEAD_INSTANT_LIMIT = LEAD_MAIL_LIMIT - LEAD_DIGEST_RESERVE;
export const DATA_REQUEST_MAIL_LIMIT = MAIL_RUN_LIMIT - LEAD_MAIL_LIMIT;
export const MAIL_JOBS_PER_LEAD = 1;
export const MAIL_JOBS_PER_DATA_REQUEST = 1;
export const LEAD_DAILY_ROW_CAP = 120;
export const DATA_REQUEST_DAILY_ROW_CAP = 300;
export const MAIL_ADMISSION_WINDOW_HOURS = 24;

/** Payload key marking a lead whose instant note was deferred to the summary. */
export const DEFERRED_PAYLOAD_KEY = "deferred";

/**
 * Delivery attempts a row gets before the drain stops trying (mail.ts
 * MAX_ATTEMPTS). Lives here because admission must count only rows that can
 * still be sent: a row that exhausted its attempts is dead, will never leave
 * the queue and must not hold a place in the quota or the deferred queue for
 * its 30-day life (WEB-059 P4b review N-1).
 */
export const OUTBOX_MAX_ATTEMPTS = 5;

/** Payload key of the alert row (see raiseAlert): a reason to send the summary, not a lead. */
export const ALERT_PAYLOAD_KEY = "alert";

/**
 * At most this many data requests may wait for their verification mail. 60 is
 * one day of the 60/day send rate, so a request that gets a 202 waits about a
 * day at the worst, not up to its 30-day queue life.
 */
export const DATA_REQUEST_DEFERRED_QUEUE_CAP = 60;

/** Payload key marking a data request whose verification mail waits for a free place. */
export const DEFERRED_REQUEST_PAYLOAD_KEY = "requestDeferred";

/**
 * Payload key of a queue row without a request behind it (YL-092): a data request was sent again while the first one is
 * open. No second request is stored and nobody gets a second mail, but the form takes its place wherever a new request
 * takes one: in the counts of the hour and the day, among the waiting mails, in the mail run and in the quota. So what
 * is left for the next form does not depend on the address. The row says that a form came and when, and nothing else.
 */
export const REPEATED_REQUEST_PAYLOAD_KEY = "repeated";

/** SQL: the data requests taken since then, sent again ones included. `since` compares created_at, e.g. `> now()`. */
export function takenRequests(since: string): string {
  return `((SELECT count(*) FROM data_requests WHERE created_at ${since})
        + (SELECT count(*) FROM event_outbox WHERE event_type = 'data_request_verification'
              AND payload_json->>'${REPEATED_REQUEST_PAYLOAD_KEY}' = 'true' AND created_at ${since}))::int`;
}

/** A hard storage ceiling was reached; the caller answers 429 with the contact address. */
export class StorageCapExceededError extends Error {
  readonly kind: "lead";
  constructor(kind: "lead") {
    super(`${kind} daily storage ceiling reached`);
    this.name = "StorageCapExceededError";
    this.kind = kind;
  }
}

type Queryable = Asking;

/**
 * Not a held row (a send with an unknown outcome, YL-061c2), which waits for an operator, not for a mail place. Read
 * through to_jsonb so that the forms do not depend on migration 0015: without the column every row passes.
 */
const NOT_HELD = "to_jsonb(event_outbox)->>'send_started_at' IS NULL";

/** Acquire inside BEGIN, before duplicates or budgets, and hold to COMMIT. */
export async function lockMailAdmission(db: Queryable): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    "yulalab:mail-admission:global",
  ]);
}

/**
 * What may leave now under a configured quota (YL-062, docs/operations/mail-quotas.md). Verification mails may use the
 * own share except the summary's places (it carries the warnings); staff mail only LEAD_MAIL_LIMIT / MAIL_RUN_LIMIT of it.
 */
export type MailKind = "verification" | "note" | "summary";
export type MailRoom = {
  /** When a mail of this kind may leave, with `ahead` others of its kind before it: null is now, a date is the earliest. */
  freeAt(kind: MailKind, ahead?: number): Date | null;
  /** Queued verification mails (outbox ids) whose address has had its mails of the day. */
  recipientFull: string[];
};

/**
 * Take before readMailRoom in the transaction that commits the send marker, and hold it to that COMMIT: the marker is
 * what the next reader counts, so the last free place goes to one sender only.
 */
export async function lockMailQuota(db: QuotaQueries): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["yulalab:mail-quota:global"]);
}

/** When the provider got it, or may have got it. A clear refusal clears the marker, so it takes no place. */
const LEFT_AT = "coalesce(o.delivered_at, o.send_started_at)";
/** Every mail the queue still knows to have left. One summary covers many rows, all stamped in one statement: rows with the same time are one mail. */
const LEFT_MAILS = `
       SELECT ${LEFT_AT} AS left_at, greatest(o.attempts, 1) AS n, false AS staff, false AS summary FROM event_outbox AS o
        WHERE o.event_type = 'data_request_verification' AND ${LEFT_AT} IS NOT NULL
       UNION ALL
       SELECT ${LEFT_AT}, 1, true, false FROM event_outbox AS o
        WHERE o.event_type IN ('lead_internal_route', 'data_request_staff_notice') AND ${LEFT_AT} IS NOT NULL
          AND o.payload_json->>'${DEFERRED_PAYLOAD_KEY}' IS DISTINCT FROM 'true'
       UNION ALL
       SELECT DISTINCT ${LEFT_AT}, 1, true, true FROM event_outbox AS o
        WHERE o.event_type = 'lead_internal_route' AND ${LEFT_AT} IS NOT NULL
          AND o.payload_json->>'${DEFERRED_PAYLOAD_KEY}' = 'true'`;

/**
 * Only while the notes about data requests (YL-063) are switched on. They share the staff part of the day with the single
 * lead notes, so the day still ends at MAIL_RUN_LIMIT; lead notes are counted at intake, these can only be counted here.
 * In the claim, for a row of any type; the summary keeps its own place.
 */
export const STAFF_HAS_ROOM = `(event_type = 'data_request_verification'
  OR (SELECT count(*) FROM event_outbox AS o
       WHERE o.event_type IN ('lead_internal_route', 'data_request_staff_notice')
         AND o.payload_json->>'${DEFERRED_PAYLOAD_KEY}' IS DISTINCT FROM 'true'
         AND ${LEFT_AT} > now() - interval '${MAIL_ADMISSION_WINDOW_HOURS} hours') < ${LEAD_INSTANT_LIMIT})`;

/** Mails that may leave in a period: of any kind together (`all`), and of staff mail (`staff`). A sent summary frees its place. */
function quotaLimits(kind: MailKind, period: QuotaPeriod, own: number, summaries = 0): { all: number; staff: number } {
  const staff = Math.floor((own * LEAD_MAIL_LIMIT) / MAIL_RUN_LIMIT);
  if (kind === "summary") return { all: own, staff };
  // At most one summary a day, so a month keeps 31 places for them; never more than half of the staff part.
  const places = Math.min(period === "month" ? 31 : LEAD_DIGEST_RESERVE, Math.floor(staff / 2));
  const reserve = Math.max(0, places - summaries);
  // An hour passes soon enough: verification mails may fill it.
  if (kind === "verification") return { all: period === "hour" ? own : own - reserve, staff: Infinity };
  return { all: own - reserve, staff: staff - reserve };
}
const perPeriod = (kind: MailKind, period: QuotaPeriod, own: number) => {
  const { all, staff } = quotaLimits(kind, period, own);
  return Math.min(all, staff);
};
/** The shortest a period can be: a wait over several months is given as the earliest date. */
const PERIOD_MS = { hour: 3_600_000, day: 86_400_000, month: 28 * 86_400_000 };

/** Is the hourly count of migration 0021 there? Asked first: one statement cannot name a table that may be missing. */
async function hasHourlyCount(db: QuotaQueries): Promise<boolean> {
  const { rows } = await db.query<{ found: boolean }>("SELECT to_regclass('mail_quota_hours') IS NOT NULL AS found");
  return rows[0]?.found === true;
}

/**
 * The quota to enforce, or null for "as without a quota". A month limit is accepted only if the running month is counted
 * from its first day: the count is older than the month, or a starting figure for it (or an earlier month) was entered.
 * Otherwise the month would look free although it is not: the whole configuration is refused, with the reason in the log.
 */
export async function acceptedMailQuota(db: QuotaQueries, at: Date | null = null, hourly?: boolean): Promise<ActiveMailQuota | null> {
  const quota = activeMailQuota();
  if (!quota || quota.own.month === "unknown") return quota;
  if (!(hourly ?? await hasHourlyCount(db))) {
    logRefusedMonth("no table");
    return null;
  }
  const { rows } = await db.query<{ month: string; whole: boolean }>(
    `SELECT to_char(starts, 'YYYY-MM') AS month,
            EXISTS (SELECT 1 FROM mail_quota_hours WHERE hour < starts AT TIME ZONE $2) AS whole
       FROM (SELECT date_trunc('month', coalesce($1::timestamptz, now()) AT TIME ZONE $2) AS starts) AS running`,
    [at, quota.timeZone],
  );
  if (!rows[0]) throw new Error("mail quota counts are unavailable");
  if (rows[0].whole || (quota.monthStart && quota.monthStart.month <= rows[0].month)) return quota;
  logRefusedMonth("not a whole month");
  return null;
}

/** `refused`: a month limit without a whole counted month (acceptedMailQuota). */
export type MailQuotaState = MailQuota["state"] | "refused";

/** For a sender, inside its claiming transaction: takes the quota's lock if there is a quota. `room` null: none applies. */
export async function openMailRoom(db: QuotaQueries): Promise<{ state: MailQuotaState; room: MailRoom | null }> {
  const { state } = readMailQuota();
  if (!activeMailQuota()) return { state, room: null };
  await lockMailQuota(db);
  const quota = await acceptedMailQuota(db);
  return quota ? { state, room: await readMailRoom(db, quota) } : { state: "refused", room: null };
}

/**
 * `at`: the database's now() unless given. Needs migration 0015. Counted twice, and the larger number is used: the queue
 * rows live 30 days only, and the hourly count can miss a mail (mail-count.ts) or not exist yet.
 */
export async function readMailRoom(db: QuotaQueries, quota: ActiveMailQuota, at: Date | null = null): Promise<MailRoom> {
  const { day, freeAt } = await readPeriods(db, quota, at);
  const recipients = quota.recipientDay === "unknown" ? [] : (await db.query<{ id: string }>(
    `WITH had AS (
       SELECT lower(btrim(r.email)) AS address FROM event_outbox AS o JOIN data_requests AS r ON r.id = o.aggregate_id
        WHERE o.event_type = 'data_request_verification' AND ${LEFT_AT} >= $1
        GROUP BY 1 HAVING sum(greatest(o.attempts, 1)) >= $2
     )
     SELECT o.id FROM event_outbox AS o JOIN data_requests AS r ON r.id = o.aggregate_id
      WHERE o.event_type = 'data_request_verification' AND o.delivered_at IS NULL
        AND lower(btrim(r.email)) IN (SELECT address FROM had)`,
    [day, quota.recipientDay],
  )).rows;
  return { recipientFull: recipients.map((row) => row.id), freeAt };
}

/** The part of readMailRoom that a form needs: one question, if `hourly` (hasHourlyCount) is known already. `day`: when the running one began. */
async function readPeriods(
  db: QuotaQueries, quota: ActiveMailQuota, at: Date | null, hourly?: boolean,
): Promise<{ day: Date; freeAt: MailRoom["freeAt"] }> {
  const counted = (hourly ?? await hasHourlyCount(db))
    ? `SELECT period, sum(verification + staff) AS used, sum(staff) AS staff
         FROM periods JOIN mail_quota_hours ON hour >= starts GROUP BY period`
    : "SELECT NULL::text AS period, 0 AS used, 0 AS staff WHERE false";
  const { rows } = await db.query<{
    period: QuotaPeriod; month: string; starts: Date; ends: Date; used: number; staff: number; summaries: number;
  }>(
    `WITH periods AS (
       SELECT period, to_char(wall, 'YYYY-MM') AS month, date_trunc(period, wall) AT TIME ZONE $2 AS starts,
              (date_trunc(period, wall) + ('1 ' || period)::interval) AT TIME ZONE $2 AS ends
         FROM (SELECT coalesce($1::timestamptz, now()) AT TIME ZONE $2 AS wall) AS clock,
              unnest(ARRAY['hour', 'day', 'month']) AS period
     ), mails AS (${LEFT_MAILS}
     ), queued AS (
       SELECT period, coalesce(sum(n), 0) AS used, coalesce(sum(n) FILTER (WHERE staff), 0) AS staff,
              count(*) FILTER (WHERE summary) AS summaries
         FROM periods LEFT JOIN mails ON left_at >= starts GROUP BY period
     ), counted AS (${counted})
     SELECT period, month, starts, ends, greatest(queued.used, counted.used)::int AS used,
            greatest(queued.staff, counted.staff)::int AS staff, queued.summaries::int AS summaries
       FROM periods JOIN queued USING (period) LEFT JOIN counted USING (period)`,
    [at, quota.timeZone],
  );
  for (const row of rows) {
    if (row.period === "month" && row.month === quota.monthStart?.month) row.used += quota.monthStart.used;
  }
  const day = rows.find((row) => row.period === "day");
  // No reading means no room: never guess it from silence.
  if (rows.length !== 3 || !day) throw new Error("mail quota counts are unavailable");
  return {
    day: day.starts,
    freeAt(kind, ahead = 0) {
      const waits = rows.flatMap(({ period, ends, used, staff, summaries }) => {
        const own = quota.own[period];
        if (own === "unknown") return [];
        const limit = quotaLimits(kind, period, own, summaries);
        const over = ahead + 1 - Math.max(0, Math.min(limit.all - used, limit.staff - staff));
        // What does not fit into the next period either waits for the one after it.
        return over > 0 ? [ends.getTime() + (Math.ceil(over / perPeriod(kind, period, own)) - 1) * PERIOD_MS[period]] : [];
      });
      return waits.length ? new Date(Math.max(...waits)) : null;
    },
  };
}

/** A queue row lives 30 days: no hold is older. */
const LONGEST_HOLD = "interval '30 days'";

/** A mail the quota holds back now. */
export type HeldMail = { id: string; kind: MailKind; createdAt: Date };

/**
 * Has the quota itself held one of these mails for more than `hours`? The age of a mail does not say so: it may have waited
 * for the provider, or for a run. So the hours since it was queued are looked at one by one, and one counts only if by its
 * end a limit that applies to the mail was used up. Read from what left, as readMailRoom does, with today's limits.
 */
export async function quotaHeldLongerThan(db: QuotaQueries, held: readonly HeldMail[], hours: number): Promise<boolean> {
  const quota = held.length ? await acceptedMailQuota(db) : null;
  if (!quota) return false;
  const counted = (await hasHourlyCount(db))
    ? "SELECT hour, (verification + staff)::int AS used, staff::int AS staff FROM mail_quota_hours"
    : "SELECT NULL::timestamptz AS hour, 0 AS used, 0 AS staff WHERE false";
  const since = new Date(Math.min(...held.map((mail) => mail.createdAt.getTime())));
  // From the first of the month in which the oldest was queued: a month is used up by all mails since then.
  const { rows } = await db.query<{
    hour: Date; in_reach: boolean; hour_key: string; day_key: string; month_key: string;
    used: number; staff: number; summaries: number; counted: number; counted_staff: number;
  }>(
    `WITH hours AS (
       SELECT generate_series(
         date_trunc('hour', date_trunc('month', greatest($1::timestamptz, now() - ${LONGEST_HOLD}) AT TIME ZONE $2) AT TIME ZONE $2, 'UTC'),
         now(), interval '1 hour') AS hour
     ), mails AS (${LEFT_MAILS}
     ), queued AS (
       SELECT date_trunc('hour', left_at, 'UTC') AS hour, sum(n)::int AS used, coalesce(sum(n) FILTER (WHERE staff), 0)::int AS staff,
              count(*) FILTER (WHERE summary)::int AS summaries
         FROM mails GROUP BY 1
     ), counted AS (${counted})
     SELECT hour, hour > now() - ${LONGEST_HOLD} AS in_reach, to_char(hour AT TIME ZONE $2, 'YYYY-MM-DD HH24') AS hour_key,
            to_char(hour AT TIME ZONE $2, 'YYYY-MM-DD') AS day_key, to_char(hour AT TIME ZONE $2, 'YYYY-MM') AS month_key,
            coalesce(queued.used, 0) AS used, coalesce(queued.staff, 0) AS staff, coalesce(queued.summaries, 0) AS summaries,
            coalesce(counted.used, 0) AS counted, coalesce(counted.staff, 0) AS counted_staff
       FROM hours LEFT JOIN queued USING (hour) LEFT JOIN counted USING (hour) ORDER BY hour`,
    [since, quota.timeZone],
  );
  const running = { hour: { key: "", q: [0, 0, 0], c: [0, 0] }, day: { key: "", q: [0, 0, 0], c: [0, 0] }, month: { key: "", q: [0, 0, 0], c: [0, 0] } };
  const full = rows.map((row) => {
    const kinds = new Set<MailKind>();
    for (const period of ["hour", "day", "month"] as const) {
      const key = row[`${period}_key`];
      if (running[period].key !== key) running[period] = { key, q: [0, 0, 0], c: [0, 0] };
      const { q, c } = running[period];
      q[0] += row.used; q[1] += row.staff; q[2] += row.summaries;
      c[0] += row.counted; c[1] += row.counted_staff;
      const own = quota.own[period];
      if (own === "unknown") continue;
      const before = period === "month" && quota.monthStart?.month === key ? quota.monthStart.used : 0;
      for (const kind of ["verification", "note", "summary"] as const) {
        const limit = quotaLimits(kind, period, own, q[2]);
        if (Math.max(q[0], c[0]) + before >= limit.all || Math.max(q[1], c[1]) >= limit.staff) kinds.add(kind);
      }
    }
    return { at: row.hour.getTime(), day: row.day_key, inReach: row.in_reach, kinds };
  });

  // The same for each address: when it had its mails of a day.
  const single = held.filter((mail) => mail.kind === "verification").map((mail) => mail.id);
  const addressFull = new Map<string, Map<string, number>>();
  if (single.length && quota.recipientDay !== "unknown") {
    const reached = await db.query<{ id: string; day: string; since: Date }>(
      `WITH mails AS (
         SELECT lower(btrim(r.email)) AS address, ${LEFT_AT} AS left_at, greatest(o.attempts, 1) AS n
           FROM event_outbox AS o JOIN data_requests AS r ON r.id = o.aggregate_id
          WHERE o.event_type = 'data_request_verification' AND ${LEFT_AT} IS NOT NULL
       ), used AS (
         SELECT address, left_at, to_char(left_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
                sum(n) OVER (PARTITION BY address, date_trunc('day', left_at AT TIME ZONE $2) ORDER BY left_at) AS so_far
           FROM mails
       )
       SELECT o.id, used.day, date_trunc('hour', min(used.left_at), 'UTC') AS since
         FROM event_outbox AS o JOIN data_requests AS r ON r.id = o.aggregate_id JOIN used ON used.address = lower(btrim(r.email))
        WHERE o.id = ANY($1::uuid[]) AND used.so_far >= $3 GROUP BY o.id, used.day`,
      [single, quota.timeZone, quota.recipientDay],
    );
    for (const { id, day, since: at } of reached.rows) {
      addressFull.set(id, (addressFull.get(id) ?? new Map<string, number>()).set(day, at.getTime()));
    }
  }
  return held.some((mail) => full.filter(({ at, day, inReach, kinds }) =>
    inReach && at + 3_600_000 > mail.createdAt.getTime()
      && (kinds.has(mail.kind) || at >= (addressFull.get(mail.id)?.get(day) ?? Infinity))).length > hours);
}

/** The fixed daily budget, or the quota's own if that is smaller. */
function dayBudget(quota: ActiveMailQuota | null, kind: MailKind, fixed: number): number {
  const own = quota?.own.day ?? "unknown";
  return own === "unknown" ? fixed : Math.min(fixed, perPeriod(kind, "day", own));
}

/** Longer than a new mail may wait for the quota, e.g. a month that is used up. */
function quotaWaitTooLong(room: Pick<MailRoom, "freeAt"> | null, kind: MailKind, ahead: number, now: Date): boolean {
  const freeAt = room && room.freeAt(kind, ahead);
  return Boolean(freeAt && freeAt.getTime() - now.getTime() > MAIL_ADMISSION_WINDOW_HOURS * 3_600_000);
}

/** For a form under a quota: is the hourly count there? Null without a quota. Asked before the lock, the answer does not need it. */
export async function quotaTables(db: Queryable): Promise<boolean | null> {
  return activeMailQuota() ? hasHourlyCount(db) : null;
}

/** `hourly`: what quotaTables said, if it was asked. `raise`: how an alert is raised, if not right away. */
type Admitting = { hourly?: boolean | null; raise?: () => Promise<void> };

/** One question about the counts and, under a quota, two about the quota: in one trip, all under the caller's lock. */
async function readUsage<T>(
  db: Queryable, now: Date, hourly: boolean | null | undefined, counts: () => Promise<{ rows: T[] }>,
): Promise<{ usage: T | undefined; quota: ActiveMailQuota | null; room: Pick<MailRoom, "freeAt"> | null }> {
  const active = activeMailQuota();
  if (!active) return { usage: (await counts()).rows[0], quota: null, room: null };
  const known = hourly ?? await hasHourlyCount(db);
  const refused = !known && active.own.month !== "unknown"; // acceptedMailQuota says so without a question.
  const [{ rows }, quota, room] = await together(db, [
    counts, () => acceptedMailQuota(db, now, known), () => refused ? null : readPeriods(db, active, now, known),
  ]);
  return { usage: rows[0], quota, room: quota && room };
}

export type LeadAdmission = "instant" | "deferred";

/**
 * Decides how a NEW lead is handled; the caller holds the shared lock and has
 * ruled out a retry. Never refuses for the mail budget: a full bucket means
 * "store it, send the note later". Refuses only at the storage ceiling.
 */
export async function admitLead(
  db: Queryable, now: Date, { hourly, raise = () => raiseAlert(db, now) }: Admitting = {},
): Promise<LeadAdmission> {
  const { usage, quota, room } = await readUsage(db, now, hourly, () => db.query<{
    leads_window: number;
    instant_window: number;
    pending_instant: number;
  }>(
    `SELECT
       (SELECT count(*) FROM leads
         WHERE created_at > $1::timestamptz - interval '1 hour' * $2)::int AS leads_window,
       count(*) FILTER (
         WHERE event_type = 'lead_internal_route'
           AND payload_json->>'${DEFERRED_PAYLOAD_KEY}' IS DISTINCT FROM 'true'
           AND created_at > $1::timestamptz - interval '1 hour' * $2)::int AS instant_window,
       count(*) FILTER (
         WHERE event_type = 'lead_internal_route'
           AND delivered_at IS NULL
           AND attempts < $3
           AND payload_json->>'${DEFERRED_PAYLOAD_KEY}' IS DISTINCT FROM 'true')::int AS pending_instant
     FROM event_outbox`,
    [now, MAIL_ADMISSION_WINDOW_HOURS, OUTBOX_MAX_ATTEMPTS],
  ));
  // No reading means no admission: never guess "room" from silence.
  if (!usage) throw new Error("lead admission counts are unavailable");
  // Source rows survive delivery and orphan-queue cleanup, so the storage
  // ceiling counts the leads themselves.
  if (usage.leads_window + 1 > LEAD_DAILY_ROW_CAP) {
    // The caller commits this alert before refusing (leads.ts), so the warning
    // mail goes out even though no lead was stored.
    await raise();
    throw new StorageCapExceededError("lead");
  }
  const cost = MAIL_JOBS_PER_LEAD;
  const limit = dayBudget(quota, "note", LEAD_INSTANT_LIMIT);
  return usage.instant_window + cost <= limit &&
    usage.pending_instant + cost <= limit &&
    !quotaWaitTooLong(room, "note", usage.pending_instant, now)
    ? "instant"
    : "deferred";
}

/**
 * Raises ONE "alert" row (at most one unsent at a time) so the warning mail
 * goes out even when no lead was deferred (WEB-059 P4b security review O-1).
 *
 * The mail role cannot INSERT into the outbox (migration 0004), so the alert
 * is written here, by the intake side, under the shared lock. It is a
 * `lead_internal_route` row marked `deferred` + `alert`: the summary mail
 * (mail.ts) already owns the "at most one per 24 h" interval and the warning
 * text, treats the row as a reason to send, and stamps it delivered. It has no
 * lead behind it, so every lead-facing query excludes it (see ALERT_PAYLOAD_KEY
 * uses in mail.ts) and it never counts toward a lead bucket (it is `deferred`).
 */
export async function raiseAlert(db: Queryable, now: Date): Promise<void> {
  await db.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
     SELECT 'lead_internal_route', gen_random_uuid(), $2::jsonb, $1
      WHERE NOT EXISTS (
        SELECT 1 FROM event_outbox
         WHERE event_type = 'lead_internal_route' AND delivered_at IS NULL
           AND attempts < $3 AND ${NOT_HELD}
           AND payload_json->>'${ALERT_PAYLOAD_KEY}' = 'true')`,
    // A dead alert (attempts exhausted) or a held one must not block the next one for its
    // whole 30-day life (review N-3): only a still-sendable one counts.
    [now, JSON.stringify({ [DEFERRED_PAYLOAD_KEY]: true, [ALERT_PAYLOAD_KEY]: true }), OUTBOX_MAX_ATTEMPTS],
  );
}

/** `quota_full`: refused as well, but for the mail provider's quota, which can last longer than an hour or a day. */
export type DataRequestAdmission = "instant" | "deferred" | "refused" | "quota_full";

/**
 * Decides how a data request is handled; the caller holds the shared
 * transaction lock. Does not look at the address, so a refusal is the same
 * answer for everyone (review O-2); a repeated form counts like a new one, so
 * it leaves the same room behind as well (YL-092).
 *
 * A full mail bucket never loses the request: it is stored and its
 * verification mail is DEFERRED (`requestDeferred` in the outbox payload); the
 * drain sends it as soon as a place frees up, before any lead note.
 *
 * The deferred queue is BOUNDED (DATA_REQUEST_DEFERRED_QUEUE_CAP, about one
 * day of the 60/day send rate): past it, and past the storage ceiling, the
 * result is "refused" (the caller answers 429 + the contact address), because a
 * 202 must only be given to a request whose mail will go out in reasonable
 * time, not to one that would wait out its 30-day queue life (review Y-1).
 * Deferral and refusal both raise an alert row so the warning mail goes out.
 *
 * "Deferred" also holds while an older deferred request is still waiting, so
 * a later request cannot overtake it.
 */
export async function admitDataRequest(
  db: Queryable, now: Date, { hourly, raise = () => raiseAlert(db, now) }: Admitting = {},
): Promise<DataRequestAdmission> {
  const { usage, quota, room } = await readUsage(db, now, hourly, () => db.query<{
    requests_window: number;
    pending_request: number;
    waiting_deferred: number;
    dead_requests: number;
  }>(
    // Only rows that can STILL be sent count toward the pending quota and the
    // deferred queue ($3 = attempts limit): a dead row (attempts exhausted)
    // never leaves the queue and would otherwise hold its place for 30 days
    // (review N-1). Dead rows are counted apart and raise the alert.
    `SELECT
       ${takenRequests("> $1::timestamptz - interval '1 hour' * $2")} AS requests_window,
       count(*) FILTER (WHERE delivered_at IS NULL AND attempts < $3)::int AS pending_request,
       count(*) FILTER (
         WHERE delivered_at IS NULL AND attempts < $3 AND ${NOT_HELD}
           AND payload_json->>'${DEFERRED_REQUEST_PAYLOAD_KEY}' = 'true')::int AS waiting_deferred,
       count(*) FILTER (WHERE delivered_at IS NULL AND attempts >= $3)::int AS dead_requests
     FROM event_outbox WHERE event_type = 'data_request_verification'`,
    [now, MAIL_ADMISSION_WINDOW_HOURS, OUTBOX_MAX_ATTEMPTS],
  ));
  // No reading means no admission: never guess "room" from silence.
  if (!usage) throw new Error("data request admission counts are unavailable");
  // A request that exhausted its attempts is a legal request nobody will be
  // mailed about: the next intake raises the alert (the mail role cannot).
  if ((usage.dead_requests ?? 0) > 0) await raise();
  // Source rows survive delivery, verification and orphan-queue cleanup, so
  // those operations cannot refund today's admissions. Leads are not counted:
  // the mail bucket is the data requests' own.
  if (usage.requests_window + 1 > DATA_REQUEST_DAILY_ROW_CAP) {
    await raise();
    return "refused";
  }
  const cost = MAIL_JOBS_PER_DATA_REQUEST;
  // A 202 needs a mail within about a day: refused (429 + contact) while the quota cannot give one (YL-062a).
  if (quotaWaitTooLong(room, "verification", usage.pending_request, now)) {
    console.error("mail quota used up: new data requests are refused until it has room again");
    await raise();
    return "quota_full";
  }
  const limit = dayBudget(quota, "verification", DATA_REQUEST_MAIL_LIMIT);
  if (
    usage.waiting_deferred === 0 &&
    usage.requests_window + cost <= limit &&
    usage.pending_request + cost <= limit
  ) {
    return "instant";
  }
  await raise();
  // The queue stays about one day of sending, also when the quota's day is smaller.
  const queueCap = dayBudget(quota, "verification", DATA_REQUEST_DEFERRED_QUEUE_CAP);
  return usage.waiting_deferred + 1 > queueCap ? "refused" : "deferred";
}
