import { createHash, randomBytes } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import type { Locale } from "@/i18n/locales";
import type { ProcessLocale } from "@/i18n/process-locale";
import { storableDisplayLocale } from "@/server/display-locale";
import {
  admitLead,
  DEFERRED_PAYLOAD_KEY,
  lockMailAdmission,
  quotaTables,
  raiseAlert,
  StorageCapExceededError,
} from "@/server/mail-admission";
import { errorName, refusedByDatabase, sqlState } from "@/server/error-report";
import { connectLimitMs } from "@/server/connect-within";
import { type Asking, beginWithin, together } from "@/server/together";

/**
 * Lead capture.
 *
 * Unlike `attributions`, this handles personal data on purpose — a lead is a
 * name, an address and a message, and the point is to reply to a person. The
 * protections are therefore different in kind from 0001's "no PII by
 * construction": the notice that was read recorded beside the record, a retention date
 * written at insert time, and redaction at every log site.
 */

/**
 * The version of the notice THIS SERVER shows, recorded as the one that
 * was read.
 *
 * Taking it from the request defeated the whole design argument: the
 * row exists to answer "which notice did they read", and a version the caller
 * names proves nothing — any client could post "1970-01-01" and the database
 * would record the reading of a notice that never existed. It is pinned here and
 * tied to the /privacy copy; whatever the client sends is ignored.
 */
export { CURRENT_NOTICE_VERSION } from "@/lib/consent";
import { CURRENT_NOTICE_VERSION } from "@/lib/consent";

export type LeadIntent = "product" | "studio" | "partnership" | "press" | "privacy";

export type LeadInput = {
  name: string;
  email: string;
  company?: string;
  intent: LeadIntent;
  productSlug?: string;
  message: string;
  locale: ProcessLocale;
  /** The language of the page, if the caller said it. Never derived from `locale`. */
  displayLocale?: Locale;
  /**
   * Optional override for tests. Production always records
   * CURRENT_NOTICE_VERSION; a version chosen by the submitter would make the
   * record unable to answer "which one".
   */
  noticeVersion?: string;
};

/**
 * `deferred` is present (true) only when the daily instant-note budget was
 * full: the lead IS stored, and its note reaches us in the next summary mail.
 * It is for logs and tests; callers never show it to the visitor.
 */
export type LeadResult = { receiptId: string; deferred?: true };

/**
 * A short, quotable identifier derived from the row.
 *
 * Derived rather than random so it can be looked up from the id alone, and
 * so re-deriving it never produces a second "stable" reference to the same
 * lead. Uppercase hex is unambiguous when someone reads it back over email.
 */
export function receiptIdFor(leadId: string): string {
  return `YL-${leadId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/**
 * A receipt number for a submission that was NOT stored (the honeypot). Same
 * shape and the same randomness as a real one (`receiptIdFor` takes the first
 * 8 hex digits of a random v4 UUID), so the two cannot be told apart.
 */
export function decoyReceiptId(): string {
  return `YL-${randomBytes(4).toString("hex").toUpperCase()}`;
}

/**
 * Content-and-day hash, stored UNIQUE.
 *
 * Deduplication is resolved by the database, not by a check-then-insert in
 * the application: two rapid submissions race, and the loser would otherwise
 * create a second lead and a second receipt for one person. The day key
 * remains the database uniqueness backstop; the transaction also recognizes
 * matching content within 24 hours so midnight does not break retries.
 */
function productScope(input: Pick<LeadInput, "intent" | "productSlug">): string | null {
  return input.intent === "product" ? input.productSlug?.trim() || null : null;
}

export function dedupeKey(
  input: Pick<LeadInput, "email" | "message" | "intent" | "productSlug">,
  now: Date,
): string {
  const day = now.toISOString().slice(0, 10);
  return createHash("sha256")
    // Structured fields avoid delimiter ambiguity. The stored product scope
    // must agree with the rolling lookup below, including legacy day hashes.
    .update(JSON.stringify([
      input.email.trim().toLowerCase(), input.message.trim(), input.intent,
      productScope(input), day,
    ]))
    .digest("hex");
}

/**
 * Where a given intent should land internally.
 *
 * A LABEL on the internal notification, not a mailbox: every internal mail
 * goes to the single YULA_LEADS_INTERNAL_ADDRESS. So a new value here routes
 * attention, and cannot silently address mail to a box nobody reads.
 *
 * `studio` used to fall through to the general label. Public Studio answers
 * are anonymous self-report, so they may select this ordinary routing label
 * but can never select the trusted `studio-qualified` metric. A future
 * authenticated reviewer transition must own that separate state change.
 */
export function routeFor(intent: LeadIntent): string {
  switch (intent) {
    case "product":
      return "support";
    case "press":
      return "press";
    case "privacy":
      return "privacy";
    case "studio":
      return "studio";
    default:
      return "merhaba";
  }
}

type Queryable = Pick<PoolClient, "query">;

/** Just enough of a Pool to be swapped in a test. */
export type Connectable = { connect: () => Promise<PoolClient> };

/** Application waiting budgets, not proof of remote SQL cancellation. The database is given the second one too (`beginWithin`). */
export const LEAD_TRANSACTION_BUDGET_MS = 10_000;
export const LEAD_DB_TIMEOUT_MS = 1_000;

class LeadTransactionTimeoutError extends Error {
  constructor(stage: "connect" | "query" | "rollback") {
    super(`lead ${stage} deadline exceeded`);
    this.name = "LeadTransactionTimeoutError";
  }
}

class LeadCommitUncertainError extends Error {
  constructor() {
    super("lead commit outcome is unknown");
    this.name = "LeadCommitUncertainError";
  }
}

// Race one I/O operation, so late settlement cannot resume the transaction.
// The settlement check also covers a delayed timer after event-loop work.
async function withinLeadBudget<T>(
  operation: () => Promise<T>,
  deadline: number,
  stage: "connect" | "query" | "rollback",
  onTimeout: () => void,
): Promise<T> {
  const timeout = () => {
    onTimeout();
    return new LeadTransactionTimeoutError(stage);
  };
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw timeout();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(timeout()), remaining);
      Promise.resolve().then(() => {
        if (performance.now() >= deadline) throw timeout();
        return operation();
      }).then(
        (value) => performance.now() >= deadline ? reject(timeout()) : resolve(value),
        (error) => reject(performance.now() >= deadline ? timeout() : error),
      );
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function acquireLeadClient(pool: Connectable, deadline: number): Promise<PoolClient> {
  let abandoned = false;
  let acquired: PoolClient | undefined;
  let released = false;
  const abandon = () => {
    abandoned = true;
    if (acquired && !released) {
      released = true;
      acquired.release(); // No statement was sent yet, so it serves the next form (YL-110).
    }
  };
  return withinLeadBudget(async () => {
    acquired = await pool.connect();
    if (abandoned || performance.now() >= deadline) {
      abandon();
      throw new LeadTransactionTimeoutError("connect");
    }
    return acquired;
  }, deadline, "connect", abandon);
}

/**
 * Writes the lead, the notice that was read and its one outbox row atomically.
 *
 * One transaction because the failure modes are asymmetric in a way that
 * matters: a mail provider outage must not lose the lead, and a rejected
 * lead must not notify our inbox. Delivery is deliberately NOT inline — the
 * outbox is read by a separate retryable step, so a slow provider cannot
 * hold the request open.
 */
export async function createLead(
  pool: Connectable,
  input: LeadInput,
  { now }: { now: Date },
): Promise<LeadResult> {
  const deadline = performance.now() + LEAD_TRANSACTION_BUDGET_MS;
  // Keep one bounded rollback opportunity after ordinary, settled SQL errors.
  const workDeadline = deadline - LEAD_DB_TIMEOUT_MS;
  const key = dedupeKey(input, now);

  // A DEDICATED connection, not pool.query().
  //
  // pool.query() acquires a connection per statement and releases it, so
  // BEGIN can land on one connection and the INSERT on another — the INSERT
  // then autocommits and the transaction is fiction. Measured against a real
  // Postgres with max:5 and one connection held busy: a row inserted between
  // BEGIN and ROLLBACK SURVIVED the rollback. Sequential queries on an idle
  // pool reuse the same connection, which is why a test can pass while
  // production, under concurrent submissions, splits a lead from its consent.
  const client = await acquireLeadClient(pool, Math.min(workDeadline, performance.now() + connectLimitMs(LEAD_DB_TIMEOUT_MS)));
  let poisoned = false;
  let commitStarted = false;
  const query = <R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) =>
    withinLeadBudget(() => {
      if (text === "COMMIT") commitStarted = true;
      return client.query<R>(text, values);
    }, Math.min(workDeadline, performance.now() + LEAD_DB_TIMEOUT_MS), "query", () => { poisoned = true; });
  // The caller and admission helpers use only the promise/string overload.
  const db: Asking = { query: query as PoolClient["query"], pipeline: client.pipeline };
  /** The database itself refused the row: with it the COMMIT of the same trip, so the outcome is known. */
  let refused = false;
  /** The answer to the COMMIT; its command says "ROLLBACK" when nothing was stored. */
  let ended: { command?: string } | undefined;

  try {
    // YL-092: every form waits for the lock, so the time under it counts for all of them. What needs no lock is asked
    // before it, then everything the lock protects in one trip with it, then the rows and the COMMIT in one trip.
    const [, display, hourly] = await together(db, [
      () => db.query(beginWithin(LEAD_DB_TIMEOUT_MS)),
      () => storableDisplayLocale(db, "leads", input.displayLocale),
      () => quotaTables(db),
    ]);

    // A retry costs no new work and retains its receipt even at capacity.
    // Different content must never be acknowledged as if it had been stored.
    let known: string | undefined;
    const findDuplicate = async () => { known = (await db.query<{ id: string }>(
      `SELECT id FROM leads
        WHERE (dedupe_key = $1 OR (
          created_at > $2::timestamptz - interval '24 hours'
          AND lower(btrim(email)) = lower(btrim($3::text))
          AND message = $4 AND intent = $5
        )) AND product_slug IS NOT DISTINCT FROM $6::text
        ORDER BY created_at DESC LIMIT 1`,
      [key, now, input.email.trim(), input.message.trim(), input.intent, productScope(input)],
    )).rows[0]?.id; };
    // Admission must not depend on address-only history: an anonymous caller
    // could otherwise infer someone else's recent contact activity from 429.
    // The shared daily budgets bound new work for all addresses. A full MAIL
    // budget never refuses a lead (WEB-059 P4b): it only defers the note. Only
    // the storage ceiling refuses (StorageCapExceededError, answered 429).
    const [, , admission] = await together(db, [
      () => lockMailAdmission(db),
      findDuplicate,
      // Known already (only where each question waits for the last): nothing to admit.
      () => known ? null : admitLead(db, now, { hourly, raise: async () => {} }).catch((error: unknown) => {
        if (error instanceof StorageCapExceededError) return error;
        throw error;
      }),
    ]);
    if (known) {
      await db.query("COMMIT");
      return { receiptId: receiptIdFor(known) };
    }
    if (admission instanceof StorageCapExceededError) {
      // Raise the alert row and commit it before refusing so the
      // warning mail goes out although no lead is stored (review O-1).
      // A failure here only loses the alert: the lead is refused
      // either way, and the refusal must stay a 429 with the contact
      // address, not a 503 "uncertain" (review N-4). The connection is
      // destroyed instead of reused.
      try {
        await together(db, [() => raiseAlert(db, now), () => db.query("COMMIT")]);
      } catch {
        poisoned = true;
      }
      commitStarted = false;
      throw admission;
    }

    // ON CONFLICT, not SELECT-then-INSERT.
    //
    // The previous version checked for an existing row and then inserted,
    // which is only atomic when something else happens to serialise it.
    // Measured: with max:5, or across two serverless instances — the normal
    // way two near-simultaneous requests are served — one submitter got a
    // 503 from a unique violation for a lead that HAD been stored. The
    // database resolves the race; the application does not try to.
    //
    // One statement for the lead, the notice that was read and the queue row: all or none, and nothing for a lead that is
    // there already.
    //
    // The payload carries only what delivery needs. The message body is NOT
    // copied here: it already lives on the lead, and duplicating personal
    // data into a queue row would give the same text a second home with its
    // own retention story to get wrong. The receipt number is the one of `receiptIdFor`.
    //
    // ONE job per lead: the notification to OUR inbox. There is deliberately
    // no receipt e-mail to the person (WEB-059 P4, Orchestration decision):
    // the address is typed into an anonymous form and has not been verified,
    // so mailing it would let anyone make us write to a third party and spend
    // the mail budget and sender reputation on it. The person's receipt is the
    // number on screen — `receiptId`, returned below.
    const store = () => db.query<{ id: string }>(
      // retention_until is omitted deliberately: the schema default owns it.
      // Computing it here too meant two sources for one date, and they
      // disagreed by an hour across a DST boundary — `now + 180*24h` in JS
      // versus `now() + interval '180 days'` in Postgres, which is calendar
      // arithmetic. Same class as every other "two lists drift" defect in
      // this task; the fix is to delete one, not to reconcile them.
      `WITH lead AS (
         INSERT INTO leads (name, email, company, intent, product_slug, message, locale, dedupe_key, created_at${display ? ", display_locale" : ""})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9${display ? ",$12" : ""})
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id
       ), consent AS (
         INSERT INTO lead_consents (lead_id, notice_version, accepted_at, lawful_basis)
         SELECT id, $10::text, $9::timestamptz, 'legitimate_interest' FROM lead
       ), note AS (
         INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
         SELECT 'lead_internal_route', id,
                $11::jsonb || jsonb_build_object('receiptId', 'YL-' || upper(left(replace(id::text, '-', ''), 8))), $9::timestamptz
           FROM lead
       )
       SELECT id FROM lead`,
      [
        input.name.trim(),
        input.email.trim(),
        input.company?.trim() || null,
        input.intent,
        productScope(input),
        input.message.trim(),
        input.locale,
        key,
        now,
        input.noticeVersion ?? CURRENT_NOTICE_VERSION,
        JSON.stringify({
          route: routeFor(input.intent),
          intent: input.intent,
          // A deferred row is never mailed on its own: the drain folds all
          // of them into ONE summary (at most one per 24 h).
          ...(admission === "deferred" ? { [DEFERRED_PAYLOAD_KEY]: true } : {}),
        }),
        ...(display ? [display] : []),
      ],
    ).catch((error: unknown) => {
      refused = refusedByDatabase(error);
      throw error;
    });
    const [inserted] = await together(db, [store, () => db.query("COMMIT").then((answer) => { ended = answer; })]);
    if (ended?.command === "ROLLBACK") throw new Error("the lead was not committed");
    if (!inserted.rows[0]) {
      commitStarted = false; // Answered, and nothing was written.
      // Someone else won the race with the identical submission. Return
      // THEIR receipt rather than an error: from the person's point of view
      // their message did arrive, once.
      const existing = await db.query(
        "SELECT id FROM leads WHERE dedupe_key = $1 AND product_slug IS NOT DISTINCT FROM $2::text",
        [key, productScope(input)],
      );
      if (!existing.rows[0]) throw new Error("lead dedupe record is unavailable");
      return { receiptId: receiptIdFor(existing.rows[0].id) };
    }
    const leadId = inserted.rows[0].id;
    return admission === "deferred"
      ? { receiptId: receiptIdFor(leadId), deferred: true }
      : { receiptId: receiptIdFor(leadId) };
  } catch (error) {
    // A missing COMMIT acknowledgement cannot be turned into a known failure
    // by issuing ROLLBACK. Close this client and let the existing API/client
    // unavailable/uncertain path reconcile a same-content retry.
    // A refused lead is a known failure only when the COMMIT was answered, or was never sent (one question after the other).
    if (commitStarted && ended?.command !== "ROLLBACK" && !(refused && (ended || !db.pipeline))) {
      poisoned = true;
      throw new LeadCommitUncertainError();
    }
    // Do not queue ROLLBACK behind a query/lock that ignored its timeout.
    // Destroying our client is not a claim of confirmed server cancellation.
    if (poisoned) throw error;
    // A failed ROLLBACK leaves the connection in an aborted transaction.
    // Returning it to the pool hands the next caller a broken one, so it is
    // destroyed instead. BEGIN is inside the try for the same reason: a
    // BEGIN that throws on a server-closed connection previously skipped the
    // finally entirely and leaked the client permanently — at max:1 that
    // bricks the instance.
    let rollbackFailed = false;
    await withinLeadBudget(() => client.query("ROLLBACK"),
      Math.min(deadline, performance.now() + LEAD_DB_TIMEOUT_MS),
      "rollback", () => { poisoned = true; }).catch(() => {
      rollbackFailed = true;
    });
    poisoned = rollbackFailed;
    if (rollbackFailed) {
      const transactionError = new Error("lead transaction rollback failed");
      transactionError.name = "LeadTransactionError";
      throw transactionError;
    }
    throw error;
  } finally {
    client.release(poisoned ? true : undefined);
  }
}

/**
 * Deletes leads past their retention date. Consents follow by cascade.
 * Returns the count so a scheduled run can be observed rather than assumed.
 */
export async function purgeExpiredLeads(db: Queryable, now: Date): Promise<number> {
  const result = await db.query("DELETE FROM leads WHERE retention_until <= $1", [now]);
  return result.rowCount ?? 0;
}

/**
 * The mail drain commits `send_started_at` before it calls the provider (migration 0015) and is done well within a
 * minute. A marker younger than two minutes is a mail that may be leaving right now: it and its request wait for the
 * next run. An older one is a held mail: it lives no longer than any other and goes with its request when that is due.
 */
export const MAIL_LEAVING = "coalesce(outbox.delivered_at IS NULL AND outbox.send_started_at > now() - interval '2 minutes', false)";

/**
 * Deletes outbox rows past their own retention, except a mail that may be leaving right now.
 *
 * Separate from the lead purge because an outbox row is not owned by a lead
 * — `aggregate_id` also points at data requests, so there is no single
 * foreign key to cascade from. Without this, purging a lead left its queue
 * rows behind indefinitely, which is exactly the "second home with its own
 * retention story" the payload design was written to avoid.
 */
export async function purgeExpiredOutbox(db: Queryable, now: Date): Promise<number> {
  const result = await db.query(`DELETE FROM event_outbox AS outbox WHERE purge_at <= $1 AND NOT ${MAIL_LEAVING}`, [now]);
  return result.rowCount ?? 0;
}

/**
 * What may be written to a log when a lead write fails.
 *
 * A function rather than an inline console.error so it can be tested with a
 * REAL driver error. The previous test pointed at a missing table, whose
 * 42P01 error contains no personal data at all — so `console.error(…, error)`
 * survived as a mutant and the redaction was never actually exercised.
 *
 * The error that does carry PII is a CHECK violation: pg puts the entire
 * failing row in `detail` ("Failing row contains (…, Kaan,
 * kaan.kocak@example.com, …, secret plans, …)"), and util.inspect — which is
 * what console.error(err) prints — exposes it. Only a name from the
 * fixed list and a well-formed SQLSTATE leave this function (YL-078).
 */
export function redactWriteFailure(error: unknown): string {
  const code = sqlState(error);
  return code ? `${errorName(error)}(${code})` : errorName(error);
}
