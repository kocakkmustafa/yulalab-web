import { HOST_MOVE_DAY } from "@/data/host-move";
import texts from "@/data/host-text.json";
import type { LegalDoc, LegalDocKey } from "@/data/legal-versions";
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

/** The published versions of a page, with the one the move adds. A day that is not right stops the build. */
export function withHostMove(doc: LegalDocKey, published: LegalDoc, day = HOST_MOVE_DAY): LegalDoc {
  if (day === null || doc !== DOC) return published;
  const { current, archive } = published;
  const problems = hostDayProblems(day, current.date);
  if (problems.length > 0) throw new Error(`The day of the move is not right: ${problems.join(", ")}`);
  return {
    current: { date: day, changes: [{ tr: texts.change.tr, en: texts.change.en, all: texts.change }] },
    archive: [{ date: current.date, changes: current.changes.map(({ tr, en }) => [tr, en] as const) }, ...archive],
  };
}

/** The sentence of the Motion page on who sends account mail and who hosts the site; `published` is the one before the move. */
export const hostProviders = (locale: string, published: string): string => (HOST_MOVE_DAY === null ? published : texts.motion[locale as Locale]);

/** The sentence of the site's own privacy page; `null` before the move. */
export const hostSentence = (locale: string): string | null => (HOST_MOVE_DAY === null ? null : texts.site[locale as Locale]);
