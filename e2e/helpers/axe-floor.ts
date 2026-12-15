/**
 * WEB-197: lower bound for the all-routes axe scan (e2e/a11y-all-routes.spec.ts).
 * The spec derives its route list from /sitemap.xml and proves "scanned + redirected
 * equals listed", which stays true if the sitemap shrinks. This floor is the number of
 * pages that must really be scanned per locale; it was taken from the sitemap on
 * 2026-12-15 (20 static paths + 7 projects + 3 article notes = 30 per locale, none of
 * them a redirect). Raising it when pages are added is fine; lowering it needs a reason.
 */
export const AXE_MIN_SCANNED_PER_LOCALE = {
  tr: 30,
  en: 30,
  ar: 30,
} as const;
