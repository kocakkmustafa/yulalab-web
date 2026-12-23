/**
 * The day from which a significant change of the terms applies. Section 13 of the terms: such a change is announced at least
 * 30 days before it takes effect. One entry for every day on which a note of `legal-text.json` with `"terms": "wait"` appears,
 * the earliest first:
 *
 *   day   the day the text is on the page (the version, or the day of a step in `legal-steps.ts`)
 *   from  the first day the new terms apply, at least `TERMS_NOTICE_DAYS` later
 *
 * Until `from` the earlier terms are in force and stay readable at the end of the page. Nothing here is shown while
 * `PRIVACY_NOTICE_LIVE` is off; on, `src/lib/legal-text.ts` stops the build when an entry is missing or not right.
 */
export interface TermsStart { day: string; from: string }

export const TERMS_NOTICE_DAYS = 30;
export const TERMS_STARTS: readonly TermsStart[] = [];
