import { NextResponse } from "next/server";
import { isLocale } from "@/i18n/locales";
import { isProcessLocale } from "@/i18n/process-locale";
import { StorageCapExceededError } from "@/server/mail-admission";
// One source for the caps. They were literals here and constants in
// src/lib/studio.ts; halving this one left every test green while the
// studio form kept promising the old limit to the person typing.
import {
  LIMITS,
  isBudgetBand,
  isDecisionRole,
  isTiming,
} from "@/lib/studio";
import { leadsEnabled } from "@/server/lead-surface";
import { getPool, isDatabaseConfigured } from "@/server/db";
import { withDatabase } from "@/server/database-scope";
import { allowRequest, clientIp, ipCounterSubject } from "@/server/rate-limit";
import {
  consumeRequestGate,
  gateFor,
  RequestGateUnavailableError,
  requestGateEnabled,
} from "@/server/request-gate";
import { challengeRefusedResponse, rateLimitedResponse } from "@/server/rate-limited-response";
import {
  altchaEnabled,
  altchaMisconfiguration,
  logAltchaMisconfiguration,
  verifyAltchaPayload,
} from "@/server/altcha";
import {
  createLead,
  decoyReceiptId,
  redactWriteFailure,
  CURRENT_NOTICE_VERSION,
  type LeadIntent,
} from "@/server/leads";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { studioEnabled } from "@/server/studio-surface";
import { reportError } from "@/server/error-report";
import { isStorable } from "@/server/intake-text";
import { OnceClaimUnavailableError } from "@/server/once-claim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16_384;

/**
 * The collection surface, closed by default.
 *
 * Not publishing the FORM does not unpublish the SINK: middleware excludes
 * /api, so this route answers on the public internet the moment main
 * deploys, and the origin check is satisfied by any client that sets the
 * header. /privacy now describes what a lead record holds, column by
 * column. Until the release that opens the form, the only correct answer here
 * is that we are not collecting. The switch itself lives in `@/server/lead-surface` so the
 * contact page cannot disagree with this route about it.
 */
const ALLOWED_ORIGINS = new Set([
  "https://yulalab.com",
  "https://www.yulalab.com",
]);

const INTENTS: readonly LeadIntent[] = ["product", "studio", "partnership", "press", "privacy"];
/** Deliberately permissive on the local part; the schema holds the real rule. */
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const ALLOWED_FIELDS = new Set([
  "name",
  "email",
  "company",
  "intent",
  "productSlug",
  "message",
  "locale",
  // The language of the page (one of the 14); optional, `locale` stays the
  // language the record is handled in.
  "displayLocale",
  // noticeVersion is deliberately NOT here. The server decides it, and
  // silently ignoring a field the caller believed mattered is the same
  // failure the events contract rejects: they get a 201 and assume it was
  // honoured. Sending it is a loud 400.
  "consent",
  "website",
  // ALTCHA proof-of-work payload (WEB-059 P2): required only while ALTCHA is
  // enabled; ignored otherwise.
  "altcha",
  // Studio only. These are closed self-report answers for later human review;
  // they are not an authenticity signal and never mint a trusted metric.
  "budgetBand",
  "timing",
  "decisionRole",
]);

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
  return ip ? `lead:${ipCounterSubject(ip)}` : "lead:unknown";
}

type Parsed =
  | { ok: true; value: Parameters<typeof createLead>[1]; honeypot: boolean; altcha: unknown }
  | { ok: false; reason: string };

/**
 * Validation errors name the FIELD, never the value. Everything a person
 * types here is personal data, and an error string is the most likely thing
 * to end up in a log.
 */
function parse(input: unknown): Parsed {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "payload must be an object" };
  }
  const body = input as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    // A fixed code, never the key: the field name is attacker-chosen text and
    // this reason goes straight into the 400 body (WEB-136).
    if (!ALLOWED_FIELDS.has(key)) return { ok: false, reason: "unknown_field" };
  }

  // The honeypot is checked first and reported as success, so a bot learns
  // nothing about which field caught it.
  // ANY presence is the signal, not just a non-empty string. Checking
  // `typeof === "string"` let a bot send `"website": 1` and skip the trap
  // entirely, and the field is in ALLOWED_FIELDS so the lead stored.
  const honeypot =
    "website" in body &&
    !(typeof body.website === "string" && body.website.trim() === "");

  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const name = str(body.name);
  const email = str(body.email);
  const message = str(body.message);

  if (name.length < 1 || name.length > LIMITS.name) return { ok: false, reason: "name" };
  // Length first: the pattern is quadratic on a long hostile value, and this
  // runs before the limiter (YL-072).
  if (email.length > LIMITS.email || !EMAIL.test(email)) return { ok: false, reason: "email" };
  if (message.length < 1 || message.length > LIMITS.message) return { ok: false, reason: "message" };
  if (!INTENTS.includes(body.intent as LeadIntent)) return { ok: false, reason: "intent" };
  if (!isProcessLocale(body.locale)) return { ok: false, reason: "locale" };
  // Not said is stored as "not recorded"; an unknown value is refused, never mapped.
  const displayLocale = body.displayLocale ?? undefined;
  if (displayLocale !== undefined && !isLocale(displayLocale)) return { ok: false, reason: "displayLocale" };
  if (body.consent !== true) return { ok: false, reason: "consent" };

  const company = str(body.company);
  if (company.length > LIMITS.company) return { ok: false, reason: "company" };
  for (const [reason, text] of Object.entries({ name, email, message, company })) {
    if (!isStorable(text)) return { ok: false, reason };
  }

  const productSlug = str(body.productSlug);
  if (productSlug && !/^[a-z0-9-]{1,64}$/.test(productSlug)) {
    return { ok: false, reason: "productSlug" };
  }

  const hasStudioQualifiers = ["budgetBand", "timing", "decisionRole"].some((key) => key in body);
  if (hasStudioQualifiers && body.intent !== "studio") {
    return { ok: false, reason: "studio qualifiers" };
  }

  if (hasStudioQualifiers) {
    if (!isBudgetBand(body.budgetBand)) return { ok: false, reason: "budgetBand" };
    if (!isTiming(body.timing)) return { ok: false, reason: "timing" };
    if (!isDecisionRole(body.decisionRole)) return { ok: false, reason: "decisionRole" };
  }

  return {
    ok: true,
    honeypot,
    altcha: body.altcha,
    value: {
      name,
      email,
      company: company || undefined,
      intent: body.intent as LeadIntent,
      productSlug: productSlug || undefined,
      message,
      locale: body.locale,
      displayLocale,
      // Server-decided, never the caller's.
      noticeVersion: CURRENT_NOTICE_VERSION,
    },
  };
}

export const POST = withDatabase(async (request: Request): Promise<Response> => {
  if (!leadsEnabled()) {
    // Stated plainly rather than accepting and discarding: a 201 here would
    // be the "thank you while storing nothing" this route exists to avoid.
    return NextResponse.json({ error: "not_accepting_submissions" }, { status: 503 });
  }
  if (!allowedOrigin(request)) {
    return NextResponse.json({ error: "origin" }, { status: 403 });
  }

  // readBounded, not request.text(). Number(null) is 0, so a chunked or
  // header-less POST skipped the content-length check entirely and 8 MB was
  // pulled for a 16 KB cap (measured). /api/events documents this exact bug
  // being got wrong twice; the fix was sitting one file away, unused.
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "too_large" }, { status: 413 });
  }
  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return NextResponse.json({ error: read.reason }, { status: BOUNDED_READ_STATUS[read.reason] });
  }
  const raw = read.text;

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "malformed_json" }, { status: 400 });
  }

  const parsed = parse(json);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.reason }, { status: 400 });
  }

  if (!allowRequest(clientKey(request))) {
    return rateLimitedResponse();
  }

  // A filled honeypot gets the same shape of answer a person gets, with no
  // row written. Returning 400 would tell a bot precisely which field to
  // stop filling in.
  if (parsed.honeypot) {
    // A random-looking number, not a constant: a fixed value would let a bot
    // (or anyone comparing two answers) tell the trap from a stored lead.
    return NextResponse.json({ receiptId: decoyReceiptId() }, { status: 201 });
  }

  if (parsed.value.intent === "studio" && !studioEnabled()) {
    return NextResponse.json({ error: "studio_not_accepting_submissions" }, { status: 503 });
  }

  if (!isDatabaseConfigured("intake")) {
    // No silent success: a form that says "thank you" while storing nothing
    // is worse than one that says it is unavailable.
    return NextResponse.json({ error: "storage_unavailable" }, { status: 503 });
  }

  // Proof of work (WEB-059 P2), BEFORE the durable counter and the write: a
  // missing, forged, expired or already-spent proof costs one signature check
  // and no durable quota. Only a genuine solution reaches the database, and
  // only to be marked spent. Every refusal looks the same to the caller; only
  // "the database could not answer" is a 503.
  // Flag on but the key missing or short: not "off" — refuse, and say so in
  // the log, rather than accept leads the operator believes are protected.
  const misconfigured = altchaMisconfiguration();
  if (misconfigured) {
    logAltchaMisconfiguration(misconfigured);
    return NextResponse.json({ error: "challenge_unavailable" }, { status: 503 });
  }
  if (altchaEnabled()) {
    const proof = await verifyAltchaPayload(parsed.altcha, "lead", await getPool("intake"));
    if (!proof.ok) {
      if (proof.reason === "unavailable") {
        console.error("lead proof unavailable");
        reportError(new OnceClaimUnavailableError(), "/api/leads");
        return NextResponse.json({ error: "storage_unavailable" }, { status: 503 });
      }
      return challengeRefusedResponse();
    }
  }

  // Durable, cross-instance counter (WEB-059 P1), behind a flag and AFTER the
  // honeypot and the storage check: a trapped bot never touches the table,
  // and with no database there is nothing to count against. Fails closed.
  if (requestGateEnabled()) {
    try {
      const who = gateFor("lead", request.headers);
      const now = new Date();
      // A wider network only counts what the narrower rules let through (YL-072b).
      for (const count of [who, ...who.wider]) {
        const gate = await consumeRequestGate(await getPool("intake"), count.subject, count.rules, { now });
        if (!gate.allowed) return rateLimitedResponse(gate.retryAfterSeconds);
      }
    } catch (error) {
      if (!(error instanceof RequestGateUnavailableError)) throw error;
      console.error("lead gate unavailable");
      reportError(error, "/api/leads");
      return NextResponse.json({ error: "storage_unavailable" }, { status: 503 });
    }
  }

  try {
    const { receiptId, deferred } = await createLead(await getPool("intake"), parsed.value, { now: new Date() });
    // Visible sign (WEB-059 P4b): the instant-note budget is full, so this lead
    // is stored and its note rides in the next summary mail. Fixed text only.
    if (deferred) console.warn("lead mail budget full: lead stored, note deferred to the summary mail");
    return NextResponse.json({ receiptId }, { status: 201 });
  } catch (error) {
    if (error instanceof StorageCapExceededError) {
      // Hard storage ceiling (mail-admission.ts): refuse, but never a dead end.
      // The summary mail carries the matching warning line.
      console.error("lead daily storage ceiling reached: refusing new leads (429)");
      return rateLimitedResponse(3600);
    }
    // Only the failure SHAPE. Everything in the payload is personal data,
    // and a stack trace or an echoed row is the easiest way to leak it.
    console.error("lead write failed", redactWriteFailure(error));
    reportError(error, "/api/leads");
    return NextResponse.json({ error: "storage_unavailable" }, { status: 503 });
  }
});

export async function GET(): Promise<Response> {
  return NextResponse.json({ error: "method_not_allowed" }, { status: 405 });
}
