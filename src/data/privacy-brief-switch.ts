/**
 * WEBSITE-M50: the day on which the "in brief" block (`privacy-brief.json`) is first on a privacy page. YYYY-MM-DD in
 * Türkiye; `null`: the page has no such block.
 *
 * The block is a change that a reader sees, so the page needs a version of that day or a later one first: the date under its
 * heading (`legal-versions.ts`, `PUBLISHED_NOTICE_VERSION` or `NEXT_NOTICE_VERSION` for the site's own page, the date in the
 * page of Burun Farkı). Without it `src/lib/privacy-brief.ts` stops the build. Each page is switched on by itself, after its
 * lines were compared with its text once more. Way back: `null` and a new build.
 */
export const PRIVACY_BRIEF_PAGES = ["privacy", "privacy-lifeos", "privacy-motion", "privacy-braavolabs", "privacy-burunfarki"] as const;
export type PrivacyBriefPage = (typeof PRIVACY_BRIEF_PAGES)[number];

export const PRIVACY_BRIEF_DAYS: Readonly<Record<PrivacyBriefPage, string | null>> = {
  privacy: null,
  "privacy-lifeos": null,
  "privacy-motion": null,
  "privacy-braavolabs": null,
  "privacy-burunfarki": null,
};
