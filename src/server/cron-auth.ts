import { timingSafeEqual } from "node:crypto";

/**
 * Bearer check for the scheduled endpoints, shared by /api/purge and
 * /api/mail.
 *
 * One copy rather than one per route. Both routes delete or send on behalf
 * of people, and a duplicated auth check is the kind that drifts: a later
 * hardening lands on the file someone happened to open.
 *
 * Returns false when CRON_SECRET is unset, so a deployment that forgot to
 * configure it refuses callers rather than running these jobs open to the
 * internet. Callers give the same answer for "unset" and "wrong" so an
 * anonymous caller cannot learn which it is.
 */
export function authorisedByCronSecret(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  // WEB-178: /api/purge accepts only its own secret. A token equal to
  // MAIL_CRON_SECRET never opens it, even if an operator reused the value.
  const mail = process.env.MAIL_CRON_SECRET;
  if (mail && bearerMatches(request, mail)) return false;
  return bearerMatches(request, secret);
}

/**
 * Bearer check for /api/mail (WEB-178). Transition rule: when MAIL_CRON_SECRET
 * is set, ONLY it is accepted (the old shared CRON_SECRET no longer works for
 * mail). When it is not set, behaviour is unchanged: CRON_SECRET is accepted,
 * so the live mail queue keeps draining until the founder enters the new secret.
 */
export function authorisedForMail(request: Request): boolean {
  const mail = process.env.MAIL_CRON_SECRET;
  if (mail) return bearerMatches(request, mail);
  const legacy = process.env.CRON_SECRET;
  return Boolean(legacy) && bearerMatches(request, legacy as string);
}

function bearerMatches(request: Request, secret: string): boolean {
  const presented = request.headers.get("authorization") ?? "";
  // Length differences still leak through the early return, which is
  // unavoidable without padding and irrelevant against a random 32-byte
  // token; the byte comparison itself is constant-time.
  const a = Buffer.from(presented);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
