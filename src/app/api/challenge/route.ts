import { NextResponse } from "next/server";
import {
  altchaEnabled,
  altchaMisconfiguration,
  createAltchaChallenge,
  isAltchaPurpose,
  logAltchaMisconfiguration,
} from "@/server/altcha";
import { allowRequest, clientIp, ipCounterSubject } from "@/server/rate-limit";
import { rateLimitedResponse } from "@/server/rate-limited-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/challenge?purpose=lead|data_request — a fresh ALTCHA challenge.
 *
 * Stateless and cheap (random bytes + one HMAC, no database, no derivation),
 * so the in-memory limiter is the right guard: it keeps a script from using
 * this endpoint as a free CPU/entropy sink without any storage cost. It is
 * public on purpose — a challenge is useless without the work it asks for —
 * and never cacheable: two visitors must never share one.
 *
 * Off (503) until ALTCHA_ENABLED=1 and ALTCHA_HMAC_KEY are set, so deploying
 * this route changes nothing by itself. Flag ON with a missing or short key
 * is also 503, but loudly (a log line): never a silent "off".
 */
export async function GET(request: Request): Promise<Response> {
  const misconfigured = altchaMisconfiguration();
  if (misconfigured) logAltchaMisconfiguration(misconfigured);
  if (!altchaEnabled()) {
    return NextResponse.json({ error: "challenge_unavailable" }, { status: 503, headers: NO_STORE });
  }
  const ip = clientIp(request.headers);
  if (!allowRequest(ip ? `challenge:${ipCounterSubject(ip)}` : "challenge:unknown")) return rateLimitedResponse();

  const purpose = new URL(request.url).searchParams.get("purpose");
  if (!isAltchaPurpose(purpose)) {
    return NextResponse.json({ error: "purpose" }, { status: 400, headers: NO_STORE });
  }
  try {
    return NextResponse.json(await createAltchaChallenge(purpose), { headers: NO_STORE });
  } catch {
    // Shape only; nothing about the key or the request goes to a log.
    console.error("altcha challenge failed");
    return NextResponse.json({ error: "challenge_unavailable" }, { status: 503, headers: NO_STORE });
  }
}

const NO_STORE = { "Cache-Control": "no-store" } as const;
