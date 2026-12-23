/**
 * The day from which a significant change of the terms applies. Section 13 of the terms: such a change is announced at least
 * 30 days before it takes effect. One entry for every day on which a note of `legal-text.json` with `"terms": "wait"` appears,
 * the earliest first:
 *
 *   day   the day the text is on the page (`LEGAL_TEXT_DAY`, or the day of a step in `legal-steps.ts`)
 *   told  the day on which the last person was told in the app or by e-mail. Later than planned: write the real day and move `from`
 *   from  the first day the new terms apply. More than `TERMS_NOTICE_DAYS` after `told`, so that the last of them has them whole
 *
 * Until `from` the earlier terms are in force and stay readable at the end of the page. Nothing here is shown while
 * `PRIVACY_NOTICE_LIVE` is off; on, `src/lib/legal-text.ts` stops the build when an entry is missing or not right.
 */
export interface TermsStart { day: string; told: string; from: string }

export const TERMS_NOTICE_DAYS = 30;
export const TERMS_STARTS: readonly TermsStart[] = [];
