import { NextResponse } from "next/server";

/**
 * The one public address every refusal (403 / 429 / data-request 503) points a
 * person to. It is the support address the contact and support pages print, NOT
 * the transactional mail identity (src/server/mail-identity.ts), which stays
 * untouched: that one is the sender/reply-to of outgoing mail.
 */
export const REFUSAL_CONTACT = "support@yulalab.com";

/**
 * The one 429 the write routes send.
 *
 * `contact` is the address a person can write to instead, so a refusal is
 * never a dead end. The body is there for the client to use: today LeadForm
 * shows the address only in its "uncertain" state, and its 429 text already
 * says to write by e-mail, while the contact and consulting pages print the
 * address beside the form. The body carries no counter, scope or limit, which
 * would only teach a script where the ceiling is.
 *
 * `null`: nobody can say when it works again, so no time is promised.
 */
export function rateLimitedResponse(retryAfterSeconds: number | null = 60): Response {
  return NextResponse.json(
    { error: "rate_limited", contact: REFUSAL_CONTACT },
    {
      status: 429,
      ...(retryAfterSeconds === null ? {} : { headers: { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) } }),
    },
  );
}

/**
 * The one 403 the write routes send when a proof of work is missing, forged,
 * expired or already spent (WEB-127).
 *
 * Same idea as the 429 above: a refusal that is wrong for an honest visitor
 * (a proof that expired while the form sat open, a blocked script) must not be
 * a dead end, so the body carries the address to write to. It says nothing
 * about WHY the proof failed: missing, forged, expired and replayed look alike.
 */
export function challengeRefusedResponse(): Response {
  return NextResponse.json(
    { error: "challenge", contact: REFUSAL_CONTACT },
    { status: 403 },
  );
}
