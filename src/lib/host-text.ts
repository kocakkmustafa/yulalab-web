import { HOST_MOVE_DAY } from "@/data/host-move";
import texts from "@/data/host-text.json";
import { LEGAL_VERSIONS, type LegalDoc, type LegalDocKey } from "@/data/legal-versions";
import type { Locale } from "@/i18n/locales";
import { siteDate } from "@/lib/public-registry";

/**
 * The sentences that name the company that hosts this site, from the day of the move on. Without that day every function here
 * gives back what it was given, or nothing.
 *
 * Server only: the fourteen languages must not reach the browser (`tests/client-content-catalogue.test.ts`).
 */
const DOC: LegalDocKey = "privacy-motion";

/** What keeps the day from being right; the newest version of the page is older than the move. */
export function hostDayProblems(day: string, published: string, today = siteDate(new Date())): string[] {
  const date = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime()) || !date.toISOString().startsWith(day)) return [`not a day: ${day}`];
  if (day > today) return [`still to come: ${day}`];
  return day <= published ? [`not after ${published}, the version of ${DOC}`] : [];
}

/** The day, or `null` before the move. One that is not right stops the build on every page that asks. */
function moved(day: string | null): string | null {
  if (day === null) return null;
  const problems = hostDayProblems(day, LEGAL_VERSIONS[DOC].current.date);
  if (problems.length > 0) throw new Error(`The day of the move is not right: ${problems.join(", ")}`);
  return day;
}

/**
 * What the day adds to "What changed". The first version at the next host is also the first with texts that lost some fixed periods,
 * so the day names them in every language, and that later changes are announced on the page and no longer in the app; the older
 * entries on this stand in Turkish and English only.
 */
const ENTRIES: Partial<Record<LegalDocKey, readonly Readonly<Record<Locale, string>>[]>> = {
  [DOC]: [texts.change, texts.periods, texts.notice],
  "delete-motion": [texts.deletionPeriods],
  "privacy-lifeos": [texts.supportPeriods],
};

/** The published versions of a page, with the one the move adds. */
export function withHostMove(doc: LegalDocKey, published: LegalDoc, move = HOST_MOVE_DAY): LegalDoc {
  const day = moved(move);
  const entries = ENTRIES[doc];
  if (day === null || !entries) return published;
  const { current, archive } = published;
  return {
    current: { date: day, changes: entries.map((all) => ({ tr: all.tr, en: all.en, all })) },
    archive: [{ date: current.date, changes: current.changes.map(({ tr, en }) => [tr, en] as const) }, ...archive],
  };
}

/** The sentence of the Motion page on who sends account mail and who hosts the site; `published` is the one before the move. */
export const hostProviders = (locale: string, published: string): string => (moved(HOST_MOVE_DAY) ? texts.motion[locale as Locale] : published);

/** The sentence of the site's own privacy page; `null` before the move. */
export const hostSentence = (locale: string): string | null => (moved(HOST_MOVE_DAY) ? texts.site[locale as Locale] : null);
