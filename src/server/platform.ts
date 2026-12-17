/**
 * Hosting-provider layer (WEB-175): the one place that knows which provider
 * the code runs on and which client address that provider lets us trust.
 *
 * The provider is decided from the ENVIRONMENT (process env, runtime identity),
 * never from anything the caller of a request sends:
 *   - "vercel"     : `VERCEL` is set (legacy; kept so nothing that worked changes).
 *   - "cloudflare" : `YULA_PLATFORM=cloudflare` (deploy-time variable, set by the
 *                    Cloudflare config) or the Workers runtime itself
 *                    (`navigator.userAgent === "Cloudflare-Workers"`).
 *   - "netlify"    : `NETLIFY` is set.
 *   - "unknown"    : none of the above (local dev, tests, a Netlify runtime that
 *                    does not expose NETLIFY). It behaves EXACTLY like Netlify,
 *                    which is what every non-Vercel deployment did before this file.
 *
 * Security rule: `cf-connecting-ip` is trusted ONLY when the provider is
 * "cloudflare". On Netlify (and unknown) a caller can send that header
 * themselves, so it is ignored there. Netlify behaviour is unchanged,
 * including not trusting `x-nf-client-connection-ip` for the durable gate.
 */

import { isIP } from "node:net";

export type Platform = "netlify" | "cloudflare" | "vercel" | "unknown";
export type EnvSource = Record<string, string | undefined>;

/** Provider from the environment. Never reads request headers. */
export function detectPlatform(
  env: EnvSource = process.env,
  runtimeUserAgent: string | undefined = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent,
): Platform {
  // Vercel first: today's behaviour for VERCEL must not change.
  if (env.VERCEL) return "vercel";
  if (env.YULA_PLATFORM === "cloudflare" || runtimeUserAgent === "Cloudflare-Workers") return "cloudflare";
  if (env.NETLIFY) return "netlify";
  return "unknown";
}

/** Thin env accessor so provider code reads configuration in one place. */
export function env(name: string, source: EnvSource = process.env): string | undefined {
  const v = source[name];
  return v === undefined || v === "" ? undefined : v;
}

/**
 * Commit SHA of the running build, from the provider's own build variable, or null.
 * WEB-182: next.config.mjs inlines YULA_BUILD_SHA at build time, because Workers Builds sets
 * WORKERS_CI_COMMIT_SHA only while building. The bundler replaces only the literal
 * `process.env.YULA_BUILD_SHA`, so it is always read in that form as well (no identity check on
 * `source`: the Workers runtime's `process.env` need not be the same object every time). An empty
 * value (no SHA known at build) falls through to the runtime variables.
 */
export function buildSha(source: EnvSource = process.env): string | null {
  const raw =
    source.YULA_BUILD_SHA ||
    process.env.YULA_BUILD_SHA ||
    source.COMMIT_REF ||
    source.VERCEL_GIT_COMMIT_SHA ||
    source.WORKERS_CI_COMMIT_SHA;
  return raw && /^[0-9a-f]{40}$/i.test(raw) ? raw.toLowerCase() : null;
}

const MAX_IP_LENGTH = 64;

export function validIp(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v || v.length > MAX_IP_LENGTH || v.includes("%")) return null;
  const kind = isIP(v);
  if (kind === 0) return null;
  if (kind === 4) return v;
  try {
    // WHATWG URL canonicalises IPv6 (compression, case, mapped IPv4).
    return new URL(`http://[${v}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

/**
 * `context.ip` of the current Netlify request, read the way `getContext()` from
 * `@netlify/functions` does (the runtime's `globalThis.Netlify.context`), without
 * adding a dependency. null when not on Netlify, outside a request, or invalid.
 */
export function netlifyContextIp(): string | null {
  try {
    const ctx = (globalThis as { Netlify?: { context?: { ip?: unknown } | null } }).Netlify?.context;
    return typeof ctx?.ip === "string" ? validIp(ctx.ip) : null;
  } catch {
    return null;
  }
}

function forwardedIp(headers: Headers): string | null {
  const first = headers.get("x-forwarded-for")?.split(",")[0];
  return validIp(first) ?? validIp(headers.get("x-real-ip"));
}

/**
 * The client IP to key the in-memory limiter on, or null when no valid one
 * exists. Cloudflare: only `cf-connecting-ip` (the edge overwrites it; a
 * forged X-Forwarded-For is never consulted). Vercel and Netlify/unknown:
 * unchanged from before WEB-175.
 */
export function clientIp(
  headers: Headers,
  source: EnvSource = process.env,
  platformIp: string | null = source.VERCEL ? null : netlifyContextIp(),
): string | null {
  const platform = detectPlatform(source);
  if (platform === "cloudflare") return validIp(headers.get("cf-connecting-ip"));
  if (platform !== "vercel") {
    // The runtime's own answer first: it is not a header the caller sends.
    if (platformIp) return platformIp;
    // Present-but-invalid is rejected outright, not papered over with XFF.
    const netlify = headers.get("x-nf-client-connection-ip");
    if (netlify !== null) return validIp(netlify);
  }
  return forwardedIp(headers);
}

/**
 * The client IP for the DURABLE gate (request-gate.ts), or null when the
 * platform gives no address a caller cannot choose. Stricter than clientIp():
 *   - Cloudflare: `cf-connecting-ip` only.
 *   - Netlify/unknown: the runtime context IP only; every header (including
 *     x-nf-client-connection-ip, x-forwarded-for and cf-connecting-ip) is
 *     caller-controlled there and NOT trusted.
 *   - Vercel: first x-forwarded-for hop / x-real-ip (overwritten at its edge).
 */
export function trustedClientIp(
  headers: Headers,
  source: EnvSource = process.env,
  platformIp: string | null = source.VERCEL ? null : netlifyContextIp(),
): string | null {
  const platform = detectPlatform(source);
  if (platform === "cloudflare") return validIp(headers.get("cf-connecting-ip"));
  if (platform === "vercel") return forwardedIp(headers);
  return platformIp;
}
