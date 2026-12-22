/**
 * Best-effort write limiter shared by /api/events, /api/leads and
 * /api/data-request.
 *
 * Honest about what this is: an in-memory token bucket, per serverless
 * instance. The host runs many instances and recycles them, so the effective
 * ceiling is (limit × live instances) and a cold start resets it. It is not
 * a security boundary and must not be described as one.
 *
 * It exists because the endpoints are unauthenticated and write rows into
 * tables holding KVKK-scope data. With no limiter at all, a single script
 * can fill them — and a table anyone can fill makes the attribution-
 * completeness number it feeds meaningless. Raising the cost from "free" to
 * "needs distribution" is worth the twenty lines even though a determined
 * flood still gets through.
 *
 * The KEY matters more than the limit. The first version keyed on the
 * session token, which is a field the caller chooses — a script minting a
 * fresh 32-hex value per request was blocked exactly zero times out of two
 * hundred, so the limiter delivered none of the above. Routes now key on the
 * client IP from clientIp() below, which a single machine cannot vary —
 * PROVIDED the platform really controls the header that function reads.
 *
 * Limits it does NOT have, named so nobody reads more into it:
 *
 * 1. Eviction resets it. When the map is full, sweep() drops the 5 000
 *    oldest buckets — including real clients sitting at their cap, who are
 *    then allowed again. Reaching that state needs 10 000 distinct source
 *    IPs, i.e. an attacker who could already outrun the limiter by volume.
 * 2. It cannot help against a slow client. The body is read before this
 *    runs, so a caller trickling bytes under the cap and never closing
 *    holds an instance until the platform timeout, unthrottled.
 * 3. The client IP is only as trustworthy as the platform's header handling.
 *    clientIp() behaviour, one table (first match wins):
 *
 *      Cloudflare (WEB-175; platform.ts detectPlatform) -> `cf-connecting-ip`
 *                         only; never x-forwarded-for. Ignored on every other
 *                         provider, where a caller can send it.
 *      VERCEL env set  -> first x-forwarded-for hop, then x-real-ip.
 *                         x-nf-client-connection-ip is ignored. Vercel
 *                         documents that it overwrites x-forwarded-for
 *                         (https://vercel.com/docs/headers/request-headers).
 *      otherwise       -> 1. the Netlify runtime context IP (`context.ip`,
 *                            see netlifyContextIp()): not a request header, so
 *                            a caller cannot forge it. Valid -> that IP.
 *                         2. else x-nf-client-connection-ip if present (valid
 *                            -> that IP; invalid -> null, no fallback);
 *                         3. else first x-forwarded-for hop, then x-real-ip.
 *      nothing valid   -> null.
 *
 *    Netlify (the production host, netlify.toml) — WEB-P0-07c2, resolved
 *    locally (no preview deploy, founder decision 2026-11-13): docs.netlify.com
 *    documents `context.ip` ("A string containing the client IP address",
 *    /build/functions/api/) and says nothing about x-nf-client-connection-ip
 *    or x-forwarded-for; Netlify staff name x-nf-client-connection-ip as the
 *    one header they keep stable (answers.netlify.com). So the key is taken
 *    from the context when the runtime exposes it (tests/rate-limit-client-ip
 *    fakes that global; forged headers lose to it), and the header stays a
 *    fallback. UNVERIFIED LIVE: that `Netlify.context` reaches a Next route
 *    handler through @netlify/plugin-nextjs 5.16.2, and that the edge
 *    overwrites a client-sent x-nf-client-connection-ip. If neither holds,
 *    a caller can choose the key and rotate it; treat the limiter as best
 *    effort there. Confirm at the next normal publish (etag + readback).
 * 4. null has two different fallbacks, both with a cost:
 *    - /api/events falls back to `session:<token>`, a value the caller
 *      chooses (see the session-key history above). So an invalid or absent
 *      header means the key is caller-chosen again, as before this change.
 *    - /api/leads and /api/data-request fall back to one shared
 *      `lead:unknown` / `dsr:unknown` bucket. Junk headers cannot dodge it,
 *      but a flood with an unparseable header can exhaust it and 429
 *      legitimate keyless callers.
 * 5. IPs are validated (IPv4/IPv6 literal, at most 64 chars, no zone id) and
 *    IPv6 is canonicalised, so equivalent spellings share a bucket and junk
 *    cannot inflate the bucket map. The public routes key on ipCounterSubject():
 *    one IPv6 /64 is one client, as in the durable gate.
 *
 * The durable, shared limiter belongs with the lead endpoint in Y-P1-002
 * (roadmap §7.2 `src/server/rate-limit.ts` — this file, extended). Until
 * then this is a floor, not the plan.
 */

import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { validIp } from "@/server/platform";

const WINDOW_MS = 60_000;
/** A real visitor emits a handful of funnel events a minute, not sixty. */
const MAX_PER_WINDOW = 30;
/** Bounds memory: a flood of unique keys cannot grow the map without limit. */
const MAX_TRACKED_KEYS = 10_000;

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
/** Per process, never stored: the map outlives a window, so it holds no readable address (YL-072). */
const keySecret = randomBytes(32);

export function allowRequest(client: string, now: number = Date.now()): boolean {
  const key = createHmac("sha256", keySecret).update(client).digest("base64url");
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    if (buckets.size >= MAX_TRACKED_KEYS) sweep(now);
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }

  if (existing.count >= MAX_PER_WINDOW) return false;
  existing.count += 1;
  return true;
}

function sweep(now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  // Still full of live buckets — drop the oldest rather than grow forever.
  if (buckets.size >= MAX_TRACKED_KEYS) {
    const oldest = [...buckets.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
    for (const [key] of oldest.slice(0, Math.floor(MAX_TRACKED_KEYS / 2))) {
      buckets.delete(key);
    }
  }
}

/** Test-only. */
export function resetRateLimit(): void {
  buckets.clear();
}

// Provider-aware address logic lives in platform.ts (WEB-175); re-exported so
// existing imports keep working. Header comment limit 3 above describes it.
export { clientIp, trustedClientIp, netlifyContextIp } from "@/server/platform";

/**
 * The unit a counter is keyed on for an address: an IPv4 address itself, an
 * IPv6 address reduced to its /64 (a single subscriber routinely owns the
 * whole /64, so per-address keys would let one machine rotate through 2^64
 * addresses). IPv4-mapped IPv6 is treated as the IPv4 address. Input must
 * already be validated (validIp output); anything else returns null.
 */
export function ipCounterSubject(ip: string): string | null {
  const v = validIp(ip);
  if (!v) return null;
  if (isIP(v) === 4) return v;
  // WHATWG canonical IPv6 has no dotted quad: ::ffff:1.2.3.4 -> ::ffff:102:304.
  const [head, tail = ""] = v.split("::");
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = v.includes("::") ? (tail === "" ? [] : tail.split(":")) : [];
  const groups = v.includes("::")
    ? [...headGroups, ...Array<string>(8 - headGroups.length - tailGroups.length).fill("0"), ...tailGroups]
    : headGroups;
  if (groups.length !== 8) return null;
  const word = groups.map((g) => Number.parseInt(g, 16));
  if (word.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (word.slice(0, 5).every((n) => n === 0) && word[5] === 0xffff) {
    return `${word[6] >> 8}.${word[6] & 255}.${word[7] >> 8}.${word[7] & 255}`;
  }
  return `v6/64:${word.slice(0, 4).map((n) => n.toString(16)).join(":")}`;
}

/**
 * The /56 and the /48 around an IPv6 address, for the looser day counts
 * (request-gate.ts, YL-072b); null for IPv4 and for anything invalid.
 */
export function ipNetworkSubjects(ip: string): { home: string; site: string } | null {
  const v6 = /^v6\/64:([0-9a-f]+:[0-9a-f]+:[0-9a-f]+):([0-9a-f]+)$/.exec(ipCounterSubject(ip) ?? "");
  if (!v6) return null;
  return { home: `v6/56:${v6[1]}:${(Number.parseInt(v6[2], 16) >> 8).toString(16)}`, site: `v6/48:${v6[1]}` };
}
