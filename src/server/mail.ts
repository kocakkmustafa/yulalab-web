import type { PoolClient } from "pg";
import { isLocale } from "@/i18n/locales";
import { isProcessLocale, STAFF_PROCESS_LOCALE, type ProcessLocale } from "@/i18n/process-locale";
import {
  dataRequestTokenKeyForId,
  dataRequestVerificationUrl,
  sealDataRequestLink,
  dataRequestTokenForRow,
} from "@/server/data-request-token";
import {
  ALERT_PAYLOAD_KEY,
  DATA_REQUEST_MAIL_LIMIT,
  DEFERRED_PAYLOAD_KEY,
  DEFERRED_REQUEST_PAYLOAD_KEY,
  DATA_REQUEST_DAILY_ROW_CAP,
  LEAD_DAILY_ROW_CAP,
  MAIL_ADMISSION_WINDOW_HOURS,
  type MailKind,
  openMailRoom,
  quotaHeldLongerThan,
  OUTBOX_MAX_ATTEMPTS,
  REPEATED_REQUEST_PAYLOAD_KEY,
  STAFF_HAS_ROOM,
  takenRequests,
} from "@/server/mail-admission";
import {
  type ClientSource,
  DRAIN_BATCH_LIMIT,
  DRAIN_DB_TIMEOUT_MS,
  DRAIN_TAIL_RESERVE_MS,
  DRAIN_TIME_BUDGET_MS,
  MIN_ROW_BUDGET_MS,
  MIN_SEND_MS,
  SEND_TIMEOUT_MS,
  acquireClient,
  isConnectFailure,
  boundedQueries,
  withinBudget,
  type Queryable,
} from "@/server/mail-budget";
import { type CountedMail, countMail, keepCounting, uncountMail } from "@/server/mail-count";
import { errorName, reportError } from "@/server/error-report";
import {
  mailIdentityDiagnosticCodes,
  resolveMailIdentity,
} from "@/server/mail-identity";
import { BEGIN_BOUNDED, type LeaseTake, releaseDrainLease, renewDrainLease, takeDrainLease } from "@/server/mail-lease";
import { MailProviderRejectionError } from "@/server/mail-provider";
import {
  deliverableEventTypes,
  isDeliverable,
  missingTemplates,
} from "@/server/mail-templates";
import type {
  DrainResult,
  MailEvent,
  MailTransport,
  QueuedMailType,
} from "@/server/mail-types";
import { isDataRequestProduct } from "@/server/data-requests";
import { staffNotice } from "@/server/staff-notice";
import { isTimerNote } from "@/server/timer-note";

/**
 * WEB-069 slice 2: this module is the public face of the outbox consumer. The
 * budgets, types, templates and the sender live in mail-budget.ts,
 * mail-types.ts, mail-templates.ts and mail-provider.ts (every provider) with
 * mail-sendgrid.ts (the present one);
 * every name callers import from "@/server/mail" is re-exported here with the
 * same signature. `drainOutbox` and `sendLeadDigest` stay in this file on
 * purpose: tests/mail.test.ts reads this file's source to guard that
 * `delivered_at` is stamped by `now()` in SQL.
 */
export {
  DRAIN_BATCH_LIMIT,
  DRAIN_DB_TIMEOUT_MS,
  DRAIN_TIME_BUDGET_MS,
  SEND_TIMEOUT_MS,
} from "@/server/mail-budget";
export { MailProviderRejectionError, unconfiguredTransport } from "@/server/mail-provider";
export { sendgridTransport } from "@/server/mail-sendgrid";
export { mailTransport } from "@/server/mail-transport";
export {
  dataRequestDeliveryMissingConfig,
  deliverableEventTypes,
  missingTemplates,
} from "@/server/mail-templates";
export type {
  DrainResult,
  MailMessage,
  MailTransport,
  OutboxEventType,
} from "@/server/mail-types";

/**
 * The outbox consumer.
 *
 * `createLead()` and `createDataRequest()` write rows to `event_outbox` in
 * the same transaction as the record they belong to, and stop there. Until
 * something drains that table, every notice is written and never sent —
 * which is worse than not queueing at all, because the queue makes it look
 * handled.
 *
 * The one property everything below serves: A TRANSPORT THAT IS NOT
 * CONFIGURED, OR THAT FAILS, MUST NEVER MARK A ROW DELIVERED. A row wrongly
 * stamped `delivered_at` is never retried and never appears in any count, so
 * the message is lost permanently and nothing records that it did not
 * arrive.
 *
 * An uncertain send is never repeated by itself (YL-061c2), except the one type
 * named below. `send_started_at` is committed BEFORE the provider is called. A clear refusal clears it; an
 * accepted mail is stamped delivered. When the answer or the COMMIT that
 * records it is lost, or the run dies, the marker stays: the row is HELD, no
 * run claims it, and every run reports it (`held`, 503, one log line) until an
 * operator marks it sent or releases it (docs/operations/mail-recovery.md).
 * The price: such a mail waits for a person, even if it never left.
 *
 * The exception (YL-061c3, founder 2026-12-22): the verification mail of a data
 * request is sent again by itself, after a growing pause, at most MAX_ATTEMPTS
 * times in total. Its link does not work until a send is recorded, so holding
 * it blocks a legal right; a second mail goes to the same person with the same
 * link. Its attempt is counted in the commit that sets the marker, so a crash
 * cannot lose it. After the last attempt it is held like every other type.
 */

export const MAX_ATTEMPTS = OUTBOX_MAX_ATTEMPTS;

/**
 * Lead notes whose instant budget was full are folded into ONE summary mail,
 * sent at most once per this many hours (the latest a deferred lead can wait).
 */
export const LEAD_DIGEST_INTERVAL_HOURS = 24;
/** A row that waited this long and meets a provider failure again counts as "failing for several runs" (hourly drain: 3 runs). */
export const TRANSIENT_STUCK_HOURS = 3;
/** A data request still waiting for its verification mail after this long is named in the summary. */
export const DATA_REQUEST_STALE_HOURS = 48;
/** Pause before an uncertain verification mail is sent again: 15 min, then 1, 4 and 16 h, so one outage cannot use up every attempt. */
export const VERIFICATION_RETRY_BASE_MINUTES = 15;
const DIGEST_LOCK_KEY = "yulalab:lead-digest";
const NOT_DEFERRED = `payload_json->>'${DEFERRED_PAYLOAD_KEY}' IS DISTINCT FROM 'true'`;
const IS_DEFERRED = `payload_json->>'${DEFERRED_PAYLOAD_KEY}' = 'true'`;
/** The alert row (raiseAlert): a reason to send the summary, never a lead. */
/**
 * WEB-206, YL-063: while the staff notice of a verified data request (migration 0012) is switched off, it parks in
 * the queue until purge_at. It is NOT counted as `unaddressable` then, or
 * every verified request would keep the mail monitor red for 30 days and hide a real failure. Switched on without a
 * valid recipient it is counted (staff-notice.ts). Every other
 * undeliverable type (and any row that ran out of attempts, `dead`) is still counted.
 */
export const PARKED_STAFF_NOTICE_EVENT = "data_request_staff_notice";
const NOT_PARKED = `event_type <> '${PARKED_STAFF_NOTICE_EVENT}'`;
/** This role may not delete a notice whose request is gone (0004): it is passed over, and the purge takes it. */
export const NOTICE_HAS_REQUEST = `(event_type <> '${PARKED_STAFF_NOTICE_EVENT}' OR EXISTS (
  SELECT 1 FROM data_requests AS r WHERE r.id = event_outbox.aggregate_id AND r.verification_state = 'verified'))`;
/** A staff notice that nobody has sent for this long is reported. */
export const STAFF_NOTICE_OVERDUE_HOURS = 24;
/** The provider took it; its word "delivered" is expected within this time, then the row counts as held. */
export const DELIVERY_CONFIRMATION_HOURS = 2;
export const AWAITS_CONFIRMATION = `(event_type = '${PARKED_STAFF_NOTICE_EVENT}' AND attempts = 0
  AND send_started_at > now() - interval '${DELIVERY_CONFIRMATION_HOURS} hours')`;
const IS_ALERT = `payload_json->>'${ALERT_PAYLOAD_KEY}' = 'true'`;
const NOT_ALERT = `payload_json->>'${ALERT_PAYLOAD_KEY}' IS DISTINCT FROM 'true'`;
/** The mail of a person's data request, not the place of one sent again (YL-092): staff is told how many people wait. */
const IS_REQUEST_MAIL = `event_type = 'data_request_verification' AND payload_json->>'${REPEATED_REQUEST_PAYLOAD_KEY}' IS DISTINCT FROM 'true'`;
/** One the admission found no free place for. */
const IS_REQUEST_DEFERRED = `${IS_REQUEST_MAIL}
  AND payload_json->>'${DEFERRED_REQUEST_PAYLOAD_KEY}' = 'true'`;
/** Started, outcome unknown, attempts left ($1 = attempts limit): this one type is sent again by itself (YL-061c3). */
const IS_RETRYING = `(event_type = 'data_request_verification' AND send_started_at IS NOT NULL AND attempts < $1)`;
const RETRY_IS_DUE = `(${IS_RETRYING} AND send_started_at
  <= now() - interval '${VERIFICATION_RETRY_BASE_MINUTES} minutes' * power(4, greatest(attempts - 1, 0)))`;
/**
 * The data-request mail bucket, enforced where mails are SENT: a data-request
 * verification row is claimable only while fewer than DATA_REQUEST_MAIL_LIMIT
 * mails were delivered, or may have been (uncertain), in the last 24 h ($4 = limit, $5 = window hours).
 * An uncertain row counts every attempt so far, also a refused or older one; one delivered without an
 * uncertain attempt before it counts once (see the delivery stamp).
 * Rows delivered stay in the table at least 24 h (purge_at), so the count is
 * exact. Deferred requests and fresh ones share this one rule, oldest first.
 */
const DATA_REQUEST_HAS_ROOM = `(event_type <> 'data_request_verification'
  OR (SELECT coalesce(sum(greatest(sent.attempts, 1)), 0) FROM event_outbox AS sent
       WHERE sent.event_type = 'data_request_verification'
         AND coalesce(sent.delivered_at, sent.send_started_at) > now() - interval '1 hour' * $5) < $4)`;

/** What a mail is for the quota, and under which of the two numbers it is counted. */
const KIND_OF: Readonly<Record<QueuedMailType, Exclude<MailKind, "summary">>> = {
  data_request_staff_notice: "note",
  data_request_verification: "verification",
  lead_internal_route: "note",
};
const COUNTED_AS: Readonly<Record<MailKind, CountedMail>> = { verification: "verification", note: "staff", summary: "staff" };

type Resolution =
  | {
      kind: "send";
      to: string;
      locale: ProcessLocale;
      displayLocale: string | null;
      data?: Record<string, unknown>;
      verification?: { requestId: string; tokenKeyId: string };
      /** Nobody is mailed: a form that was sent again takes the place and the time of a mail (YL-092). */
      repeated?: true;
    }
  | { kind: "dropped" }
  | { kind: "blocked" };

interface OutboxRow {
  id: string;
  event_type: QueuedMailType;
  aggregate_id: string;
  payload_json: Record<string, unknown>;
  /** Marker of an earlier uncertain attempt, as text (microseconds). */
  marked_at: string | null;
}

/**
 * Where does this message go?
 *
 * The queue stores a POINTER (`aggregate_id`), never a copy of the address.
 * That is what makes deletion honest: purge a lead and its pending notice
 * has nothing left to check against, so it is dropped rather than sent. Had the
 * address been copied into the payload, an honoured "delete my data" would
 * still have left a live address sitting in a queue for thirty days.
 *
 * `leadLanguage`: this role may read the page language of a lead (granted by migration 0021).
 */
async function resolveRecipient(db: Queryable, row: OutboxRow, leadLanguage: boolean): Promise<Resolution> {
  if (!isDeliverable(row.event_type)) return { kind: "blocked" };

  if (row.event_type === "lead_internal_route" && isTimerNote(row.payload_json)) {
    // YL-030: a note about a timer of ours. No lead stands behind it and no person in it.
    const internalRoute = resolveMailIdentity().internalRoute;
    if (!internalRoute.ready) return { kind: "blocked" };
    return { kind: "send", to: internalRoute.value.address, locale: STAFF_PROCESS_LOCALE, displayLocale: null };
  }

  if (row.event_type === "lead_internal_route") {
    // The lead must still exist.
    //
    // Honouring a deletion request halfway would leave the studio inbox being
    // told about a person whose record we promised to erase. The address here
    // is ours, not theirs, which can make it look like the check does not
    // apply — but the NOTIFICATION is about that record.
    const { rowCount, rows } = await db.query<{ display_locale?: string | null }>(leadLanguage
      ? "SELECT display_locale FROM leads WHERE id = $1"
      : "SELECT 1 FROM leads WHERE id = $1", [row.aggregate_id]);
    if (!rowCount) return { kind: "dropped" };

    // isDeliverable has already established the address is valid; absent
    // configuration is `blocked` rather than `failed` because there is no
    // provider outage to retry against, and burning attempts would silently
    // discard the notification once the address is finally set.
    const internalRoute = resolveMailIdentity().internalRoute;
    if (!internalRoute.ready) return { kind: "blocked" };
    // The note is Turkish; staff read in it in which language to answer. Only a language code we know is printed.
    const page = rows[0]?.display_locale;
    return {
      kind: "send", to: internalRoute.value.address, locale: STAFF_PROCESS_LOCALE, displayLocale: null,
      ...(isLocale(page) ? { data: { ...row.payload_json, intent: `${row.payload_json.intent} · Sayfa dili: ${page}` } } : {}),
    };
  }

  if (row.event_type === "data_request_staff_notice") {
    const notice = staffNotice();
    if (notice.state !== "ready") return { kind: "blocked" };
    const { rows } = await db.query<{ request_type: string; created_at: Date; display_locale: string | null }>(
      `SELECT request_type, created_at, display_locale FROM data_requests
        WHERE id = $1 AND verification_state = 'verified'`, [row.aggregate_id]);
    if (!rows.length) return { kind: "dropped" };
    const product = isDataRequestProduct(row.payload_json.product) ? row.payload_json.product : null;
    return {
      kind: "send", to: notice.to(product), locale: STAFF_PROCESS_LOCALE, displayLocale: null,
      data: {
        requestId: row.aggregate_id, requestType: rows[0].request_type, product,
        receivedAt: rows[0].created_at.toISOString(), // A language the site no longer has must not hold the note back.
        pageLanguage: isLocale(rows[0].display_locale) ? rows[0].display_locale : null,
      },
    };
  }

  if (row.payload_json[REPEATED_REQUEST_PAYLOAD_KEY] === true) {
    return { kind: "send", repeated: true, to: "", locale: STAFF_PROCESS_LOCALE, displayLocale: null };
  }

  const locale = row.payload_json.locale;
  // Not mapped: a stored value we do not know is held, never sent in a guessed language.
  if (!isProcessLocale(locale)) return { kind: "blocked" };
  const tokenKeyId = row.payload_json.tokenKeyId;
  if (typeof tokenKeyId !== "string") return { kind: "blocked" };
  const key = dataRequestTokenKeyForId(tokenKeyId);
  if (!key) return { kind: "blocked" };

  const { rows } = await db.query<{
    email: string;
    request_type: string;
    verification_state: string;
    verification_token_hash: string | null;
    verification_token_key_id: string | null;
    verification_queue_expires_at: Date;
    display_locale: string | null;
  }>(
    // Before migration 0019 the inner `display_locale` finds no column of its own table and means the NULL of `absent`,
    // so the mail leaves as before instead of every run failing. In one statement, so no migration can fall in between.
    `SELECT email, request_type, verification_state, verification_token_hash,
            verification_token_key_id, verification_queue_expires_at,
            (SELECT display_locale FROM data_requests AS page WHERE page.id = request.id) AS display_locale
       FROM data_requests AS request, (SELECT NULL::text AS display_locale) AS absent
      WHERE request.id = $1`,
    [row.aggregate_id],
  );
  if (!rows.length || rows[0].verification_state !== "pending") return { kind: "dropped" };
  if (rows[0].verification_token_key_id !== tokenKeyId) return { kind: "blocked" };
  if (new Date(rows[0].verification_queue_expires_at).getTime() <= Date.now()) {
    await db.query(
      `UPDATE data_requests
          SET verification_state = 'expired', verification_token_hash = NULL
        WHERE id = $1 AND verification_state = 'pending'`,
      [row.aggregate_id],
    );
    // Fixed text, no personal data: a request that never got its verification
    // mail is a legal request lost, so it is never silent (review Y-1).
    console.error("data request expired in the mail queue before its verification mail was sent");
    return { kind: "dropped" };
  }

  // Computed from the address this mail goes to: a token made for another address does not fit the row.
  const token = dataRequestTokenForRow(
    { id: row.aggregate_id, email: rows[0].email, tokenHash: rows[0].verification_token_hash }, tokenKeyId);
  if (!token) {
    // Fixed text, no personal data: such a row waits until the keys fit or its time is over, so it is never silent.
    console.error("a verification mail does not fit its request and waits: check the token keys (docs/operations/mail-recovery.md)");
    return { kind: "blocked" };
  }

  return {
    kind: "send",
    to: rows[0].email,
    // The queue and the provider's template stay in the process language; our own text follows the page language.
    locale,
    displayLocale: rows[0].display_locale ?? null,
    data: {
      requestType: rows[0].request_type,
      verificationUrl: dataRequestVerificationUrl(
        sealDataRequestLink(token, new Date(rows[0].verification_queue_expires_at), key.secret), locale),
    },
    verification: { requestId: row.aggregate_id, tokenKeyId },
  };
}

/** This run's send marker, and what to put back when it turns out that this attempt sent nothing. */
interface Marker {
  /** Its exact time as text (microseconds), which names it. */
  at: string | undefined;
  /** An earlier attempt's marker: that outcome is still unknown, so a refusal now must not wipe it. */
  previous: string | null;
  /** The attempt was already counted when the marker was set (verification mails, YL-061c3). */
  counted: boolean;
  /** Counted for the quota in the marker's commit, under this kind (YL-062); null: not counted. */
  quotaCount: CountedMail | null;
}

/** `quotaCount`: null while the hourly count does not exist (migration 0021). */
async function setMarker(
  db: Queryable, ids: string[], quotaCount: CountedMail | null, counted = false, previous: string | null = null,
): Promise<Marker> {
  const { rows } = await db.query<{ at: string }>(
    `UPDATE event_outbox SET send_started_at = now()${counted ? ", attempts = attempts + 1" : ""}
      WHERE id = ANY($1::uuid[]) RETURNING send_started_at::text AS at`, [ids]);
  const at = rows[0]?.at;
  return { at, previous, counted, quotaCount: at && quotaCount && (await countMail(db, quotaCount)) ? quotaCount : null };
}

/** After the commit that recorded that this attempt sent nothing: its place in the quota is free again. */
async function freeQuotaPlace(db: Queryable, marker: Marker): Promise<void> {
  if (marker.quotaCount && marker.at) await uncountMail(db, marker.quotaCount, marker.at);
}

/**
 * Ends the claiming transaction by committing the send marker, then locks the rows again for the send itself, so a
 * purge still cannot remove a request whose mail is leaving. Returns how many rows are still there.
 */
async function commitMarkerAndLock(db: Queryable, ids: string[]): Promise<number> {
  await db.query("COMMIT");
  await db.query(BEGIN_BOUNDED);
  const locked = await db.query(
    "SELECT id FROM event_outbox WHERE id = ANY($1::uuid[]) AND delivered_at IS NULL ORDER BY created_at, id FOR UPDATE", [ids]);
  return locked.rowCount ?? 0;
}

/** Time for the marker's own three steps, a useful send and the statements after it. */
const roomToSend = (workDeadline: number, writesMs: number) =>
  workDeadline - performance.now() - writesMs - 3 * DRAIN_DB_TIMEOUT_MS >= MIN_SEND_MS;

/**
 * This run marked the rows but knows that it never called the provider: free them, best effort, on a new connection.
 * If that fails too they stay held, which is the safe side. Only this run's own marker, and with server-side limits: a
 * late statement must never clear the marker of a later run.
 */
async function clearUnusedMarker(pool: ClientSource, marker: Marker, deadline: number): Promise<void> {
  try {
    const db = await acquireClient(pool, deadline);
    let failed = true;
    let running = false; // A statement that ran out of time may still be running: such a connection is not given back.
    try {
      const queries = boundedQueries(db, deadline, () => { running = true; });
      await queries.query(BEGIN_BOUNDED);
      const cleared = await queries.query(
        `UPDATE event_outbox SET send_started_at = $2::timestamptz, attempts = attempts - $3::int
          WHERE send_started_at = $1::timestamptz AND delivered_at IS NULL`, [marker.at, marker.previous, marker.counted ? 1 : 0]);
      await queries.query("COMMIT");
      // No such marker: its commit never happened, and neither did the count in it.
      if (cleared.rowCount) await freeQuotaPlace(queries, marker);
      failed = false;
    } finally {
      db.release(failed || running ? true : undefined);
    }
  } catch { /* Counted as held by this run and every later one. */ }
}

/**
 * Records and commits a send that did not succeed. Only `uncertain` keeps the marker (the row is held);
 * `transient` (429/5xx/account) spends no attempt. True: a row has waited TRANSIENT_STUCK_HOURS.
 */
async function recordUnsent(
  db: Queryable, ids: string[], outcome: "uncertain" | "rejected" | "transient", marker: Marker,
): Promise<boolean> {
  const set = (marker.counted ? {
    uncertain: "attempts = attempts",
    rejected: "send_started_at = $3::timestamptz",
    transient: "attempts = attempts - 1, send_started_at = $3::timestamptz",
  } : {
    uncertain: "attempts = attempts + 1",
    rejected: "attempts = attempts + 1, send_started_at = NULL",
    transient: "send_started_at = NULL",
  })[outcome];
  const { rows } = await db.query<{ stuck: boolean }>(
    `UPDATE event_outbox SET ${set} WHERE id = ANY($1::uuid[])
     RETURNING created_at < now() - interval '1 hour' * $2 AS stuck`,
    [ids, TRANSIENT_STUCK_HOURS, ...(marker.counted && outcome !== "uncertain" ? [marker.previous] : [])],
  );
  await db.query("COMMIT");
  if (outcome !== "uncertain") await freeQuotaPlace(db, marker);
  return rows.some((row) => row.stuck);
}

/**
 * How long the last mail took, from its claim to its record. A repeated form takes as long: otherwise two mails to one
 * reader, sent around it, would arrive closer together than around a real mail. The first mail of a run does not count:
 * it also opens the way to the provider, which no later one does. Until there is one: a usual value.
 */
let usualMailMs = 300;

function emptyDrainResult(): DrainResult {
  return {
    busy: false, leaseTakenOver: false, reconciled: 0,
    delivered: 0, failed: 0, uncertain: 0, budgetExhausted: false,
    skipped: 0, held: null, retrying: null, digests: 0, deferred: null, deferredRequests: null, transient: 0, transientStuck: false, dropped: 0, blocked: 0, remaining: null, dead: null,
    aborted: false, connectFailed: false, missingConfig: [], quotaState: null, quotaWaiting: null, quotaStuck: false,
    staffNoticeOverdue: false,
  };
}

/** The run's answer and its log say that the connection was missing, not only that the run stopped (YL-110). */
function noteConnectFailure(result: DrainResult, error: unknown): void {
  if (!isConnectFailure(error) || result.connectFailed) return;
  result.connectFailed = true;
  console.error("mail drain got no connection to the database: what was not sent waits for the next run");
}

/**
 * At most one active consumer per queue (per schema). Row locks alone let a
 * second trigger claim a row the first drain just COMMITTED as uncertain and
 * mail it again. So a run first takes the lease row (mail-lease.ts, YL-061c1);
 * a drain that finds it held by a live run returns `busy`: no claim, no send.
 * A run that died without releasing it is taken over once the lease expired.
 */
export async function drainWithLease(
  pool: ClientSource,
  transport: MailTransport,
): Promise<DrainResult> {
  // One budget for taking the lease and draining; the release adds 2 s at most. The callers wait 25 s.
  const deadline = performance.now() + DRAIN_TIME_BUDGET_MS;
  let lease: LeaseTake;
  try {
    lease = await takeDrainLease(pool);
  } catch (error) {
    console.error("mail drain aborted: the consumer lease could not be taken");
    reportError(error, "/api/mail");
    const result = { ...emptyDrainResult(), aborted: true };
    noteConnectFailure(result, error);
    return result;
  }
  if (lease === "busy") {
    console.warn("mail drain skipped: another drain holds the consumer lease");
    return { ...emptyDrainResult(), busy: true };
  }
  if (lease.takenOver) {
    console.error("mail drain took over an expired lease: an earlier drain ended without releasing it");
  }
  let result: DrainResult;
  try {
    result = await drainOutbox(pool, transport, lease.owner, deadline);
  } catch (error) {
    await releaseDrainLease(pool, lease.owner).catch(() => {}); // Otherwise it expires by itself.
    throw error;
  }
  result.leaseTakenOver = lease.takenOver;
  try {
    await releaseDrainLease(pool, lease.owner);
  } catch (error) {
    result.aborted = true;
    noteConnectFailure(result, error);
    console.error("mail drain aborted: the consumer lease was lost or not released cleanly");
    reportError(error, "/api/mail");
  }
  return result;
}

/**
 * Two transactions per message: claim the row (SKIP LOCKED), fence and mark it;
 * then lock it again, send, and record the outcome.
 * No new claim starts without enough headroom for one send and its writes.
 */
export async function drainOutbox(
  pool: ClientSource,
  transport: MailTransport,
  /** The lease this run holds; checked and renewed before every send. Only tests drain without one. */
  leaseOwner?: string,
  deadline = performance.now() + DRAIN_TIME_BUDGET_MS,
): Promise<DrainResult> {
  const workDeadline = deadline - DRAIN_TAIL_RESERVE_MS;
  const result = emptyDrainResult();
  const deliverable = deliverableEventTypes();
  const notice = staffNotice();
  const noticeOn = notice.state === "ready";
  /** Switched on with the provider's key: only its signed "delivered" ends a notice (settleMailEvents). */
  const confirms = notice.state === "ready" && notice.eventsKey !== null;
  /** What the quota held back when this run last looked: event types without room, and rows whose address has had its mails. */
  let quotaHolds: { types: QueuedMailType[]; ids: string[] } = { types: [], ids: [] };
  /** The summary was due and found no room. */
  let summaryHeld = false;
  const pending = async () => {
    // Own the connection so a timed-out query can be destroyed rather than
    // silently returning an occupied connection to a serverless pool.
    const db = await acquireClient(pool, deadline);
    let poisoned = false;
    try {
      const { rows } = await boundedQueries(db, deadline, () => { poisoned = true; }).query<{
        deliverable: number; unaddressable: number; dead: number; deferred: number; held: number;
        alerts: number; deferred_requests: number; dead_requests: number; retrying: number; counting?: boolean; page_language?: boolean; notice_overdue?: boolean;
      }>(
        // A held row waits for a person and is counted apart. A verification that will be sent again
        // by itself is still waiting to be sent: it stays in every count below, and in `retrying`.
        // Deferred lead notes are not "waiting to be sent one by one": they
        // are waiting for the summary, so they are counted apart.
        `SELECT
           count(*) FILTER (
             WHERE attempts < $1 AND event_type = ANY($2::text[]) AND ${NOT_DEFERRED})::int AS deliverable,
           count(*) FILTER (
             WHERE attempts < $1 AND NOT (event_type = ANY($2::text[]))${notice.state === "off" ? ` AND ${NOT_PARKED}` : ""})::int AS unaddressable,
           count(*) FILTER (WHERE attempts >= $1)::int AS dead,
           count(*) FILTER (
             WHERE attempts < $1 AND event_type = ANY($2::text[]) AND ${IS_DEFERRED}
               AND ${NOT_ALERT})::int AS deferred,
           count(*) FILTER (
             WHERE attempts < $1 AND event_type = ANY($2::text[]) AND ${IS_ALERT})::int AS alerts,
           count(*) FILTER (
             WHERE attempts < $1 AND send_started_at IS NULL AND ${IS_REQUEST_DEFERRED})::int AS deferred_requests,
           count(*) FILTER (
             WHERE attempts >= $1 AND ${IS_REQUEST_MAIL})::int AS dead_requests,
           count(*) FILTER (WHERE ${IS_RETRYING})::int AS retrying,
           ${noticeOn ? `coalesce(bool_or(event_type = '${PARKED_STAFF_NOTICE_EVENT}' AND attempts < $1
             AND created_at < now() - interval '${STAFF_NOTICE_OVERDUE_HOURS} hours'), false) AS notice_overdue,` : ""}
           (to_regclass('mail_quota_hours') IS NOT NULL) AS counting,
           EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('leads') AND attname = 'display_locale'
                      AND NOT attisdropped AND has_column_privilege(attrelid, attnum, 'SELECT')) AS page_language,
           (SELECT count(*) FROM event_outbox
             WHERE delivered_at IS NULL AND send_started_at IS NOT NULL AND NOT ${IS_RETRYING}${confirms ? ` AND NOT ${AWAITS_CONFIRMATION}` : ""})::int AS held
         FROM event_outbox WHERE delivered_at IS NULL AND (send_started_at IS NULL OR ${IS_RETRYING})${noticeOn ? ` AND ${NOTICE_HAS_REQUEST}` : ""}`,
        [MAX_ATTEMPTS, deliverable],
      );
      if (!rows[0]) throw new Error("outbox counts are unavailable");
      if (quotaHolds.types.length || quotaHolds.ids.length || summaryHeld) {
        // Not a failure: no attempt is spent and nothing is lost. But one the quota holds longer than any day's quota is seen.
        const queries = boundedQueries(db, deadline, () => { poisoned = true; });
        const held = await queries.query<{
          waiting: number; old: Array<{ id: string; event_type: QueuedMailType; single: boolean; created_at: string }>;
        }>(
          `SELECT count(*)::int AS waiting,
                  coalesce(json_agg(json_build_object('id', id, 'event_type', event_type, 'single', ${NOT_DEFERRED}, 'created_at', created_at))
                    FILTER (WHERE created_at < now() - interval '1 hour' * $5), '[]') AS old
             FROM event_outbox
            WHERE delivered_at IS NULL AND attempts < $1 AND event_type = ANY($2::text[])
              AND (send_started_at IS NULL OR ${RETRY_IS_DUE})
              AND CASE WHEN ${NOT_DEFERRED} THEN event_type = ANY($3::text[]) OR id = ANY($4::uuid[]) ELSE $6::boolean END`,
          [MAX_ATTEMPTS, deliverable, quotaHolds.types, quotaHolds.ids, DATA_REQUEST_STALE_HOURS, summaryHeld],
        );
        result.quotaWaiting = held.rows[0]?.waiting ?? null;
        try {
          result.quotaStuck = await quotaHeldLongerThan(queries, (held.rows[0]?.old ?? []).map((row) => ({
            id: row.id, kind: row.single ? KIND_OF[row.event_type] : "summary", createdAt: new Date(row.created_at),
          })), DATA_REQUEST_STALE_HOURS);
        } catch (error) { // The counts above are known: keep them.
          console.error("how long the mail quota has held queued mail could not be read", errorName(error));
        }
      }
      return rows[0];
    } finally {
      db.release(poisoned ? true : undefined);
    }
  };

  // Count the whole backlog, including types that are blocked by config.
  let before: Awaited<ReturnType<typeof pending>>;
  try {
    before = await pending();
  } catch (error) {
    result.aborted = true;
    noteConnectFailure(result, error);
    return result; // Counts remain unknown, never a fabricated empty queue.
  }
  result.blocked = before.unaddressable;
  const identity = resolveMailIdentity();
  result.missingConfig = [...new Set([
    ...mailIdentityDiagnosticCodes(identity.transport),
    ...mailIdentityDiagnosticCodes(identity.internalRoute),
    ...missingTemplates(),
  ])];
  if (!transport.configured) {
    result.skipped = before.deliverable;
    result.remaining = before.deliverable;
    result.dead = before.dead;
    result.held = before.held ?? null;
    result.retrying = before.retrying ?? null;
    result.deferred = before.deferred ?? null;
    result.deferredRequests = before.deferred_requests ?? null;
    return result;
  }

  /** Migration 0021 is applied. Its right on the leads is looked at apart: running 0020 again takes that back alone. */
  const counting = before.counting === true;
  const leadLanguage = before.page_language === true;
  const handled: string[] = [];
  for (let i = 0; i < DRAIN_BATCH_LIMIT; i += 1) {
    if (workDeadline - performance.now() < MIN_ROW_BUDGET_MS) {
      result.budgetExhausted = true;
      if (i === 0 && before.deliverable > 0) {
        // Every run would end like this one while connecting stays that slow: it must not look like a good run (YL-110).
        result.aborted = true;
        console.error("mail drain had no time left for its first mail: connecting or the database is too slow");
      }
      break;
    }
    let db: PoolClient;
    try {
      db = await acquireClient(pool, workDeadline);
    } catch (error) {
      result.aborted = true;
      noteConnectFailure(result, error);
      break;
    }
    let poisoned = false;
    let providerAccepted = false;
    let sendStarted = false;
    let marker: Marker | undefined;
    const started = performance.now();
    const queries = boundedQueries(db, workDeadline, () => { poisoned = true; });
    try {
      await queries.query(BEGIN_BOUNDED);
      // The quota's lock is held until the marker commits, so the last free place goes to one sender only (YL-062).
      const { state, room } = await openMailRoom(queries);
      result.quotaState = state;
      if (counting && i === 0) await keepCounting(queries);
      const hasRoom = (type: QueuedMailType) => !room || room.freeAt(KIND_OF[type]) === null;
      quotaHolds = { types: deliverable.filter((type) => !hasRoom(type)), ids: room?.recipientFull ?? [] };
      const claimed = await queries.query<OutboxRow>(
        `SELECT id, event_type, aggregate_id, payload_json, send_started_at::text AS marked_at
           FROM event_outbox
          WHERE delivered_at IS NULL
            AND attempts < $1
            AND id <> ALL($2::uuid[])
            AND event_type = ANY($3::text[])
            AND ${NOT_DEFERRED}
            AND (send_started_at IS NULL OR $6::boolean OR ${RETRY_IS_DUE})
            AND ${DATA_REQUEST_HAS_ROOM}${noticeOn ? ` AND ${STAFF_HAS_ROOM} AND ${NOTICE_HAS_REQUEST}` : ""}
          ORDER BY (event_type = 'data_request_verification') DESC, ${noticeOn ? `(event_type = '${PARKED_STAFF_NOTICE_EVENT}') DESC, ` : ""}(send_started_at IS NOT NULL), created_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
        [MAX_ATTEMPTS, [...handled, ...quotaHolds.ids], deliverable.filter(hasRoom), DATA_REQUEST_MAIL_LIMIT, MAIL_ADMISSION_WINDOW_HOURS,
          Boolean(transport.reconcile)], // Only a provider that can be asked may look at any held row again.
      );
      if (!claimed.rowCount) {
        await queries.query("COMMIT");
        break;
      }
      const row = claimed.rows[0];
      handled.push(row.id);
      const resolution = await resolveRecipient(queries, row, leadLanguage);
      if (resolution.kind === "blocked") {
        await queries.query("COMMIT");
        result.blocked += 1;
        continue;
      }
      if (resolution.kind === "dropped") {
        await queries.query("DELETE FROM event_outbox WHERE id = $1", [row.id]);
        await queries.query("COMMIT");
        result.dropped += 1;
        continue;
      }

      const controller = new AbortController();
      // Verification needs its sent/expiry update as well as the outbox
      // stamp and COMMIT; ordinary notices need only the latter two.
      const deliveryWriteBudgetMs = (resolution.verification ? 3 : 2) * DRAIN_DB_TIMEOUT_MS;
      if (transport.reconcile && !resolution.repeated) {
        // YL-061b: ask first, by the job id every attempt carries. A lookup
        // that cannot answer leaves the row as it was (no attempt spent) and
        // stops the run: never mail without knowing.
        const lookup = new AbortController();
        const reconcile = transport.reconcile.bind(transport);
        let outcome: "accepted" | "not_accepted";
        try {
          outcome = await withinBudget(() => reconcile(row.id, { signal: lookup.signal }),
            workDeadline - deliveryWriteBudgetMs, SEND_TIMEOUT_MS, "send", () => { lookup.abort(); });
        } catch {
          await queries.query("COMMIT");
          result.uncertain += 1;
          result.aborted = true;
          console.error("mail provider lookup failed: queued mail is held until the provider can answer");
          break;
        }
        if (outcome === "accepted") providerAccepted = true;
      }
      // After the lookup, in one commit: the fence (a drain that lost its lease stops here, unsent) and the marker.
      if (!providerAccepted) {
        // Read again under a lock that ends with the marker's commit, before the provider is called: the purge expires
        // a request under the same lock, so it sees the marker, or this run sees that the link could not be opened.
        if (resolution.verification && !(await queries.query(
          "SELECT 1 FROM data_requests WHERE id = $1 AND verification_state = 'pending' FOR UPDATE",
          [resolution.verification.requestId])).rowCount) {
          await queries.query("DELETE FROM event_outbox WHERE id = $1", [row.id]);
          await queries.query("COMMIT");
          result.dropped += 1;
          continue;
        }
        if (!roomToSend(workDeadline, deliveryWriteBudgetMs)) {
          await queries.query("COMMIT");
          result.budgetExhausted = true;
          break;
        }
        if (leaseOwner) await renewDrainLease(queries, leaseOwner);
        // A lookup that said "not accepted" settled the earlier attempt: nothing to put back then.
        marker = await setMarker(queries, [row.id], counting ? COUNTED_AS[KIND_OF[row.event_type]] : null,
          Boolean(resolution.verification || resolution.repeated), transport.reconcile ? null : row.marked_at);
        if (!(await commitMarkerAndLock(queries, [row.id]))) {
          await queries.query("COMMIT"); // Purged between the two transactions: nobody to send to.
          await freeQuotaPlace(queries, marker);
          result.dropped += 1;
          continue;
        }
      }
      if (marker) try {
        // A transport must honor cancellation when possible. The bounded
        // await also covers a faulty double/provider that ignores the signal.
        await withinBudget(() => {
          sendStarted = true;
          if (resolution.repeated) {
            const now = performance.now();
            const wait = Math.min(started + usualMailMs - now, workDeadline - deliveryWriteBudgetMs - now - MIN_SEND_MS / 2);
            return new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, wait)));
          }
          return transport.send({
            outboxId: row.id, eventType: row.event_type, to: resolution.to,
            locale: resolution.locale, displayLocale: resolution.displayLocale, data: resolution.data ?? row.payload_json,
            ...(row.event_type === PARKED_STAFF_NOTICE_EVENT ? { sendMark: marker!.at } : {}),
          }, { signal: controller.signal });
        }, workDeadline - deliveryWriteBudgetMs,
        SEND_TIMEOUT_MS, "send", () => { controller.abort(); });
        providerAccepted = true;
      } catch (error) {
        if (!sendStarted) {
          result.budgetExhausted = true;
          throw error; // No send started; do not invent a failed attempt.
        }
        // Only an explicit HTTP rejection establishes a known failed send. A
        // network error, timeout or gateway answer may follow provider acceptance.
        const uncertain = !(error instanceof MailProviderRejectionError) || error.ambiguous;
        reportError(error, "/api/mail");
        if (uncertain) result.uncertain += 1;
        // A provider 429/5xx is a known failure that says nothing about THIS
        // message: no attempt is spent. A timeout or network error may follow
        // acceptance: the row spends one and stays held.
        const transient = !uncertain && error.transient;
        // "Failing for several runs" is read off the row itself: the oldest
        // claimable row, still unsent after TRANSIENT_STUCK_HOURS (3 hourly
        // runs), while the provider is failing now.
        const stuck = await recordUnsent(queries, [row.id], uncertain ? "uncertain" : transient ? "transient" : "rejected", marker)
          && transient;
        if (stuck) {
          result.transientStuck = true;
          console.error("mail provider has been failing for several runs: queued mail is not leaving");
        }
        result.failed += 1;
        if (uncertain) {
          result.aborted = true;
          break; // Never start another send after abandoning one in flight.
        }
        if (transient) {
          result.transient += 1;
          // Fixed text, no personal data. An account-level refusal needs the
          // founder (key, credit, sender), so it is named apart.
          if (error instanceof MailProviderRejectionError && error.accountLevel) {
            console.error("mail provider refused the account (credentials, credit or sender): nothing can be sent");
          }
          break; // The provider is limiting or down: do not hammer it with the rest.
        }
        continue;
      }

      if (resolution.verification) {
        const refreshed = await queries.query(
          `UPDATE data_requests
              SET verification_sent_at = COALESCE(verification_sent_at, now()),
                  verification_expires_at = COALESCE(verification_expires_at, now() + interval '24 hours'),
                  purge_at = GREATEST(purge_at, now() + interval '24 hours')
            WHERE id = $1 AND verification_state = 'pending'
              AND verification_token_key_id = $2
            RETURNING verification_sent_at, verification_expires_at`,
          [resolution.verification.requestId, resolution.verification.tokenKeyId],
        );
        if (!refreshed.rowCount) throw new Error("verification delivery state changed after provider acceptance");
      }
      // Accepted is not delivered: such a note keeps its marker until the provider says so (settleMailEvents).
      const waits = row.event_type === PARKED_STAFF_NOTICE_EVENT && confirms && sendStarted;
      // Keep the database's clock and delivery/expiry writes in one commit. `created_at` is the web server's clock: if that
      // runs ahead, a plain now() would break delivered_after_creation, and the link in the mail would never work.
      // Every earlier attempt was clearly refused: one mail left, so it takes one place in the daily budget.
      const oneMail = marker?.counted && marker.previous === null;
      await queries.query(
        `UPDATE event_outbox
            ${waits ? "SET attempts = 0" : `SET delivered_at = greatest(now(), created_at)${oneMail ? ", attempts = 1" : ""}`},
                purge_at = GREATEST(purge_at, now() + interval '24 hours')
          WHERE id = $1`,
        [row.id],
      );
      await queries.query("COMMIT");
      if (resolution.repeated) result.dropped += 1;
      else if (sendStarted) {
        if (result.delivered) usualMailMs = performance.now() - started;
        result.delivered += 1;
      } else result.reconciled += 1;
    } catch (error) {
      if (providerAccepted) result.uncertain += 1;
      // A query timeout can leave SQL in flight: do not queue ROLLBACK behind
      // it. Destroy the owned connection. That is not proof of remote SQL
      // cancellation or of the outcome of an unacknowledged COMMIT.
      if (!poisoned) {
        try {
          await withinBudget(() => db.query("ROLLBACK"), deadline,
            DRAIN_DB_TIMEOUT_MS, "query", () => { poisoned = true; });
        } catch {
          poisoned = true;
        }
      }
      console.error("outbox drain aborted", errorName(error));
      reportError(error, "/api/mail");
      result.aborted = true;
    } finally {
      db.release(poisoned ? true : undefined);
    }
    if (result.aborted) {
      if (marker && !sendStarted) await clearUnusedMarker(pool, marker, deadline);
      break;
    }
  }

  // The summary of deferred lead notes goes LAST: every data-request mail and
  // every instant lead note above has had its turn first, so a lead flood can
  // never delay a data request's verification mail.
  // Skipped without touching the database when the opening count saw none.
  // An alert row (raiseAlert) is also a reason: a data-request deferral or a
  // refused request/lead needs the warning mail with no deferred lead at all.
  if (
    !result.aborted && deliverable.includes("lead_internal_route") &&
    ((before.deferred ?? 0) > 0 || (before.alerts ?? 0) > 0)
  ) {
    summaryHeld = await sendLeadDigest(pool, transport, result, deadline, workDeadline, counting, leaseOwner);
  }

  try {
    const after = await pending();
    result.remaining = after.deliverable;
    result.dead = after.dead;
    result.held = after.held ?? null;
    result.retrying = after.retrying ?? null;
    result.deferred = after.deferred ?? null;
    result.deferredRequests = after.deferred_requests ?? null;
    // Visible sign in the log (fixed text, no personal data): requests waiting
    // for a free mail place are never silent.
    if ((after.deferred_requests ?? 0) > 0) {
      console.warn("data requests waiting for mail budget: verification mails deferred");
    }
    // A request that used up its attempts will never be mailed. The summary
    // names it too, but that mail needs the alert row and can itself fail, so
    // this fixed line is the floor (review N-1).
    if ((after.dead_requests ?? 0) > 0) {
      console.error("data requests could not be mailed within the retry limit");
    }
    // YL-061b: no exhausted row is silent. Recovery: docs/operations/mail-recovery.md.
    if ((after.dead ?? 0) > 0) {
      console.error("queued mail exhausted its retry limit: operator recovery needed");
    }
    result.staffNoticeOverdue = after.notice_overdue ?? false;
    if (result.staffNoticeOverdue) {
      console.error("a note about a verified data request has waited longer than a day");
    }
    if (result.quotaStuck) {
      console.error("queued mail has waited more than two days for room in the mail quota");
    }
    if ((after.held ?? 0) > 0) {
      console.error("queued mail is held: a send was started and its outcome is unknown, operator check needed");
    }
  } catch (error) {
    result.aborted = true; // Preserve completed counts; unknown remains null.
    noteConnectFailure(result, error);
  }
  return result;
}

/**
 * YL-063: the provider's own word about the staff notices, already checked for its signature. "Delivered" ends the row.
 * "Refused" (bounced or dropped after it was accepted) makes it a held row, also when it was thought delivered: every
 * run reports it until an operator releases it. Word about another send than the row's last one changes nothing, and
 * neither does the same word twice. A refusal wins over a "delivered" that comes late: it has a count of its own, as a
 * fifth attempt with a lost answer stands at MAX_ATTEMPTS and may still turn out to be delivered.
 */
export async function settleMailEvents(pool: ClientSource, events: readonly MailEvent[]): Promise<{ delivered: number; refused: number }> {
  const deadline = performance.now() + 5 * DRAIN_DB_TIMEOUT_MS;
  const db = await acquireClient(pool, deadline, DRAIN_DB_TIMEOUT_MS); // The provider waits for this answer.
  let done = false;
  try {
    const queries = boundedQueries(db, deadline, () => {});
    const settle = async (kind: MailEvent["kind"], set: string, open: string) => {
      const some = events.filter((event) => event.kind === kind);
      if (!some.length) return 0;
      const { rowCount } = await queries.query(
        `UPDATE event_outbox AS o SET ${set}
           FROM unnest($1::uuid[], $2::timestamptz[]) AS said (id, mark)
          WHERE o.id = said.id AND o.event_type = '${PARKED_STAFF_NOTICE_EVENT}' AND ${open}
            AND o.send_started_at = said.mark`,
        [some.map((event) => event.outboxId), some.map((event) => event.mark)]);
      return rowCount ?? 0;
    };
    await queries.query(BEGIN_BOUNDED);
    const delivered = await settle("delivered",
      "delivered_at = greatest(now(), o.created_at), purge_at = GREATEST(purge_at, now() + interval '24 hours')",
      `o.delivered_at IS NULL AND o.attempts <= ${MAX_ATTEMPTS}`);
    const refused = await settle("refused", `delivered_at = NULL, attempts = ${MAX_ATTEMPTS + 1}`,
      `(o.delivered_at IS NOT NULL OR o.attempts <= ${MAX_ATTEMPTS})`);
    await queries.query("COMMIT");
    done = true;
    return { delivered, refused };
  } finally {
    db.release(done ? undefined : true);
  }
}

/**
 * ONE summary mail for every lead whose instant note was deferred, at most
 * once per LEAD_DIGEST_INTERVAL_HOURS (WEB-059 P4b).
 *
 * Deferred leads are stored normally and each owns an outbox row marked
 * `deferred`, which the one-by-one claim above never touches. Here they are
 * counted, mailed as a single message to our own inbox, and stamped delivered
 * together in ONE commit. Per-lead rows (rather than one global row) mean an
 * erased lead takes its own row with it and simply drops out of the count.
 *
 * The interval is read from the stamps themselves (the newest delivered
 * deferred row; a held summary counts as sent), so it needs no extra table and survives restarts. A worker
 * that cannot take the advisory lock does nothing: another one is on it.
 *
 * Visible signs: the message carries a warning line whenever a storage
 * ceiling or the data-request bucket is at its limit (computed from the
 * stored rows, so the warning is true even if the moment passed), and the
 * run logs a fixed line.
 *
 * True: the summary is due and has something to say, but the mail quota has no room for it.
 */
async function sendLeadDigest(
  pool: ClientSource,
  transport: MailTransport,
  result: DrainResult,
  deadline: number,
  workDeadline: number,
  counting: boolean,
  leaseOwner?: string,
): Promise<boolean> {
  if (workDeadline - performance.now() < MIN_ROW_BUDGET_MS) {
    result.budgetExhausted = true;
    return false;
  }
  let db: PoolClient;
  try {
    db = await acquireClient(pool, workDeadline);
  } catch (error) {
    result.aborted = true;
    noteConnectFailure(result, error);
    return false;
  }
  let poisoned = false;
  let providerAccepted = false;
  let sendStarted = false;
  let marker: Marker | undefined;
  const queries = boundedQueries(db, workDeadline, () => { poisoned = true; });
  try {
    await queries.query(BEGIN_BOUNDED);
    const lock = await queries.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked",
      [DIGEST_LOCK_KEY],
    );
    if (!lock.rows[0]?.locked) {
      await queries.query("COMMIT");
      return false;
    }

    const { room } = await openMailRoom(queries);

    // A deferred note whose lead was erased has nothing left to report.
    const orphans = await queries.query(
      `DELETE FROM event_outbox o
        WHERE o.event_type = 'lead_internal_route' AND o.delivered_at IS NULL
          AND o.${IS_DEFERRED} AND o.${NOT_ALERT}
          AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.id = o.aggregate_id)`,
    );
    result.dropped += orphans.rowCount ?? 0;

    const interval = await queries.query<{ due: boolean }>(
      `SELECT coalesce(max(coalesce(delivered_at, send_started_at)) <= now() - interval '1 hour' * $1, true) AS due
         FROM event_outbox
        WHERE event_type = 'lead_internal_route' AND ${IS_DEFERRED}`,
      [LEAD_DIGEST_INTERVAL_HOURS],
    );
    if (!interval.rows[0]?.due) {
      await queries.query("COMMIT");
      return false;
    }

    const waiting = await queries.query<{ id: string; is_alert: boolean }>(
      `SELECT id, (${IS_ALERT}) AS is_alert FROM event_outbox
        WHERE event_type = 'lead_internal_route' AND delivered_at IS NULL AND send_started_at IS NULL
          AND attempts < $1 AND ${IS_DEFERRED}
        ORDER BY created_at, id
        FOR UPDATE`,
      [MAX_ATTEMPTS],
    );
    if (!waiting.rowCount) {
      await queries.query("COMMIT");
      return false;
    }
    if (room && room.freeAt("summary") !== null) {
      await queries.query("COMMIT");
      return true;
    }
    const ids = waiting.rows.map((r) => r.id);

    const pressure = await queries.query<{
      leads_window: number;
      requests_window: number;
      deferred_requests: number;
      stale_requests: number;
      expired_requests: number;
      dead_requests: number;
    }>(
      `SELECT
         (SELECT count(*) FROM leads WHERE created_at > now() - interval '24 hours')::int AS leads_window,
         ${takenRequests("> now() - interval '24 hours'")} AS requests_window,
         (SELECT count(*) FROM event_outbox
           WHERE delivered_at IS NULL AND send_started_at IS NULL AND attempts < $1 AND ${IS_REQUEST_DEFERRED})::int AS deferred_requests,
         (SELECT count(*) FROM event_outbox
           WHERE delivered_at IS NULL AND attempts < $1 AND ${IS_REQUEST_MAIL}
             AND created_at < now() - interval '1 hour' * $2)::int AS stale_requests,
         (SELECT count(*) FROM data_requests
           WHERE verification_state = 'expired' AND verification_expires_at IS NULL)::int AS expired_requests,
         (SELECT count(*) FROM event_outbox
           WHERE delivered_at IS NULL AND attempts >= $1
             AND ${IS_REQUEST_MAIL})::int AS dead_requests`,
      [MAX_ATTEMPTS, DATA_REQUEST_STALE_HOURS],
    );
    const warnings: string[] = [];
    if ((pressure.rows[0]?.leads_window ?? 0) >= LEAD_DAILY_ROW_CAP) {
      warnings.push("UYARI: günlük başvuru depolama tavanı doldu, yeni başvurular reddediliyor");
    }
    if ((pressure.rows[0]?.requests_window ?? 0) >= DATA_REQUEST_DAILY_ROW_CAP) {
      warnings.push("UYARI: veri talebi günlük depolama tavanı doldu, yeni talepler reddediliyor (429 + iletişim adresi)");
    }
    // A full mail bucket loses no request: it is stored and its mail waits.
    const deferredRequests = pressure.rows[0]?.deferred_requests ?? 0;
    if (deferredRequests > 0) {
      warnings.push(`UYARI: ertelenmiş veri talebi: ${deferredRequests}`);
    }
    // A request that waited past DATA_REQUEST_STALE_HOURS, and one whose queue
    // life ran out with no mail ever sent (that row is purged with its request,
    // so this count is only the not-yet-purged part: the drain also logs it).
    const staleRequests = pressure.rows[0]?.stale_requests ?? 0;
    if (staleRequests > 0) {
      warnings.push(`UYARI: ${DATA_REQUEST_STALE_HOURS} saatten uzun bekleyen veri talebi: ${staleRequests}`);
    }
    const deadRequests = pressure.rows[0]?.dead_requests ?? 0;
    if (deadRequests > 0) {
      warnings.push(`UYARI: doğrulama maili gönderilemeyen (deneme hakkı bitti) veri talebi: ${deadRequests}`);
    }
    const expiredRequests = pressure.rows[0]?.expired_requests ?? 0;
    if (expiredRequests > 0) {
      warnings.push(`UYARI: doğrulama maili hiç gönderilemeden süresi dolan veri talebi: ${expiredRequests}`);
    }
    if (room && (room.freeAt("verification") !== null || room.freeAt("note") !== null)) {
      warnings.push("UYARI: posta kotası doldu, bekleyen postalar yer açılınca gidecek");
    }
    // The alert row itself is not a lead.
    const count = waiting.rows.filter((r) => !r.is_alert).length;
    const summary = count > 0
      ? `${count} başvurunun anlık bildirimi bütçe dolduğu için ertelendi (özet)`
      : "uyarı özeti (ertelenmiş başvuru yok)";
    const internalRoute = resolveMailIdentity().internalRoute;
    if (!internalRoute.ready) {
      await queries.query("COMMIT");
      return false; // Address configuration is checked per run; nothing to attempt.
    }

    const deliveryWriteBudgetMs = 2 * DRAIN_DB_TIMEOUT_MS;
    if (!roomToSend(workDeadline, deliveryWriteBudgetMs)) {
      await queries.query("COMMIT");
      result.budgetExhausted = true;
      return false;
    }
    if (leaseOwner) await renewDrainLease(queries, leaseOwner);
    marker = await setMarker(queries, ids, counting ? COUNTED_AS.summary : null);
    if (!(await commitMarkerAndLock(queries, ids))) {
      await queries.query("COMMIT");
      await freeQuotaPlace(queries, marker);
      return false;
    }
    const controller = new AbortController();
    try {
      await withinBudget(() => {
        sendStarted = true;
        return transport.send({
          outboxId: ids[0], eventType: "lead_internal_route",
          to: internalRoute.value.address, locale: STAFF_PROCESS_LOCALE, displayLocale: null,
          data: {
            digest: true,
            receiptId: "YL-OZET",
            route: "digest",
            intent: [summary, ...warnings].join(" · "),
            count: String(count),
            ...(warnings.length ? { warning: warnings.join(" · ") } : {}),
          },
        }, { signal: controller.signal });
      }, workDeadline - deliveryWriteBudgetMs, SEND_TIMEOUT_MS, "send", () => { controller.abort(); });
      providerAccepted = true;
    } catch (error) {
      if (!sendStarted) {
        result.budgetExhausted = true;
        throw error;
      }
      const uncertain = !(error instanceof MailProviderRejectionError) || error.ambiguous;
      reportError(error, "/api/mail");
      if (uncertain) result.uncertain += 1;
      // Same rule as the one-by-one path: a provider 429/5xx spends no attempt,
      // so an outage cannot retire every deferred lead and the alert row.
      const transient = !uncertain && error.transient;
      await recordUnsent(queries, ids, uncertain ? "uncertain" : transient ? "transient" : "rejected", marker);
      if (transient) result.transient += 1;
      result.failed += 1;
      if (uncertain) result.aborted = true;
      return false;
    }

    // One time for all rows: the quota counts a summary by its distinct times.
    await queries.query(
      `UPDATE event_outbox
          SET delivered_at = greatest(now(), (SELECT max(created_at) FROM event_outbox WHERE id = ANY($1::uuid[]))),
              purge_at = GREATEST(purge_at, now() + interval '24 hours')
        WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    await queries.query("COMMIT");
    result.delivered += 1;
    result.digests += 1;
    // Visible sign in the log as well (fixed text, no personal data).
    console.warn(
      warnings.length
        ? "lead summary mail sent: notification budget was full; storage or quota ceiling WARNING included"
        : "lead summary mail sent: notification budget was full",
    );
  } catch (error) {
    if (providerAccepted) result.uncertain += 1;
    if (!poisoned) {
      try {
        await withinBudget(() => db.query("ROLLBACK"), deadline,
          DRAIN_DB_TIMEOUT_MS, "query", () => { poisoned = true; });
      } catch {
        poisoned = true;
      }
    }
    console.error("lead summary aborted", errorName(error));
    reportError(error, "/api/mail");
    result.aborted = true;
  } finally {
    db.release(poisoned ? true : undefined);
  }
  if (result.aborted && marker && !sendStarted) await clearUnusedMarker(pool, marker, deadline);
  return false;
}
