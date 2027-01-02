import source from "@/data/privacy-brief.json";
import { PRIVACY_BRIEF_DAYS, PRIVACY_BRIEF_PAGES, type PrivacyBriefPage } from "@/data/privacy-brief-switch";
import type { Locale } from "@/i18n/locales";
import { languageProblems, tokens } from "@/lib/all-languages";
import { siteDate } from "@/lib/public-registry";

/** Server only, like the other legal texts: the fourteen languages must not reach the browser (`tests/client-content-catalogue.test.ts`). */
type Texts = Record<Locale, string>;
export interface PrivacyBrief {
  heading: Texts;
  pages: Record<PrivacyBriefPage, Texts[]>;
}
export const PRIVACY_BRIEF: PrivacyBrief = source;

/** What is wrong with the lines, whether they are shown or not. */
export function privacyBriefProblems(brief: PrivacyBrief = PRIVACY_BRIEF): string[] {
  const problems = languageProblems("heading", brief.heading);
  for (const page of PRIVACY_BRIEF_PAGES) {
    const lines = brief.pages[page] ?? [];
    if (lines.length === 0) problems.push(`${page}: no line`);
    lines.forEach((line, index) => {
      problems.push(...languageProblems(`${page} ${index}`, line));
      if (tokens(line.tr ?? "").length > 0) problems.push(`${page} ${index}: a value nobody fills in`);
    });
  }
  return problems;
}

/** What keeps the block from being on a page since `day`. `version` is the date that stands under the heading of the page. */
export function privacyBriefDayProblems(page: PrivacyBriefPage, day: string, version: string, today = siteDate(new Date())): string[] {
  const date = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime()) || !date.toISOString().startsWith(day)) return [`${page}: not a day: ${day}`];
  const problems: string[] = [];
  if (day > today) problems.push(`${page}: still to come: ${day}`);
  if (version < day) problems.push(`${page}: the page needs a version of ${day} or later, it has ${version}`);
  return problems;
}

/** The block of a page, or `null` while it has no day. A block that is on but not right stops the build. */
export function shownPrivacyBrief(page: PrivacyBriefPage, locale: Locale, version: string): { heading: string; lines: string[] } | null {
  const day = PRIVACY_BRIEF_DAYS[page];
  if (day === null) return null;
  const problems = [...privacyBriefProblems(), ...privacyBriefDayProblems(page, day, version)];
  if (problems.length > 0) throw new Error(`The "in brief" block is on but not ready:\n${problems.join("\n")}`);
  return { heading: PRIVACY_BRIEF.heading[locale], lines: PRIVACY_BRIEF.pages[page].map((line) => line[locale]) };
}
