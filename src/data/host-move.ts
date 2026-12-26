/**
 * The day on which this site moves to its next host, YYYY-MM-DD in Türkiye; `null` while it is served by the host of today.
 *
 * It decides which company the published privacy pages name, and which dated entries "What changed" gets on the two Motion pages
 * and the LifeOS page on that day (`src/lib/host-text.ts`). Nothing else. It does not depend on
 * `PRIVACY_NOTICE_LIVE`: the next notice names the next host by itself and takes these sentences off again.
 *
 * On: the day of the move here, in a commit of its own, not before that day (a day still to come stops the build).
 * Kept apart from the texts: `src/lib/consent.ts` is in the browser bundle, the fourteen languages must not be.
 */
export const HOST_MOVE_DAY: string | null = "2026-12-26";
