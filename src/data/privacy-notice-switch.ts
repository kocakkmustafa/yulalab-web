/**
 * YL-073: the switch for the next site privacy notice (`privacy-notice.ts`). A constant, not an environment variable:
 * the pages are built ahead and the contact route runs later, and both must name the same notice version.
 *
 * The same switch shows the next texts of the terms and of the privacy and deletion pages (`src/lib/legal-text.ts`) and
 * the recipients they name (`privacy-facts.ts`).
 *
 * On: the version has its day, every place and every recipient is filled (`legalDayProblems`), the tests of these texts are
 * green, then `true` here in a commit of its own. Way back: `false` and a new build.
 *
 * Kept apart from the text: `src/lib/consent.ts` is in the browser bundle, the fourteen texts must not be.
 */
export const PRIVACY_NOTICE_LIVE: boolean = false;

/** YYYY-MM-DD, the Türkiye date of the next notice; `null` while there is none. */
export const NEXT_NOTICE_VERSION: string | null = null;
