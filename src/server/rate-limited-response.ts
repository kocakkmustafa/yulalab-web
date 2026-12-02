import { NextResponse } from "next/server";
import { APPROVED_MAIL_IDENTITY } from "@/server/mail-identity";

/**
 * The one 429 the write routes send.
 *
 * `contact` is the address a person can write to instead, so a refusal is
 * never a dead end. The body is there for the client to use: today LeadForm
 * shows the address only in its "uncertain" state, and its 429 text already
 * says to write by e-mail, while the contact and consulting pages print the
 * address beside the form. The body carries no counter, scope or limit, which
 * would only teach a script where the ceiling is.
 */
export function rateLimitedResponse(retryAfterSeconds: number = 60): Response {
  return NextResponse.json(
    { error: "rate_limited", contact: APPROVED_MAIL_IDENTITY.replyToEmail },
    {
      status: 429,
      headers: { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) },
    },
  );
}
