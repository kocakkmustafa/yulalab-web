import type { PoolClient } from "pg";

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
//    time. Capacity is decided BEFORE the duplicate check, so a refusal is the
//    same for everyone. Every deferral and refusal raises an alert row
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

/** A hard storage ceiling was reached; the caller answers 429 with the contact address. */
export class StorageCapExceededError extends Error {
  readonly kind: "lead";
  constructor(kind: "lead") {
    super(`${kind} daily storage ceiling reached`);
    this.name = "StorageCapExceededError";
    this.kind = kind;
  }
}

type Queryable = Pick<PoolClient, "query">;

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

export type LeadAdmission = "instant" | "deferred";

/**
 * Decides how a NEW lead is handled; the caller holds the shared lock and has
 * ruled out a retry. Never refuses for the mail budget: a full bucket means
 * "store it, send the note later". Refuses only at the storage ceiling.
 */
export async function admitLead(db: Queryable, now: Date): Promise<LeadAdmission> {
  const { rows } = await db.query<{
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
  );
  const usage = rows[0];
  // No reading means no admission: never guess "room" from silence.
  if (!usage) throw new Error("lead admission counts are unavailable");
  // Source rows survive delivery and orphan-queue cleanup, so the storage
  // ceiling counts the leads themselves.
  if (usage.leads_window + 1 > LEAD_DAILY_ROW_CAP) {
    // The caller commits this alert before refusing (leads.ts), so the warning
    // mail goes out even though no lead was stored.
    await raiseAlert(db, now);
    throw new StorageCapExceededError("lead");
  }
  const cost = MAIL_JOBS_PER_LEAD;
  return usage.instant_window + cost <= LEAD_INSTANT_LIMIT &&
    usage.pending_instant + cost <= LEAD_INSTANT_LIMIT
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

export type DataRequestAdmission = "instant" | "deferred" | "refused";

/**
 * Decides how a NEW data request is handled; the caller holds the shared
 * transaction lock. Runs BEFORE the duplicate check, so a refusal is the same
 * answer for everyone and cannot tell a caller that an address has a recent
 * request (review O-2).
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
export async function admitDataRequest(db: Queryable, now: Date): Promise<DataRequestAdmission> {
  const { rows } = await db.query<{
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
       (SELECT count(*) FROM data_requests
         WHERE created_at > $1::timestamptz - interval '1 hour' * $2)::int AS requests_window,
       count(*) FILTER (WHERE delivered_at IS NULL AND attempts < $3)::int AS pending_request,
       count(*) FILTER (
         WHERE delivered_at IS NULL AND attempts < $3 AND ${NOT_HELD}
           AND payload_json->>'${DEFERRED_REQUEST_PAYLOAD_KEY}' = 'true')::int AS waiting_deferred,
       count(*) FILTER (WHERE delivered_at IS NULL AND attempts >= $3)::int AS dead_requests
     FROM event_outbox WHERE event_type = 'data_request_verification'`,
    [now, MAIL_ADMISSION_WINDOW_HOURS, OUTBOX_MAX_ATTEMPTS],
  );
  const usage = rows[0];
  // No reading means no admission: never guess "room" from silence.
  if (!usage) throw new Error("data request admission counts are unavailable");
  // A request that exhausted its attempts is a legal request nobody will be
  // mailed about: the next intake raises the alert (the mail role cannot).
  if ((usage.dead_requests ?? 0) > 0) await raiseAlert(db, now);
  // Source rows survive delivery, verification and orphan-queue cleanup, so
  // those operations cannot refund today's admissions. Leads are not counted:
  // the mail bucket is the data requests' own.
  if (usage.requests_window + 1 > DATA_REQUEST_DAILY_ROW_CAP) {
    await raiseAlert(db, now);
    return "refused";
  }
  const cost = MAIL_JOBS_PER_DATA_REQUEST;
  if (
    usage.waiting_deferred === 0 &&
    usage.requests_window + cost <= DATA_REQUEST_MAIL_LIMIT &&
    usage.pending_request + cost <= DATA_REQUEST_MAIL_LIMIT
  ) {
    return "instant";
  }
  await raiseAlert(db, now);
  return usage.waiting_deferred + 1 > DATA_REQUEST_DEFERRED_QUEUE_CAP ? "refused" : "deferred";
}
