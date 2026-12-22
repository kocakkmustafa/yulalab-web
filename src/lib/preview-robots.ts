import type { Metadata } from "next";

/**
 * YL-031: the robots meta tag of a Cloudflare preview build, next to the `X-Robots-Tag` header that
 * next.config.mjs adds under the same condition (`YULA_PREVIEW_NOINDEX` is exactly "1", ignored on
 * Netlify). Any other build gets `undefined`: no tag, output unchanged. robots.txt stays open on the
 * preview on purpose: a crawler that may not fetch a page never sees its noindex.
 */
export function previewRobots(env: Record<string, string | undefined> = process.env): Metadata["robots"] {
  return env.YULA_PREVIEW_NOINDEX === "1" && !env.NETLIFY ? { index: false, follow: false } : undefined;
}
