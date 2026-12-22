import { createHmac } from "node:crypto";
import { formatDate } from "../locale-format";

/**
 * Raw attribution rows live 30 days (roadmap §7.2/§7.3); anything longer is
 * aggregated and non-identifying.
 */
export const RAW_RETENTION_DAYS = 30;

/** The day of a count: the calendar day in Istanbul, the same one the report counts by (YL-079). */
export const COUNT_TIME_ZONE = "Europe/Istanbul";
const COUNT_DAY = { timeZone: COUNT_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" } as const;

const COUNT_CLOCK = { timeZone: COUNT_TIME_ZONE, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" } as const;

/**
 * The only time that is stored: the start of the day in Istanbul. With the exact time, somebody who may read the
 * whole database could put a sent form next to the contact message of the same second, and so a name next to a visit.
 */
export function startOfCountDay(now: Date): Date {
  const [hours, minutes, seconds] = formatDate(now, "en-GB", COUNT_CLOCK).split(":").map(Number);
  return new Date(Math.floor(now.getTime() / 1000) * 1000 - ((hours * 60 + minutes) * 60 + seconds) * 1000);
}

export function purgeAtFor(createdAt: Date): Date {
  return new Date(createdAt.getTime() + RAW_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Turns a client-generated session token into the pseudonym we actually
 * store.
 *
 * Two properties do the privacy work:
 *
 * 1. **It rotates daily.** The date in Istanbul is mixed into the key (with the
 *    UTC date a visit around 03:00 in Istanbul was two visits of one day), so the same
 *    visitor returning tomorrow is a different pseudonym. Within a day the
 *    hash is stable, which is all a funnel needs ("did this session that
 *    viewed the product also click through?"). Across days it is useless
 *    for building a profile — deliberately.
 *
 * 2. **It is keyed, not just hashed.** A bare sha256 of a 32-hex token is
 *    reversible by anyone who can enumerate tokens. HMAC with a server-only
 *    secret means the stored value cannot be linked back to a token that
 *    someone captured client-side.
 *
 * Missing secret THROWS. The tempting alternative — fall back to a constant
 * — would silently produce a stable, permanently joinable identifier, i.e.
 * exactly the tracking this design exists to avoid, and it would happen on
 * the day someone forgot an environment variable. Failing closed here is
 * why the API route reports storage as unavailable rather than writing a
 * weaker pseudonym.
 */
export function rotatingSessionHash(sessionToken: string, now: Date, secret: string): string {
  if (!secret) {
    throw new Error("ATTRIBUTION_SECRET is required; refusing to hash with a constant fallback");
  }
  const day = formatDate(now, "en-CA", COUNT_DAY); // YYYY-MM-DD
  const dailyKey = createHmac("sha256", secret).update(`salt:${day}`).digest();
  return createHmac("sha256", dailyKey).update(sessionToken).digest("hex");
}
