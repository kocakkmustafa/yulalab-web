import { NextResponse } from "next/server";
import { attributionEnabled } from "@/lib/analytics/client";
import { parseEventPayload, type EventPayload } from "@/lib/analytics/events";
import { requestAllows } from "@/lib/measurement-choice";
import { withDatabase } from "@/server/database-scope";
import { NoPlaceError } from "@/server/places";
import { count, countingClosed } from "@/server/tally";
import { recordAttribution } from "@/server/attribution";
import { allowRequest, clientIp, ipCounterSubject } from "@/server/rate-limit";
import { BOUNDED_READ_STATUS, readBounded } from "@/server/http";
import { errorName, reportError, sqlState } from "@/server/error-report";

// pg needs the Node.js runtime; the edge runtime has no TCP sockets.
export const runtime = "nodejs";
// Never statically optimised — this route exists to have side effects.
export const dynamic = "force-dynamic";

/** Well above any legitimate event, well below anything worth parsing. */
const MAX_BODY_BYTES = 2_048;

/**
 * WEB-P1-03 schema gate. The three funnel events and every language except
 * Turkish and English need migration 0006; without it their write would fail
 * the older CHECK constraints. `EVENTS_V2_ENABLED` (default OFF) keeps them
 * from touching the database; set it to "1" only after 0006 is applied.
 */
const V2_EVENTS: ReadonlySet<string> = new Set([
  "home_view",
  "lead_form_started",
  "lead_form_submitted",
]);

function needsV2Schema(payload: EventPayload): boolean {
  return V2_EVENTS.has(payload.event) || (payload.locale !== "tr" && payload.locale !== "en");
}

function eventsV2Enabled(): boolean {
  const flag = process.env.EVENTS_V2_ENABLED;
  return flag === "1" || flag === "true";
}

/**
 * "Schema not there yet" failures: undefined table (42P01), PostgREST's
 * missing-relation code (PGRST205), or a CHECK violation (23514) on the two
 * constraints 0006 widens. Anything else is a real failure and stays a 503.
 */
function isSchemaPending(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, constraint, message } = error as {
    code?: unknown;
    constraint?: unknown;
    message?: unknown;
  };
  if (code === "42P01" || code === "PGRST205") return true;
  if (
    typeof message === "string" &&
    /relation .* does not exist|could not find the table/i.test(message)
  ) {
    return true;
  }
  return (
    code === "23514" &&
    (constraint === "attributions_event_name_check" ||
      constraint === "attributions_locale_check")
  );
}

/**
 * Same-origin only. The site and the links hub are the two first-party
 * surfaces that emit events (roadmap: "main and links use the same event
 * contract"); anything else posting here is either a mistake or an attempt
 * to poison the funnel.
 */
const ALLOWED_ORIGINS = new Set([
  "https://yulalab.com",
  "https://www.yulalab.com",
  "https://links.yulalab.com",
]);

/**
 * Decides whether a request may write.
 *
 * The first version of this failed in two ways that a reviewer reproduced
 * against the real table:
 *
 * 1. A missing `Origin` returned true, so any script with curl could write.
 *    The intent was "same-origin browser requests do not always send
 *    Origin", but the correct signal for that is `Sec-Fetch-Site`, which a
 *    browser sets and a script cannot forge (it is a forbidden header).
 * 2. Any `*.vercel.app` host was trusted, so *any* Vercel user could name a
 *    project and get a passing Origin. Preview deployments are now matched
 *    against `VERCEL_URL` — the host Vercel assigns to THIS deployment —
 *    rather than a wildcard over everybody's.
 */
function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");

  if (!origin) {
    // A cheap filter, NOT an authentication check. The forbidden-header rule
    // that stops page script from setting Sec-Fetch-Site binds browsers; it
    // binds nothing else, and `curl -H 'sec-fetch-site: none'` sails
    // straight through. An earlier comment here claimed this header "cannot
    // be forged", which was simply wrong.
    //
    // What this actually buys: a browser on a hostile page cannot reach the
    // endpoint, and a naive script has to know to add the header. Scripted
    // writes are held down by the rate limiter below, keyed on client IP —
    // that is the real defence, and it is a floor, not a wall. This endpoint
    // is anonymously writable by design; see src/server/rate-limit.ts.
    const site = request.headers.get("sec-fetch-site");
    return site === "same-origin" || site === "none";
  }

  if (ALLOWED_ORIGINS.has(origin)) return true;

  // The origin this deployment is actually serving. Without it the funnel
  // is unverifiable anywhere except production: a local `next start` sends
  // an Origin that no hardcoded list contains, so every browser event would
  // 403 and the chain could only ever be tested against the live site.
  // Attacker-controlled input cannot reach here — it is our own config.
  for (const candidate of [process.env.NEXT_PUBLIC_SITE_URL, vercelOrigin()]) {
    if (!candidate) continue;
    try {
      if (new URL(candidate).origin === origin) return true;
    } catch {
      /* a misconfigured env var must not widen the allowlist */
    }
  }
  return false;
}

function vercelOrigin(): string | undefined {
  return process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined;
}

/**
 * The rate-limit bucket key.
 *
 * Client IP via the shared clientIp() (src/server/rate-limit.ts), which
 * decides per platform which header is trustworthy. Callers without a valid
 * address share one bucket, as in the other public routes: the session token
 * is a value the caller chooses, so it never becomes the key (YL-090, 29).
 */
function clientKey(request: Request): string {
  const ip = clientIp(request.headers);
  return ip ? `ip:${ipCounterSubject(ip)}` : "event:unknown";
}

/**
 * Records one funnel event.
 *
 * Response contract, and why it is shaped this way:
 *
 * - 202 `{stored:true}`  — written to the attribution table.
 * - 400                  — payload violated the event contract.
 * - 403                  — foreign origin.
 * - 413                  — body too large to be a legitimate event.
 * - 503 `{stored:false}` — storage unconfigured or unavailable.
 * - 204                  — v2 event (see V2_EVENTS) dropped: `EVENTS_V2_ENABLED`
 *                          off, or migration 0006 not applied yet. Also: the
 *                          visitor has not said yes, or the browser asks not to
 *                          be tracked (measurement-choice.ts); then the
 *                          body is not even read.
 * - 404                  — the count is switched off (YL-079). Before this, only
 *                          the browser looked at the switch.
 * - 204 is also the answer when the day has no room left, and 503
 *   `no_counting_login` when the login for counting is missing or wrong (YL-092).
 *
 * The 503 matters more than it looks. Returning 202 when there is no
 * database would make every dropped event indistinguishable from a stored
 * one, and the "attribution completeness ≥99%" gate would then be measuring
 * a number the site cannot actually back. The visitor never notices either
 * way — the client fires this and forgets it, and navigation is never
 * blocked on the response — so the honest status code costs nothing and
 * keeps the metric truthful.
 */
export const POST = withDatabase(async (request: Request): Promise<Response> => {
  if (!attributionEnabled()) {
    return NextResponse.json({ stored: false, reason: "off" }, { status: 404 });
  }
  if (!allowedOrigin(request)) {
    return NextResponse.json({ stored: false, reason: "origin" }, { status: 403 });
  }
  if (!requestAllows(request.headers, "visits")) return new Response(null, { status: 204 });

  const read = await readBounded(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return NextResponse.json(
      { stored: false, reason: read.reason },
      { status: BOUNDED_READ_STATUS[read.reason] },
    );
  }
  const raw = read.text;

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return NextResponse.json({ stored: false, reason: "malformed_json" }, { status: 400 });
  }

  const parsed = parseEventPayload(json);
  if (!parsed.ok) {
    // parseEventPayload's reason is a fixed string: it carries neither a key
    // nor a value from the request, so this is safe to return and to log.
    return NextResponse.json({ stored: false, reason: parsed.reason }, { status: 400 });
  }

  // Keyed on the client IP, NOT on the session token. The session is a
  // field the caller chooses: a script that minted a fresh 32-hex value per
  // request was limited to exactly zero, which made the limiter decorative.
  if (!allowRequest(clientKey(request))) {
    return NextResponse.json({ stored: false, reason: "rate_limited" }, { status: 429 });
  }

  // Gate closed: a v2 event is acknowledged and dropped without a database
  // round trip. 204 (not 202) because nothing was stored, and not 503
  // because this is a deliberate, healthy state rather than an outage.
  const v2 = needsV2Schema(parsed.value);
  if (v2 && !eventsV2Enabled()) {
    return new Response(null, { status: 204 });
  }

  const secret = process.env.ATTRIBUTION_SECRET;
  const closed = countingClosed();
  if (closed) return NextResponse.json({ stored: false, reason: closed }, { status: 503 });
  if (!secret) {
    return NextResponse.json(
      { stored: false, reason: "storage_unavailable" },
      { status: 503 },
    );
  }

  try {
    // YL-092: with a login of its own, so that counting never takes the connections of a form.
    const stored = await count((pool) => recordAttribution(pool, parsed.value, { now: new Date(), secret }));
    // The day has no room left (migration 0027): dropped on purpose, and the report says so.
    if (!stored) return new Response(null, { status: 204 });
  } catch (error) {
    // Every place taken: not a fault, so no line and no report.
    if (error instanceof NoPlaceError) return NextResponse.json({ stored: false, reason: "write_failed" }, { status: 503 });
    // Gate open but 0006 missing after all: degrade quietly for v2 events
    // only. Legacy events keep the honest 503 below.
    if (v2 && isSchemaPending(error)) {
      console.warn("attribution schema pending", sqlState(error) ?? "unknown");
      return new Response(null, { status: 204 });
    }
    // Class and SQLSTATE only, same shape as the purge route (WEB-119):
    // `error.message` from the driver can carry object or constraint names, and
    // the payload is never logged.
    console.error(
      "attribution write failed",
      errorName(error),
      sqlState(error) ?? "no-code",
    );
    reportError(error, "/api/events");
    return NextResponse.json({ stored: false, reason: "write_failed" }, { status: 503 });
  }

  return NextResponse.json({ stored: true }, { status: 202 });
});

export async function GET(): Promise<Response> {
  return NextResponse.json({ error: "method_not_allowed" }, { status: 405 });
}

// No OPTIONS handler on purpose. The links hub posts with sendBeacon (and
// falls back to `mode: "no-cors"`), both of which are CORS-simple requests
// that never preflight; the main site's own fetch is same-origin. An
// earlier version shipped a preflight handler whose tests validated a code
// path production never takes — a green test proving nothing. If a genuine
// cross-origin fetch is ever needed, add it back together with the response
// CORS headers it would also require.
