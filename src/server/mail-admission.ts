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
//    names "ertelenmiş veri talebi: n". Only the storage ceiling refuses.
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

/** Payload key marking a data request whose verification mail waits for a free place. */
export const DEFERRED_REQUEST_PAYLOAD_KEY = "requestDeferred";

/** The data-request STORAGE ceiling was reached (see DATA_REQUEST_DAILY_ROW_CAP). */
export class MailAdmissionCapacityError extends Error {
  constructor() {
    super("mail admission capacity exhausted");
    this.name = "MailAdmissionCapacityError";
  }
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

type Queryable = Pick<PoolClient, "query">;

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
           AND payload_json->>'${DEFERRED_PAYLOAD_KEY}' IS DISTINCT FROM 'true')::int AS pending_instant
     FROM event_outbox`,
    [now, MAIL_ADMISSION_WINDOW_HOURS],
  );
  const usage = rows[0];
  // No reading means no admission: never guess "room" from silence.
  if (!usage) throw new Error("lead admission counts are unavailable");
  // Source rows survive delivery and orphan-queue cleanup, so the storage
  // ceiling counts the leads themselves.
  if (usage.leads_window + 1 > LEAD_DAILY_ROW_CAP) throw new StorageCapExceededError("lead");
  const cost = MAIL_JOBS_PER_LEAD;
  return usage.instant_window + cost <= LEAD_INSTANT_LIMIT &&
    usage.pending_instant + cost <= LEAD_INSTANT_LIMIT
    ? "instant"
    : "deferred";
}

export type DataRequestAdmission = "instant" | "deferred";

/**
 * Decides how a NEW data request is handled; the caller holds the shared
 * transaction lock and has ruled out a retry.
 *
 * A full mail bucket never loses the request: it is stored and its
 * verification mail is DEFERRED (`requestDeferred` in the outbox payload); the
 * drain sends it as soon as a place frees up, before any lead note. Refuses
 * only at the storage ceiling (a flood, not a person asking for their data).
 *
 * "Deferred" also holds while an older deferred request is still waiting, so
 * a later request cannot overtake it.
 */
export async function admitDataRequest(db: Queryable, now: Date): Promise<DataRequestAdmission> {
  const { rows } = await db.query<{
    requests_window: number;
    pending_request: number;
    waiting_deferred: number;
  }>(
    `SELECT
       (SELECT count(*) FROM data_requests
         WHERE created_at > $1::timestamptz - interval '1 hour' * $2)::int AS requests_window,
       count(*) FILTER (WHERE delivered_at IS NULL)::int AS pending_request,
       count(*) FILTER (
         WHERE delivered_at IS NULL
           AND payload_json->>'${DEFERRED_REQUEST_PAYLOAD_KEY}' = 'true')::int AS waiting_deferred
     FROM event_outbox WHERE event_type = 'data_request_verification'`,
    [now, MAIL_ADMISSION_WINDOW_HOURS],
  );
  const usage = rows[0];
  // No reading means no admission: never guess "room" from silence.
  if (!usage) throw new Error("data request admission counts are unavailable");
  // Source rows survive delivery, verification and orphan-queue cleanup, so
  // those operations cannot refund today's admissions. Leads are not counted:
  // the mail bucket is the data requests' own.
  if (usage.requests_window + 1 > DATA_REQUEST_DAILY_ROW_CAP) throw new MailAdmissionCapacityError();
  const cost = MAIL_JOBS_PER_DATA_REQUEST;
  return usage.waiting_deferred === 0 &&
    usage.requests_window + cost <= DATA_REQUEST_MAIL_LIMIT &&
    usage.pending_request + cost <= DATA_REQUEST_MAIL_LIMIT
    ? "instant"
    : "deferred";
}
