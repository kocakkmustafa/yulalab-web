import type { PoolClient } from "pg";

// Daily/pending admission budgets, not a drain batch or delivery guarantee.
// A lead creates ONE job (the note to our own inbox — there is no receipt mail
// to the person, WEB-059 P4); a data request creates one. The scheduler must
// drain the separate small batches often enough before intake is activated.
//
// The numbers, and why:
//  - MAIL_RUN_LIMIT 100 jobs per rolling 24 h across both kinds: the ceiling
//    the mail provider plan and a human inbox can honestly absorb.
//  - LEAD_MAIL_LIMIT 40 of them for leads, i.e. 40 leads a day (the same 40-job
//    budget as before, which bought 20 leads while each lead cost two jobs).
//    That is far above a real day for this site and leaves 60 for data-request
//    verification mails, which must not be starved by a lead flood.
//  - Per-address sub-quotas live in request-gate.ts GATE_RULES (5 leads/day per
//    address = 12.5 % of this budget, so one source cannot use it up).
export const MAIL_RUN_LIMIT = 100;
export const LEAD_MAIL_LIMIT = 40;
export const MAIL_JOBS_PER_LEAD = 1;
export const MAIL_JOBS_PER_DATA_REQUEST = 1;
export const MAIL_ADMISSION_WINDOW_HOURS = 24;

export class MailAdmissionCapacityError extends Error {
  constructor() {
    super("mail admission capacity exhausted");
    this.name = "MailAdmissionCapacityError";
  }
}

type Queryable = Pick<PoolClient, "query">;

/** Acquire inside BEGIN, before duplicates or budgets, and hold to COMMIT. */
export async function lockMailAdmission(db: Queryable): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    "yulalab:mail-admission:global",
  ]);
}

/** The caller holds the shared transaction lock and has ruled out a retry. */
export async function assertMailAdmission(
  db: Queryable,
  kind: "lead" | "data_request",
  now: Date,
): Promise<void> {
  const { rows } = await db.query<{
    lead_jobs: number;
    request_jobs: number;
    pending: number;
    pending_lead: number;
  }>(
    `SELECT
       (SELECT count(*) * $3::int FROM leads
         WHERE created_at > $1::timestamptz - interval '1 hour' * $2)::int AS lead_jobs,
       (SELECT count(*) * $4::int FROM data_requests
         WHERE created_at > $1::timestamptz - interval '1 hour' * $2)::int AS request_jobs,
       count(*)::int AS pending,
       count(*) FILTER (WHERE event_type = 'lead_internal_route')::int AS pending_lead
     FROM event_outbox WHERE delivered_at IS NULL`,
    [now, MAIL_ADMISSION_WINDOW_HOURS, MAIL_JOBS_PER_LEAD, MAIL_JOBS_PER_DATA_REQUEST],
  );
  const usage = rows[0];
  const cost = kind === "lead" ? MAIL_JOBS_PER_LEAD : MAIL_JOBS_PER_DATA_REQUEST;
  // Source rows survive delivery, verification and orphan-queue cleanup.
  // Normal retention exceeds 24h, so those operations cannot refund today's
  // admissions. Trusted manual early erasure is not a public application path.
  if (
    !usage ||
    usage.lead_jobs + usage.request_jobs + cost > MAIL_RUN_LIMIT ||
    usage.pending + cost > MAIL_RUN_LIMIT ||
    (kind === "lead" && (
      usage.lead_jobs + cost > LEAD_MAIL_LIMIT ||
      usage.pending_lead + cost > LEAD_MAIL_LIMIT
    ))
  ) {
    throw new MailAdmissionCapacityError();
  }
}
