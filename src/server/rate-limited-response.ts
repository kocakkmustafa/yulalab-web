import { NextResponse } from "next/server";
import { APPROVED_MAIL_IDENTITY } from "@/server/mail-identity";

/**
 * The one 429 the write routes send.
 *
 * `contact` is the address a person can write to instead, so being refused is
 * never a dead end (the form shows it; the body carries no counter, scope or
 * limit, which would only teach a script where the ceiling is).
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
