import type { Pool } from "pg";
import { ALERT_PAYLOAD_KEY, DEFERRED_PAYLOAD_KEY, DEFERRED_REQUEST_PAYLOAD_KEY, OUTBOX_MAX_ATTEMPTS, REPEATED_REQUEST_PAYLOAD_KEY } from "@/server/mail-admission";
import { AWAITS_CONFIRMATION, NOTICE_HAS_REQUEST, PARKED_STAFF_NOTICE_EVENT } from "@/server/mail";
import { staffNotice, type StaffNoticeSetup } from "@/server/staff-notice";

/**
 * YL-077: how old is the oldest waiting mail, and the oldest row the daily deletion should have taken? For
 * /api/health/jobs, read with the `mail` login and nothing wider: event_outbox, and of data_requests only id, state and
 * deletion date (all three stay readable after migration 0020). The answer holds whole minutes or null ("nothing
 * there"); no count, id, address or kind of request. docs/operations/job-alarms.md.
 *
 * waiting   the site should have sent it by now, a verification that is repeated by itself included
 * summary   put off by the daily mail budget on purpose, up to about a day: lead notes and alerts folded into the daily
 *           summary mail, and verifications the admission found no free place for
 * lastSent  the last mail that left; the place of a data request that was sent again is none (YL-092)
 * held      nothing sends it any more, a person has to look (unknown outcome, or every attempt used)
 *           The note to us about a confirmed request follows the mail run (mail.ts): one that has not left is parked, no
 *           fault, only while its switch is off; one that left with no word of its arrival is held in both states of the
 *           switch; with the provider's key its word has two hours, and for that time the note is neither.
 * overdue   past its deletion date. Not counted, because the deletion leaves them on purpose: a verified request and its
 *           mail, and a request whose mail row is not due yet. Not readable here: leads and visit counts; the same run
 *           deletes them, and it answers with an error if one step fails.
 */
export type JobAges = {
  mail: { waiting: number | null; summary: number | null; held: number | null; lastSent: number | null };
  purge: { on: boolean; overdue: number | null };
};

const QUERY_TIMEOUT_MS = 2500;
const HELD = `(attempts >= ${OUTBOX_MAX_ATTEMPTS} OR (send_started_at IS NOT NULL AND event_type <> 'data_request_verification'))`;
const SUMMARY = `(${[DEFERRED_PAYLOAD_KEY, ALERT_PAYLOAD_KEY, DEFERRED_REQUEST_PAYLOAD_KEY].map((key) => `payload_json->>'${key}' = 'true'`).join(" OR ")}) IS TRUE`;
/** `greatest` alone would turn "no row" into 0, which reads as "one that is new". */
const minutes = (time: string) => `CASE WHEN ${time} IS NOT NULL THEN floor(greatest(extract(epoch FROM now() - ${time}), 0) / 60)::int END`;

/** The rows somebody or something still has to act on, of the note to us only those the switch leaves over. */
function openRows(notice: StaffNoticeSetup): string {
  const notLeft = `(event_type = '${PARKED_STAFF_NOTICE_EVENT}' AND send_started_at IS NULL${notice.state === "off" ? ` AND attempts < ${OUTBOX_MAX_ATTEMPTS})` : ` AND NOT ${NOTICE_HAS_REQUEST})`}`;
  const answerDue = notice.state === "ready" && notice.eventsKey ? ` AND (send_started_at IS NULL OR NOT ${AWAITS_CONFIRMATION})` : "";
  return `delivered_at IS NULL AND NOT ${notLeft}${answerDue}`;
}

const jobAgesSql = (notice: StaffNoticeSetup) => `
  WITH queue AS (
    SELECT created_at, coalesce(send_started_at, created_at) AS stopped_at, ${HELD} AS held, ${SUMMARY} AS summary
      FROM event_outbox WHERE ${openRows(notice)}
  ), due AS (
    SELECT greatest(mail.purge_at, request.purge_at) AS at
      FROM event_outbox AS mail
      LEFT JOIN data_requests AS request ON mail.event_type = 'data_request_verification' AND request.id = mail.aggregate_id
     WHERE request.verification_state IS DISTINCT FROM 'verified'
    UNION ALL
    SELECT request.purge_at FROM data_requests AS request
     WHERE request.verification_state <> 'verified' AND NOT EXISTS (
       SELECT 1 FROM event_outbox AS mail WHERE mail.event_type = 'data_request_verification' AND mail.aggregate_id = request.id)
  )
  SELECT (SELECT ${minutes("min(created_at)")} FROM queue WHERE NOT held AND NOT summary) AS waiting,
         (SELECT ${minutes("min(created_at)")} FROM queue WHERE NOT held AND summary) AS summary,
         (SELECT ${minutes("min(stopped_at)")} FROM queue WHERE held) AS held,
         (SELECT ${minutes("max(delivered_at)")} FROM event_outbox
           WHERE payload_json->>'${REPEATED_REQUEST_PAYLOAD_KEY}' IS DISTINCT FROM 'true') AS last_sent,
         (SELECT ${minutes("min(at)")} FROM due WHERE at <= now()) AS overdue`;

/** Throws when the database refuses or answers in another form: an unknown age must never look like "nothing waiting". */
export async function readJobAges(pool: Pick<Pool, "query">, purgeOn: boolean, notice = staffNotice()): Promise<JobAges> {
  // The limit is the driver's own: it closes a connection that hangs, so the mail run of the same process is not blocked.
  const query = { text: jobAgesSql(notice), query_timeout: QUERY_TIMEOUT_MS };
  const { rows } = await pool.query<Record<"waiting" | "summary" | "held" | "last_sent" | "overdue", number | null>>(query);
  const age = (key: keyof (typeof rows)[number]) => {
    const value = rows[0]?.[key];
    if (value !== null && !Number.isInteger(value)) throw new Error("job ages are unavailable");
    return value as number | null;
  };
  return {
    mail: { waiting: age("waiting"), summary: age("summary"), held: age("held"), lastSent: age("last_sent") },
    purge: { on: purgeOn, overdue: age("overdue") },
  };
}
