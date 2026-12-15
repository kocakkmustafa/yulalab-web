/**
 * Target-category lookup shared by the browser analytics client and the
 * server-side event validator (WEB-180-F2).
 *
 * Deliberately imports NOTHING from the claims registry: the client bundle
 * must not carry published claim text. The host list is the only data the
 * browser needs; `events.ts` re-exports these names unchanged.
 */

/** Exactly the three values categoryForHost() can return. */
export type TargetCategory = "store" | "web" | "internal";

/** Our own surfaces, so an internal CTA target is not treated as a stranger. */
export const FIRST_PARTY_HOSTS = ["yulalab.com", "www.yulalab.com", "links.yulalab.com"];

/**
 * Server-side truth for the target category. The client sends one, but a
 * sender that mislabels a store click as `internal` would silently corrupt
 * the outbound/store split, so the server decides and the client's value is
 * only a hint.
 */
export function categoryForHost(host: string): TargetCategory {
  if (host === "apps.apple.com" || host === "play.google.com") return "store";
  if (FIRST_PARTY_HOSTS.includes(host)) return "internal";
  return "web";
}
