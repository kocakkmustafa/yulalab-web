import { HOST_MOVE_DAY } from "@/data/host-move";
import texts from "@/data/host-text.json";
import { LEGAL_VERSIONS, type ArchivedLegalVersion, type LegalDoc, type LegalDocKey, type LegalVersion } from "@/data/legal-versions";
import type { Locale } from "@/i18n/locales";
import { siteDate } from "@/lib/public-registry";

/**
 * The sentences that name the company that hosts this site, from the day of the move on. Without that day every function here
 * gives back what it was given, or nothing.
 *
 * Server only: the fourteen languages must not reach the browser (`tests/client-content-catalogue.test.ts`).
 */
const DOC: LegalDocKey = "privacy-motion";

/** What keeps the day from being right; `published` is the newest version of the page that is older than the move. */
export function hostDayProblems(day: string, published: string, today = siteDate(new Date())): string[] {
  const date = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime()) || !date.toISOString().startsWith(day)) return [`not a day: ${day}`];
  if (day > today) return [`still to come: ${day}`];
  return day <= published ? [`not after ${published}, the version of ${DOC}`] : [];
}

/** The day, or `null` before the move. One that is not right stops the build on every page that asks. */
function moved(day: string | null): string | null {
  if (day === null) return null;
  const { current, archive } = LEGAL_VERSIONS[DOC];
  // A page may have versions newer than the move; the day is compared with the newest one that is not.
  const before = [current, ...archive].find((version) => version.date <= day) ?? current;
  const problems = hostDayProblems(day, before.date);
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

const archived = ({ date, changes }: LegalVersion): ArchivedLegalVersion => ({ date, changes: changes.map(({ tr, en }) => [tr, en] as const) });

/** The published versions of a page, with the one the move adds in its place by date. */
export function withHostMove(doc: LegalDocKey, published: LegalDoc, move = HOST_MOVE_DAY): LegalDoc {
  const day = moved(move);
  const entries = ENTRIES[doc];
  if (day === null || !entries) return published;
  const { current, archive } = published;
  const added = { date: day, changes: entries.map((all) => ({ tr: all.tr, en: all.en, all })) };
  // Its texts exist in every language, so they stay in the language of the page.
  if (current.date > day) return { current, archive: [{ ...archived(added), all: entries }, ...archive].sort((a, b) => b.date.localeCompare(a.date)) };
  return { current: added, archive: [archived(current), ...archive] };
}

/** The sentence of the Motion page on who sends account mail and who hosts the site; `published` is the one before the move. */
export const hostProviders = (locale: string, published: string): string => (moved(HOST_MOVE_DAY) ? texts.motion[locale as Locale] : published);

/** The sentence of the site's own privacy page; `null` before the move. */
export const hostSentence = (locale: string): string | null => (moved(HOST_MOVE_DAY) ? texts.site[locale as Locale] : null);
