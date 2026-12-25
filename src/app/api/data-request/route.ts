import { after, NextResponse } from "next/server";
import { isLocale } from "@/i18n/locales";
import { isProcessLocale, UNSTATED_PROCESS_LOCALE } from "@/i18n/process-locale";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { allowRequest, clientIp, ipCounterSubject } from "@/server/rate-limit";
import {
  consumeRequestGate,
  gateFor,
  RequestGateUnavailableError,
  requestGateEnabled,
} from "@/server/request-gate";
import {
  challengeRefusedResponse,
  rateLimitedResponse,
  REFUSAL_CONTACT,
} from "@/server/rate-limited-response";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { leadsEnabled } from "@/server/lead-surface";
import {
  createDataRequest,
  DataRequestCapacityError,
  DataRequestCommitUncertainError,
  isDataRequestProduct,
  verifyDataRequest,
  type DataRequestType,
} from "@/server/data-requests";
import { dataRequestDeliveryMissingConfig, drainWithLease, mailTransport } from "@/server/mail";
import { staffNotice } from "@/server/staff-notice";
import {
  altchaEnabled,
  altchaMisconfiguration,
  logAltchaMisconfiguration,
  verifyAltchaPayload,
} from "@/server/altcha";
import { errorName, reportError } from "@/server/error-report";
import { canReceiveMail } from "@/server/intake-text";
import { OnceClaimUnavailableError } from "@/server/once-claim";
import { openDataRequestLink } from "@/server/data-request-token";
import { inPlace, NoPlaceError } from "@/server/places";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2_048;
/** The page behind the link waits 15 s for the answer; a slow database may need 12 of them. */
const LINK_WAIT_MS = 3_000;
const TYPES: readonly DataRequestType[] = ["access", "delete", "correct"];
const ALLOWED_FIELDS = new Set(["email", "requestType", "locale", "displayLocale", "token", "altcha", "product"]);

const ALLOWED_ORIGINS = new Set(["https://yulalab.com", "https://www.yulalab.com"]);

/**
 * Closed unless collection is on, for the same reason /api/leads is: without
 * a database this cannot store the request, and without mail delivery it
 * cannot send the verification link — so accepting one would promise
 * something the system cannot do. Until then /privacy points people at the
 * email address, which works today.
 */
function enabled(): boolean {
  return leadsEnabled();
}

function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) {
    const site = request.headers.get("sec-fetch-site");
    return site === "same-origin" || site === "none";
  }
  if (ALLOWED_ORIGINS.has(origin)) return true;
  for (const candidate of [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
  ]) {
    if (!candidate) continue;
    try {
      if (new URL(candidate).origin === origin) return true;
    } catch {
      /* a misconfigured env var must not widen the allowlist */
    }
  }
  return false;
}

function clientKey(request: Request): string {
  const ip = clientIp(request.headers);
  return ip ? `dsr:${ipCounterSubject(ip)}` : "dsr:unknown";
}

/**
 * YL-063: the note to our side leaves right after the answer, not with the next timer. The same bounded run as
 * /api/mail: if another one is on it, or this one is cut off, the timer does it. Never changes the answer.
 */
function sendStaffNoticeNow(): void {
  if (staffNotice().state !== "ready" || !isDatabaseConfigured("mail")) return;
  try {
    // Connections of its own: this work outlives the request (database-scope.ts).
    after(withDatabase(async () => {
      try {
        await drainWithLease(await getPool("mail"), mailTransport());
      } catch (error) {
        console.error("mail run after a verified data request failed", errorName(error));
        reportError(error, "/api/data-request");
      }
    }));
  } catch (error) {
    console.error("mail run after a verified data request could not start", errorName(error));
  }
}

/**
 * The SAME body for every submission outcome.
 *
 * Whether an address has data with us, whether a request already exists, and
 * whether the write succeeded are all invisible from here. Any difference
 * would make this endpoint an oracle for who is in the database — exactly
 * the information a data-request surface must not hand out.
 */
const SUBMITTED = { status: "submitted" } as const;
/**
 * Every 503 carries the public address a person can write to, so a data-rights
 * request never ends in a dead end (WEB-059 D-5). It is one fixed, public
 * constant (the same one the 429 carries), identical for every cause, so it
 * reveals nothing about the cause or about any address.
 */
const CONTACT = REFUSAL_CONTACT;
const TEMPORARILY_UNAVAILABLE = { error: "temporarily_unavailable", contact: CONTACT } as const;
/** The word of `/api/leads`: it may be stored or not. No form takes it for a refusal (src/lib/forms/deletion-request.ts). */
const OUTCOME_UNKNOWN = { error: "storage_unavailable", contact: CONTACT } as const;
const NOT_ACCEPTING = { error: "not_accepting_submissions", contact: CONTACT } as const;

export const POST = withDatabase(async (request: Request): Promise<Response> => {
  if (!allowedOrigin(request)) {
    return NextResponse.json({ error: "origin" }, { status: 403 });
  }

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  }
  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return NextResponse.json({ error: read.reason }, { status: BOUNDED_READ_STATUS[read.reason] });
  }
  const raw = read.text;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return NextResponse.json({ error: "malformed_json" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "malformed_json" }, { status: 400 });
  }

  for (const key of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(key)) {
      // A fixed code, never the key: the field name is attacker-chosen text (WEB-136).
      return NextResponse.json({ error: "unknown_field" }, { status: 400 });
    }
  }

  if (!allowRequest(clientKey(request))) {
    return rateLimitedResponse();
  }

  // Verification arm.
  if (typeof body.token === "string") {
    if (!isDatabaseConfigured("intake")) {
      return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
    }
    try {
      const now = new Date();
      // YL-092: the seal first. What is not a link of ours gets the usual "no" and costs no connection.
      const token = openDataRequestLink(body.token, now);
      if (!token) return NextResponse.json({ verified: false }, { status: 200 });
      // One link is asked about 30 times a minute at most, wherever the calls come from.
      if (!allowRequest(`dsr-link:${token}`)) return rateLimitedResponse();
      const { verified } = await inPlace("links", LINK_WAIT_MS, withDatabase(async () => verifyDataRequest(await getPool("intake"), token, { now })));
      if (verified) sendStaffNoticeNow();
      // 200 either way, with the outcome in the body: a 404 for an unknown
      // token would leak which links are live.
      return NextResponse.json({ verified }, { status: 200 });
    } catch (error) {
      if (error instanceof NoPlaceError) return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
      console.error("data request verify failed", errorName(error));
      reportError(error, "/api/data-request");
      return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
    }
  }

  if (!enabled()) {
    return NextResponse.json(NOT_ACCEPTING, { status: 503 });
  }

  // Submission arm. Shape errors are still 400 — a caller that sent the wrong
  // thing needs to know — but nothing beyond shape is ever revealed.
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!canReceiveMail(email)) {
    return NextResponse.json({ error: "email" }, { status: 400 });
  }
  if (!TYPES.includes(body.requestType as DataRequestType)) {
    return NextResponse.json({ error: "requestType" }, { status: 400 });
  }
  const locale = body.locale ?? UNSTATED_PROCESS_LOCALE;
  if (!isProcessLocale(locale)) {
    return NextResponse.json({ error: "locale" }, { status: 400 });
  }
  // The language of the page. Not said is stored as "not recorded"; an unknown value is refused, never mapped.
  const displayLocale = body.displayLocale ?? undefined;
  if (displayLocale !== undefined && !isLocale(displayLocale)) {
    return NextResponse.json({ error: "displayLocale" }, { status: 400 });
  }
  // Optional. Absent = today's behaviour. Present but not on the allowlist = 400 with the
  // fixed code only, never the submitted value (WEB-136 pattern). Only a deletion request may
  // name a product; with any other type the field is refused the same way. That keeps the
  // verification requests one address can have in 24 h at 5 (deletion: no product + lifeos +
  // motion = 3, the other two types 1 each) instead of 9.
  if (
    body.product !== undefined &&
    (body.requestType !== "delete" || !isDataRequestProduct(body.product))
  ) {
    return NextResponse.json({ error: "product" }, { status: 400 });
  }

  // Configuration first, so a proof is never spent on a request the site
  // cannot take (a spent ALTCHA solution is gone for good).
  if (!isDatabaseConfigured("intake") || dataRequestDeliveryMissingConfig().length > 0) {
    return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
  }

  // Proof of work (ALTCHA, purpose "data_request"), BEFORE the durable counter
  // and any write: a missing, forged, expired or already-spent proof costs one
  // signature check, no durable quota, and creates no request/outbox row.
  //
  // Flag-gated, exactly like /api/leads (Yönetim decision): a data request is
  // a legal right and must not be cut off with a 503 just because the proof
  // is not switched on; while it is off the per-client limits and the other
  // protections still apply. Flag ON with a missing or short key is a
  // misconfiguration, not "off": 503 and a log line.
  const misconfigured = altchaMisconfiguration();
  if (misconfigured) {
    logAltchaMisconfiguration(misconfigured);
    return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
  }
  if (altchaEnabled()) {
    const proof = await verifyAltchaPayload(body.altcha, "data_request", await getPool("intake"));
    if (!proof.ok) {
      if (proof.reason === "unavailable") {
        console.error("data request proof unavailable");
        reportError(new OnceClaimUnavailableError(), "/api/data-request");
        return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
      }
      return challengeRefusedResponse();
    }
  }

  // Durable counter (WEB-059 P1) for SUBMISSIONS only, after the challenge so a
  // failed proof costs nothing and before any row is written. The verification
  // arm above is not counted: a person clicking a link is not the abuse path.
  if (requestGateEnabled()) {
    try {
      const who = gateFor("dataRequest", request.headers);
      const now = new Date();
      // A wider network only counts what the narrower rules let through (YL-072b).
      for (const count of [who, ...who.wider]) {
        const gate = await consumeRequestGate(await getPool("intake"), count.subject, count.rules, { now });
        if (!gate.allowed) return rateLimitedResponse(gate.retryAfterSeconds);
      }
    } catch (error) {
      if (!(error instanceof RequestGateUnavailableError)) throw error;
      console.error("data request gate unavailable");
      reportError(error, "/api/data-request");
      return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
    }
  }

  try {
    const created = await createDataRequest(
      await getPool("intake"),
      {
        email,
        requestType: body.requestType as DataRequestType,
        locale,
        displayLocale,
        ...(isDataRequestProduct(body.product) ? { product: body.product } : {}),
      },
      { now: new Date() },
    );
    // Fixed text, no request fields. The response is identical either way.
    if (created.deferred) {
      console.warn("data request mail budget full: request stored, verification mail deferred");
    }
  } catch (error) {
    if (error instanceof DataRequestCapacityError) {
      // The STORAGE ceiling (300/day) or the hourly limit, not the mail bucket
      // (a full mail bucket stores the request and defers its mail). Orchestration
      // decision (2026-12-01): a request that is NOT stored must never be
      // answered 202 (that would drop a legal request silently); it gets a 429
      // with the contact address, so it is never a dead end. The ceiling does not
      // look at the address, and a repeated form takes a place like a new one
      // (YL-092): neither this answer nor the next one says whether an address is
      // known. Keep the log free of request fields; the lead summary mail carries
      // the UYARI line.
      if (error.reason === "mail_quota") {
        // The provider's quota can stay full for days: the same 429 with the contact address, but no "in an hour".
        console.error("data request refused (429): the mail quota has no room for its verification mail");
        return rateLimitedResponse(null);
      }
      console.error("data request storage ceiling reached: refusing new requests (429)", errorName(error));
      return rateLimitedResponse(3600);
    }
    // Not surfaced to the caller: whether the write succeeded is itself a
    // signal about that address. Logged as a shape only.
    console.error("data request write failed", errorName(error));
    reportError(error, "/api/data-request");
    // The same for every address: known or not, the same rows are written. The form then says that it does not know.
    if (error instanceof DataRequestCommitUncertainError) return NextResponse.json(OUTCOME_UNKNOWN, { status: 503 });
    return NextResponse.json(TEMPORARILY_UNAVAILABLE, { status: 503 });
  }
  return NextResponse.json(SUBMITTED, { status: 202 });
});

export async function GET(): Promise<Response> {
  return NextResponse.json({ error: "method_not_allowed" }, { status: 405 });
}
