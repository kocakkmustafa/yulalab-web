import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import type { Locale } from "@/i18n/locales";
import { type ProcessLocale, UNSTATED_PROCESS_LOCALE } from "@/i18n/process-locale";
import { storableDisplayLocale } from "@/server/display-locale";
import {
  admitDataRequest,
  DEFERRED_REQUEST_PAYLOAD_KEY,
  lockMailAdmission,
  quotaTables,
  raiseAlert,
  REPEATED_REQUEST_PAYLOAD_KEY,
  takenRequests,
} from "@/server/mail-admission";
import { MAIL_LEAVING } from "@/server/leads";
import { refusedByDatabase } from "@/server/error-report";
import { INTAKE_ANSWER_TIMEOUT_MS } from "@/server/db";
import { beginWithin, together } from "@/server/together";
import {
  deriveDataRequestToken,
  dataRequestTokenKeyring,
  hashDataRequestToken,
  isDataRequestToken,
} from "@/server/data-request-token";

/**
 * Access, correction and deletion requests.
 *
 * The whole design turns on one point: acting on an unverified "delete my
 * data" is itself a way to delete somebody else's. A submission may only
 * create a `pending` row; the token that proves ownership of the address is
 * a capability, so it is hashed at rest, time-limited, and spent on use.
 */

export type DataRequestType = "access" | "delete" | "correct";

/**
 * The products a request can name (WEB-061 d1). Ostinato is covered by "motion".
 * The route validates against this list; the column (migration 0011) has no CHECK,
 * so adding a product is a code change only.
 */
export const DATA_REQUEST_PRODUCTS = ["lifeos", "motion"] as const;
export type DataRequestProduct = (typeof DATA_REQUEST_PRODUCTS)[number];

export function isDataRequestProduct(value: unknown): value is DataRequestProduct {
  return typeof value === "string" && (DATA_REQUEST_PRODUCTS as readonly string[]).includes(value);
}

export type DataRequestInput = {
  email: string;
  requestType: DataRequestType;
  locale?: ProcessLocale;
  /** The language of the page, if the caller said it. Never derived from `locale`. */
  displayLocale?: Locale;
  /**
   * Optional. Absent = the request is stored exactly as before (the statement does not
   * mention the column, so it also works before migration 0011 is applied).
   */
  product?: DataRequestProduct;
};

/** How long a verification link stays usable. */
export const VERIFICATION_WINDOW_HOURS = 24;
export const VERIFICATION_QUEUE_RETENTION_DAYS = 30;
export const DATA_REQUEST_RETENTION_DAYS = 30;
/**
 * WEB-205 / WEB-206: the ceiling for a request that is verified but never completed. Measured from
 * created_at; after this many days the purge deletes it like any other request past purge_at. The founder
 * decided 90 days on 2026-12-21. Every place that states or uses it, and every exception, is listed in
 * tests/data-request-retention-ceiling.test.ts, which fails when one of them drifts.
 */
export const VERIFIED_OPEN_REQUEST_MAX_DAYS = 90;

/**
 * SQL: a verified, not completed request still inside the ceiling (it must be kept). `alias` is the
 * table alias ("" for none); `asOf` and `days` are the placeholders of the as-of instant and the ceiling.
 */
function protectedOpenRequest(alias: string, asOf: string, days: string): string {
  const a = alias ? `${alias}.` : "";
  return `(${a}verification_state = 'verified' AND ${a}completed_at IS NULL AND ${a}created_at + interval '1 day' * ${days} > ${asOf})`;
}
/** One open request per address, type and product can enqueue one message in this window. */
export const DATA_REQUEST_RECIPIENT_COOLDOWN_HOURS = 24;
/** A deployment-wide rolling window, enforced under one transaction lock. */
export const DATA_REQUEST_GLOBAL_WINDOW_MINUTES = 60;
export const DATA_REQUEST_GLOBAL_WINDOW_LIMIT = 100;

export class DataRequestCapacityError extends Error {
  /** `mail_quota`: the provider's mail quota has no room for days (YL-062); `storage`: our own ceilings. */
  constructor(readonly reason: "storage" | "mail_quota" = "storage") {
    super("data request durable capacity exhausted");
    this.name = "DataRequestCapacityError";
  }
}

/** The connection broke or the time ran out after the COMMIT was sent: the request may be stored or not. */
export class DataRequestCommitUncertainError extends Error {
  constructor() {
    super("data request commit outcome is unknown");
    this.name = "DataRequestCommitUncertainError";
  }
}

export function normalizeDataRequestEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * sha256 hex. Not a password hash — the token is 32 random bytes, so there
 * is no dictionary to stretch against; the point is only that a database
 * read cannot be turned into the ability to verify someone else's request.
 */
export function hashToken(token: string): string {
  return hashDataRequestToken(token);
}

type Queryable = Pick<PoolClient, "query">;
export type Connectable = { connect: () => Promise<PoolClient> };

export type CreateResult = {
  /** Returned once, to be mailed. Never stored, never logged. */
  token: string;
  /** True when the mail bucket was full: stored, its verification mail waits. */
  deferred?: true;
};

export async function createDataRequest(
  pool: Connectable,
  input: DataRequestInput,
  { now }: { now: Date },
): Promise<CreateResult> {
  const normalizedEmail = normalizeDataRequestEmail(input.email);
  const requestId = randomUUID();
  const keyring = dataRequestTokenKeyring();
  const key = keyring.current;
  const token = deriveDataRequestToken(requestId, normalizedEmail, key.secret);
  const queueExpiresAt = new Date(
    now.getTime() + VERIFICATION_QUEUE_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );
  const purgeAt = new Date(
    now.getTime() + DATA_REQUEST_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );

  const db = await pool.connect();
  let poisoned = false;
  let storing = false;
  /** What the database said to the COMMIT: "COMMIT", or "ROLLBACK" when it had refused something before. */
  let ended: string | undefined;
  try {
    // YL-092: every form waits for the lock, so the time under it counts for all of them. What needs no lock is asked
    // before it, then everything the lock protects in one trip with it, then the rows and the COMMIT in one trip.
    const [, display, hourly] = await together(db, [
      () => db.query(beginWithin(INTAKE_ANSWER_TIMEOUT_MS)),
      () => storableDisplayLocale(db, "data_requests", input.displayLocale),
      () => quotaTables(db),
    ]);

    // The lock of all forms (lockMailAdmission) is transaction-scoped and lives in PostgreSQL, so separate pools, processes
    // and serverless instances share one decision, also about one address: a lock per address could only be taken by the
    // form that holds this one, and where each question waits for the last it cost all others a trip more (YL-092).

    // CAPACITY does not look at the address (WEB-059 P4b review O-2): at a
    // ceiling everyone gets the same refusal, so an answer cannot tell a caller
    // that an address has a recent request. And a repeated form takes a place
    // like a new one (YL-092), so the NEXT answer cannot tell it either. The data requests' OWN mail bucket
    // (60/day): lead traffic cannot spend it. A full bucket does not lose the
    // request: it is stored and its verification mail waits ("deferred"), up to
    // a bounded queue; past the queue, the storage ceiling or the hourly limit
    // the request is refused (429 + contact in the route), never 202.
    let alert = false;
    const countHour = () => db.query<{ accepted: number }>(
      `SELECT ${takenRequests(">= $1::timestamptz - interval '1 minute' * $2")} AS accepted`,
      [now, DATA_REQUEST_GLOBAL_WINDOW_MINUTES],
    );

    // A duplicate is an OPEN request of the same address, type and product (YL-064b); "no product" is a
    // scope of its own, so a general deletion is never answered by a LifeOS or Motion one. A completed or
    // expired request, or one whose link has run out, answers nobody any more: filing again is stored. An
    // address still gets at most 5 requests stored per 24 h (deletion: general + 2 products,
    // access, correction), one mail each, or up to 5 while the provider's answers are lost (YL-061c3); one more needs a request its owner verified and staff completed. A request
    // whose mail is stuck stays open: its row is kept, the drain repeats or reports it and an operator releases the
    // mail (docs/operations/mail-recovery.md). The product is read through to_jsonb because the column
    // exists only from migration 0011 on.
    const findOpen = () => db.query<{
      id: string;
      verification_token_key_id: string | null;
    }>(
      `SELECT id, verification_token_key_id
         FROM data_requests
        WHERE lower(btrim(email)) = $1
          AND request_type = $2
          AND created_at >= $3::timestamptz - interval '1 hour' * $4
          AND to_jsonb(data_requests)->>'product' IS NOT DISTINCT FROM $5::text
          AND completed_at IS NULL
          AND (verification_state = 'verified'
            OR (verification_state = 'pending'
              AND (verification_expires_at IS NULL OR verification_expires_at > $3)))
        ORDER BY created_at DESC
        LIMIT 1`,
      [normalizedEmail, input.requestType, now, DATA_REQUEST_RECIPIENT_COOLDOWN_HOURS, input.product ?? null],
    );
    const [, admission, capacity, existing] = await together(db, [
      () => lockMailAdmission(db),
      () => admitDataRequest(db, now, { hourly, raise: async () => { alert = true; } }), countHour, findOpen,
    ]);
    const full = admission === "refused" || admission === "quota_full";
    const hourFull = !full && (capacity.rows[0]?.accepted ?? 0) >= DATA_REQUEST_GLOBAL_WINDOW_LIMIT;
    const raise = alert || hourFull ? [() => raiseAlert(db, now)] : [];
    if (full || hourFull) {
      // Commit the alert row first: the warning mail must go out even though
      // nothing is stored.
      await together(db, [...raise, () => db.query("COMMIT")]);
      throw new DataRequestCapacityError(admission === "quota_full" ? "mail_quota" : "storage");
    }
    const open = existing.rows[0];
    // The same work for every address: each form writes the place of a mail alone, then the request with its mail, and a
    // savepoint takes one of the two back. For an address with an open request the place stays: nobody is mailed and it
    // says nothing about the person (REPEATED_REQUEST_PAYLOAD_KEY). So this form and the next look alike from outside.

    // The product column exists only from migration 0011 on, the page language from 0019
    // on: a request that names neither keeps the original statement unchanged.
    const values: unknown[] = [
      requestId,
      normalizedEmail,
      input.requestType,
      hashToken(token),
      key.id,
      queueExpiresAt,
      purgeAt,
      now,
    ];
    let extraColumns = "";
    let extraValues = "";
    for (const [column, value] of [["product", input.product], ["display_locale", display]] as const) {
      if (value === undefined) continue;
      extraColumns += `, ${column}`;
      extraValues += `,$${values.push(value)}`;
    }
    // The payload carries the request id, NOT the token. An outbox row with
    // the secret in it would be a second copy under a different retention
    // with nobody watching — the same reasoning that keeps the lead message
    // body out of the queue.
    // The drain sends a deferred request's mail when a place frees up
    // and counts it in the "ertelenmiş veri talebi" line (mail.ts).
    const waits = admission === "deferred" ? { [DEFERRED_REQUEST_PAYLOAD_KEY]: true } : {};
    const payload = values.push(JSON.stringify({
      locale: input.locale ?? UNSTATED_PROCESS_LOCALE,
      tokenKeyId: key.id,
      ...waits,
    }));
    const takePlace = () => db.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
       VALUES ('data_request_verification', $1, $2::jsonb, $3)`,
      [randomUUID(), JSON.stringify({ [REPEATED_REQUEST_PAYLOAD_KEY]: true, ...waits }), now],
    );
    // One statement: the request and its mail are stored together or not at all, whatever becomes of the questions around it.
    const storeRequest = () => db.query(
      `WITH request AS (
         INSERT INTO data_requests (
           id, email, request_type, verification_state, verification_token_hash,
           verification_token_key_id, verification_queue_expires_at, purge_at, created_at${extraColumns}
         )
         VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,$8${extraValues})
         RETURNING id, created_at
       )
       INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
       SELECT 'data_request_verification', id, $${payload}::jsonb, created_at FROM request`,
      values,
    );
    const only = (name: string, stays: boolean) => `${stays ? "RELEASE" : "ROLLBACK TO"} SAVEPOINT ${name}`;
    // One of the two rows is taken back anyway. In one trip its savepoint heals a refusal of it too, and the COMMIT stores all
    // that was to be stored: the person must not hear that it failed. Every other error counts, also one of the driver itself.
    const row = (ask: () => Promise<unknown>, stays: boolean) => () => (stays || !db.pipeline ? ask() : ask().catch(() => undefined));
    await together(db, [
      ...raise,
      () => db.query("SAVEPOINT place_only"), row(takePlace, !!open),
      () => db.query(`${only("place_only", !!open)}; SAVEPOINT new_request`), row(storeRequest, !open),
      () => db.query(only("new_request", !open)),
      () => { storing = true; return db.query("COMMIT").then((answer) => { ended = answer.command; }); },
    ]);
    if (ended === "ROLLBACK") throw new Error("the data request was not committed");
    // The HTTP route never exposes a token. The open request's own one keeps the contract for internal
    // callers while the durable effect remains exactly-once (not for an open request that still has the first form of the token).
    const openKey = open?.verification_token_key_id ? keyring.byId.get(open.verification_token_key_id) : undefined;
    const answer = deriveDataRequestToken(open?.id ?? requestId, normalizedEmail, openKey?.secret ?? key.secret);
    return !open && admission === "deferred" ? { token: answer, deferred: true } : { token: answer };
  } catch (error) {
    // Only the answer to the COMMIT says how it ended. An error in its place, whatever its code (a pooler has codes of its own),
    // leaves it unknown, and no ROLLBACK brings it back. A COMMIT that went through stored nothing of a row the database refused.
    if (storing && ended !== "ROLLBACK" && !(ended === "COMMIT" && refusedByDatabase(error))) {
      poisoned = true;
      throw new DataRequestCommitUncertainError();
    }
    let rollbackFailed = false;
    await db.query("ROLLBACK").catch(() => {
      rollbackFailed = true;
    });
    poisoned = rollbackFailed;
    if (rollbackFailed) {
      const transactionError = new Error("data request transaction rollback failed");
      transactionError.name = "DataRequestTransactionError";
      throw transactionError;
    }
    throw error;
  } finally {
    db.release(poisoned ? true : undefined);
  }
}

export type VerifyResult = { verified: boolean };

/**
 * One of the two functions of migration 0023, or null on a database that does not have them yet (42883): the caller then
 * changes the row itself, as before. Any other error is a real one, a refused right too: it never falls back.
 */
async function requestFunction<T>(db: Queryable, call: string, values: unknown[]): Promise<{ answer: T } | null> {
  try {
    return (await db.query<{ answer: T }>(`SELECT ${call} AS answer`, values)).rows[0];
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "42883") return null;
    throw error;
  }
}

/**
 * Verifies a token.
 *
 * Returns the SAME shape for an unknown token, a malformed one and an
 * expired one. Distinguishing them would turn this into an oracle for which
 * addresses have requests outstanding — which is precisely the information a
 * data-request endpoint must not hand out.
 */
export async function verifyDataRequest(
  db: Queryable,
  token: string,
  { now }: { now: Date },
): Promise<VerifyResult> {
  if (!isDataRequestToken(token)) return { verified: false };

  // The token itself, not its hash: whoever holds this login can read the hash in the table (0023).
  const byFunction = await requestFunction<boolean>(db, "verify_data_request($1::text)", [token]);
  if (byFunction) return { verified: byFunction.answer };

  const hash = hashToken(token);
  // WEB-064: a verified request queues ONE staff notice in the same statement (all or nothing; the
  // partial unique index of migration 0012 makes "once" a property of the table). The queue row
  // names the request and its product (who gets the note depends on it, and the mail role cannot read the column),
  // no address. The product is read through to_jsonb: before 0011 there is no such column. Before 0012 the event type is refused by the CHECK
  // (23514): verification must keep working then, so it falls back to the plain update.
  try {
    const spent = await db.query(
      `WITH spent AS (
         UPDATE data_requests
            SET verification_state = 'verified', verification_token_hash = NULL
          WHERE verification_token_hash = $1
            AND verification_state = 'pending'
            AND verification_sent_at IS NOT NULL
            AND verification_expires_at > $2
          RETURNING id, to_jsonb(data_requests)->>'product' AS product
       ), notice AS (
         INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
         SELECT '${STAFF_NOTICE_EVENT}', id, jsonb_strip_nulls(jsonb_build_object('product', product)), $2 FROM spent
         ON CONFLICT DO NOTHING
         RETURNING 1
       )
       SELECT id FROM spent`,
      [hash, now],
    );
    return { verified: spent.rowCount === 1 };
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "23514")) throw error;
    // WEB-206: the fallback is the old schema (0012 not applied, so the staff notice cannot be queued).
    // One structured line: no token, no address, no request id.
    console.warn(
      JSON.stringify({
        event: "data_request_staff_notice_skipped",
        reason: "event_outbox_type_check_refused",
        code: "23514",
        hint: "migration 0012 not applied: request verified without a staff notice",
      }),
    );
  }
  const spent = await db.query(
    `UPDATE data_requests
        SET verification_state = 'verified', verification_token_hash = NULL
      WHERE verification_token_hash = $1
        AND verification_state = 'pending'
        AND verification_sent_at IS NOT NULL
        AND verification_expires_at > $2
      RETURNING id`,
    [hash, now],
  );
  return { verified: spent.rowCount === 1 };
}

/** Outbox event type of the staff notice (migration 0012). It waits in the queue until STAFF_NOTICE_ENABLED (staff-notice.ts). */
export const STAFF_NOTICE_EVENT = "data_request_staff_notice";

export class DataRequestUnauthorizedError extends Error {
  constructor() {
    super("data request completion refused");
    this.name = "DataRequestUnauthorizedError";
  }
}

/** What the database gets instead of the staff credential; it stores the sha256 of this (db/operations/completion-proof.mjs). */
export function completionProof(credential: string): string {
  return createHash("sha256").update(`yulalab:data-request-completion:${credential}`).digest("hex");
}

/**
 * Completes a verified data request (WEB-064): writes completed_at and the owner id.
 * Its one caller is POST /api/data-request/complete. The caller must present the staff
 * credential (env DATA_REQUEST_COMPLETION_SECRET, compared in constant time) before the instant in
 * DATA_REQUEST_COMPLETION_EXPIRES_AT (YL-064; UTC, `2027-01-31T00:00:00Z`). Unset, wrong or expired is
 * refused the same way, so a deployment without both variables can complete nothing.
 * `product` is the product the caller believes the request is for (null: the request names none); a
 * different one completes nothing.
 * With migration 0023 the database checks a proof of the credential once more and does the change; while no key is
 * stored there, or before 0023, the row is changed here. Returns true when a verified, not yet completed request was
 * completed by this call.
 */
export async function completeDataRequest(
  db: Queryable,
  input: { requestId: string; assignedTo: string; product: DataRequestProduct | null; credential: string },
  { now, env = process.env }: { now: Date; env?: Record<string, string | undefined> },
): Promise<boolean> {
  const secret = env.DATA_REQUEST_COMPLETION_SECRET;
  const a = Buffer.from(input.credential ?? "");
  const b = Buffer.from(secret ?? "");
  if (!secret || a.length !== b.length || !timingSafeEqual(a, b)) throw new DataRequestUnauthorizedError();
  const expiresAt = env.DATA_REQUEST_COMPLETION_EXPIRES_AT ?? "";
  const expiry = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(expiresAt) ? Date.parse(expiresAt) : NaN;
  // Written so that NaN is refused; the day must survive the round trip (Date.parse reads 02-31 as 03-03).
  if (!(expiry > now.getTime()) || new Date(expiry).toISOString().slice(0, 10) !== expiresAt.slice(0, 10)) {
    throw new DataRequestUnauthorizedError();
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.requestId) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(input.assignedTo)) {
    throw new RangeError("invalid completion input");
  }
  const byFunction = await requestFunction<"completed" | "not_completed" | "refused" | "no_key">(
    db,
    "complete_data_request($1::uuid, $2::text, $3::text, $4::text)",
    [input.requestId, input.assignedTo, input.product, completionProof(input.credential)],
  );
  if (byFunction?.answer === "refused") throw new DataRequestUnauthorizedError();
  if (byFunction && byFunction.answer !== "no_key") return byFunction.answer === "completed";
  const done = await db.query(
    `UPDATE data_requests
        SET completed_at = $3, assigned_to = $2
      WHERE id = $1
        AND verification_state = 'verified'
        AND completed_at IS NULL
        AND created_at <= $3
        AND product IS NOT DISTINCT FROM $4
      RETURNING id`,
    [input.requestId, input.assignedTo, now, input.product],
  );
  return done.rowCount === 1;
}

/**
 * Marks pending requests whose window has closed as expired and clears their
 * tokens. Once retention has also elapsed, an outbox-free request is removed
 * in the same statement so verified, expired, and never-sent rows cannot leave
 * residual PII after the outbox purge. Returns the total affected count, so a
 * scheduled run is observable rather than assumed — the failure /api/purge
 * exists to prevent.
 */
export async function purgeExpiredVerifications(db: Queryable, now: Date): Promise<number> {
  try {
    const result = await db.query<{ affected: number }>(
      `WITH expired AS (
         UPDATE data_requests
            SET verification_state = 'expired', verification_token_hash = NULL
          WHERE verification_state = 'pending'
            AND (purge_at IS NULL OR purge_at > $1)
            AND (
              (verification_sent_at IS NOT NULL AND verification_expires_at <= $1)
              OR (verification_sent_at IS NULL AND verification_queue_expires_at <= $1)
            )
          RETURNING id
       ), deleted AS (
         DELETE FROM data_requests AS request
          WHERE request.purge_at <= $1
            AND NOT ${protectedOpenRequest("request", "$1", "$2")}
            AND NOT EXISTS (
              SELECT 1 FROM event_outbox AS outbox
               WHERE outbox.event_type = 'data_request_verification'
                 AND outbox.aggregate_id = request.id
            )
          RETURNING id
       )
       SELECT (
         (SELECT count(*) FROM expired) + (SELECT count(*) FROM deleted)
       )::int AS affected`,
      [now, VERIFIED_OPEN_REQUEST_MAX_DAYS],
    );
    return result.rows[0]?.affected ?? 0;
  } catch (error) {
    // During the fail-closed 0003 -> 0004 rollout the purge cron may run
    // before the additive queue columns exist. Keep the already-accepted
    // 0003 expiry path functional; intake remains unavailable because its
    // INSERT requires the 0004 columns. Any error except undefined_column is
    // a real DB failure and must still abort the purge route.
    if (!(error && typeof error === "object" && "code" in error && error.code === "42703")) {
      throw error;
    }
    const legacy = await db.query(
      `UPDATE data_requests
          SET verification_state = 'expired', verification_token_hash = NULL
        WHERE verification_state = 'pending'
          AND verification_expires_at <= $1`,
      [now],
    );
    return legacy.rowCount ?? 0;
  }
}

export type DataRequestPurgeResult = { expired: number; deleted: number };

/**
 * Runs as the purge role, which may DELETE from event_outbox but holds no UPDATE right there, so `SELECT ... FOR
 * UPDATE` on it is refused (YL-061d); on data_requests it may lock. PostgreSQL checks a row it had to wait for again, on
 * its newest version, but not the rows joined to it. So each step decides only on the rows it locks itself:
 *   1. Mails past their own 30 days. A mail the drain holds is waited for.
 *   2. Lock the waiting requests whose time is over, except where the mail is leaving: the drain must not wait here for
 *      its delivery to be written. One that was verified in that moment is not among them.
 *   3. Expire and count those, with the same exception. A new statement, so it reads every send marker set until
 *      the locks were taken; the drain sets its marker under the same lock, or finds the request expired and sends nothing.
 *   4. Delete requests without a mail.
 * The order (mails, then requests) is the drain's own, so the two cannot deadlock. The advisory lock lets one run of this
 * step go at a time; the manual purge_expired() takes it too (0017).
 */
export async function purgeDataRequestResidue(
  pool: Connectable,
  now: Date,
): Promise<DataRequestPurgeResult> {
  const db = await pool.connect();
  let poisoned = false;
  try {
    await db.query("BEGIN");
    await db.query("SELECT set_config('lock_timeout', '5s', true)");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('yulalab:purge-data-requests', 0))");
    const mails = await db.query<{ id: string }>(
      `DELETE FROM event_outbox AS outbox USING data_requests AS request
        WHERE outbox.event_type = 'data_request_verification' AND request.id = outbox.aggregate_id
          AND request.purge_at <= $1 AND outbox.purge_at <= $1
          AND NOT ${protectedOpenRequest("request", "$1", "$2")}
          AND NOT ${MAIL_LEAVING}
        RETURNING request.id`,
      [now, VERIFIED_OPEN_REQUEST_MAX_DAYS],
    );
    const mailed = mails.rows.map((row) => row.id);
    // A request whose mail went in step 1 is deleted below; if it is still waiting, it counts as expired too.
    const over = await db.query<{ id: string }>(
      `SELECT request.id FROM data_requests AS request
        WHERE request.verification_state = 'pending'
          AND (request.id = ANY($2::uuid[])
            OR CASE WHEN request.verification_sent_at IS NULL THEN request.verification_queue_expires_at
                    ELSE request.verification_expires_at END <= $1)
          AND NOT EXISTS (
            SELECT 1 FROM event_outbox AS outbox
             WHERE outbox.event_type = 'data_request_verification' AND outbox.aggregate_id = request.id
               AND ${MAIL_LEAVING}
          )
        ORDER BY request.id
          FOR UPDATE`,
      [now, mailed],
    );
    const closed = await db.query<{ unsent: boolean }>(
      `UPDATE data_requests AS request
          SET verification_state = 'expired', verification_token_hash = NULL
        WHERE request.id = ANY($1::uuid[]) AND request.verification_state = 'pending'
          AND (request.id = ANY($2::uuid[]) OR EXISTS (
            SELECT 1 FROM event_outbox AS outbox
             WHERE outbox.event_type = 'data_request_verification' AND outbox.aggregate_id = request.id
               AND NOT ${MAIL_LEAVING}
          ))
        RETURNING request.verification_sent_at IS NULL AS unsent`,
      [over.rows.map((row) => row.id), mailed],
    );
    // Only requests without a mail row: those cleared above, and those whose row went at its own 30 days.
    const removed = await db.query(
      `DELETE FROM data_requests AS request
        WHERE request.purge_at <= $1
          AND NOT ${protectedOpenRequest("request", "$1", "$2")}
          AND NOT EXISTS (
            SELECT 1 FROM event_outbox AS outbox
             WHERE outbox.event_type = 'data_request_verification' AND outbox.aggregate_id = request.id
          )`,
      [now, VERIFIED_OPEN_REQUEST_MAX_DAYS],
    );
    const expired = closed.rowCount ?? 0;
    const deleted = removed.rowCount ?? 0;
    await db.query("COMMIT");
    // Behind a full mail quota the drain never claims the row, so nothing else would say it. Fixed text, no personal data.
    if (closed.rows.some((row) => row.unsent)) {
      console.error("data requests expired without a recorded verification mail: legal requests nobody could confirm");
    }
    return { expired, deleted };
  } catch (error) {
    let rollbackFailed = false;
    await db.query("ROLLBACK").catch(() => { rollbackFailed = true; });
    poisoned = rollbackFailed;
    throw error;
  } finally {
    db.release(poisoned ? true : undefined);
  }
}
