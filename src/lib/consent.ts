import { HOST_MOVE_DAY } from "@/data/host-move";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";

/**
 * The privacy notice a person says they have read when they send a form.
 *
 * Here, in a module with no server dependencies, because BOTH sides need it
 * and they must not disagree: `createLead()` writes this string into
 * `lead_consents.notice_version`, and the form shows the person which notice
 * it is. If the displayed date and the recorded one drift, the row stops
 * meaning what it says — which is the entire reason it is a versioned row
 * rather than a boolean. The names `consent` and `lead_consents` are older
 * than the text of the box: it says "read", not "agree".
 *
 * `src/server/leads.ts` cannot own it: it imports `pg`, so a client
 * component that read the constant from there would pull a database driver
 * into the browser bundle.
 *
 * Bump this when the /privacy copy changes in what it tells a person. `tests/privacy-claim-anchor.test.ts` and the lead
 * tests anchor the pairing. The next notice brings its own version with the same
 * switch that shows it (YL-073).
 */
/**
 * The words of the notice changed after the day of the move: that day, then the day of the new words. A day that is not
 * listed is its own version. The publishing check reads this list (`scripts/ops/cut-over-check.mjs`).
 */
const NEW_WORDS_AFTER_MOVE: Readonly<Record<string, string>> = {};
/** The page names the company that hosts the site from the day of the move on, so that day is a version of its own. */
const PUBLISHED_NOTICE_VERSION: string = NEW_WORDS_AFTER_MOVE[HOST_MOVE_DAY ?? ""] ?? HOST_MOVE_DAY ?? "2026-10-20";
export const CURRENT_NOTICE_VERSION: string =
  PRIVACY_NOTICE_LIVE && NEXT_NOTICE_VERSION ? NEXT_NOTICE_VERSION : PUBLISHED_NOTICE_VERSION;
