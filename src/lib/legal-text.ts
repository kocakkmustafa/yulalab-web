import { LEGAL_PLACES } from "@/data/legal-places";
import { LEGAL_STEP_NAMES, LEGAL_STEPS, type LegalStep, type LegalSteps } from "@/data/legal-steps";
import source from "@/data/legal-text.json";
import { LEGAL_VERSIONS, type LegalChange, type LegalDoc, type LegalDocKey } from "@/data/legal-versions";
import { PRIVACY_NOTICE, type PrivacyNotice } from "@/data/privacy-notice";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import type { Locale } from "@/i18n/locales";
import { joinSentences, languageProblems, tokens } from "@/lib/all-languages";
import { siteDate } from "@/lib/public-registry";

/**
 * YL-025: the next texts of the terms and of the privacy and deletion pages, behind `PRIVACY_NOTICE_LIVE`. The switch off:
 * every function here gives back what it was given. On: the paragraph of `legal-text.json`.
 *
 * Server only: the fourteen languages must not reach the browser (`tests/client-content-catalogue.test.ts`).
 */
export type ParagraphId = keyof typeof source.paragraphs;
type Texts = Record<Locale, string>;
interface Part {
  /** Shown when all of these have their day. */
  when?: LegalStep[];
  /** Not shown when all of these have their day. */
  unless?: LegalStep[];
  text?: Texts;
  /** In place of a text of its own: the published paragraph, as the page has it. */
  published?: true;
}
interface Note { docs: LegalDocKey[]; step?: LegalStep; text: Texts }

export interface LegalText {
  accountName: { subject: string[]; rules: Record<Locale, [string, string][]> };
  paragraphs: Record<ParagraphId, Part[]>;
  notes: Note[];
}
export const LEGAL_TEXT = source as unknown as LegalText;

const realDay = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
};

/** What is wrong with the texts and the names of their days, whether they are shown or not. */
export function legalTextProblems(legal: LegalText = LEGAL_TEXT, notice: PrivacyNotice | null = PRIVACY_NOTICE): string[] {
  const problems: string[] = [];
  const used = new Set<string>();
  const step = (where: string, names: readonly string[] = []) => {
    for (const name of names) {
      used.add(name);
      if (!(LEGAL_STEP_NAMES as readonly string[]).includes(name)) problems.push(`${where}: unknown step ${name}`);
    }
  };
  for (const [id, parts] of Object.entries(legal.paragraphs)) {
    if (parts.length === 0) problems.push(`${id}: no text`);
    parts.forEach((part, index) => {
      step(`${id} ${index}`, part.when);
      step(`${id} ${index}`, part.unless);
      if (Boolean(part.text) === Boolean(part.published)) problems.push(`${id} ${index}: either a text or the published paragraph`);
      if (part.text) {
        problems.push(...languageProblems(`${id} ${index}`, part.text));
        if (Object.values(part.text).some((value) => tokens(value).length > 0)) problems.push(`${id} ${index}: a value nobody fills in`);
      }
    });
  }
  for (const section of notice?.sections ?? []) {
    section.paragraphs.forEach((paragraph, index) => step(`${section.id} ${index}`, paragraph.later?.map((sentence) => sentence.step)));
  }
  // A step that only a note names changes no text.
  for (const name of LEGAL_STEP_NAMES) if (!used.has(name)) problems.push(`${name}: used by no paragraph`);
  legal.notes.forEach((note, index) => {
    if (note.step) step(`note ${index}`, [note.step]);
    problems.push(...languageProblems(`note ${index}`, note.text));
  });
  return problems;
}

/** What keeps the texts from being shown on this day. */
export function legalDayProblems(
  version: string | null = NEXT_NOTICE_VERSION,
  steps: LegalSteps = LEGAL_STEPS,
  places: Readonly<Record<string, Readonly<Texts> | null>> = LEGAL_PLACES,
  today = siteDate(new Date()),
): string[] {
  const problems: string[] = [];
  const day = (where: string, value: string) => {
    if (!realDay(value)) problems.push(`${where}: not a day: ${value}`);
    else if (value > today) problems.push(`${where}: still to come: ${value}`);
  };
  if (version === null) problems.push("the version has no day");
  else day("version", version);
  for (const name of LEGAL_STEP_NAMES) if (steps[name] !== null) day(name, steps[name]);
  // The list of versions runs backwards from the newest, so the next one comes after every one that is published.
  for (const doc of new Set(LEGAL_TEXT.notes.filter(({ step }) => !step).flatMap(({ docs }) => docs))) {
    const published = LEGAL_VERSIONS[doc].current.date;
    if (version !== null && version <= published) problems.push(`version: not after ${published}, the version of ${doc}`);
  }
  // The version is what a person confirms to have read, so a new sentence in the notice needs a new one.
  for (const { step } of (PRIVACY_NOTICE?.sections ?? []).flatMap((section) => section.paragraphs.flatMap((paragraph) => paragraph.later ?? []))) {
    const from = steps[step];
    if (from !== null && version !== null && from > version) problems.push(`${step}: the notice needs a version of ${from} or later`);
  }
  for (const [name, text] of Object.entries(places)) problems.push(...(text ? languageProblems(name, text) : [`${name}: empty`]));
  return problems;
}

let checked = false;
/** With the switch on, a text that is not right stops the build on every page that asks for one. */
function ready(): boolean {
  if (!PRIVACY_NOTICE_LIVE) return false;
  if (!checked) {
    const problems = [...legalTextProblems(), ...legalDayProblems()];
    if (problems.length > 0) throw new Error(`The legal texts are on but not ready:\n${problems.join("\n")}`);
    checked = true;
  }
  return true;
}

const met = (step: LegalStep) => LEGAL_STEPS[step] !== null;

/** The name of the shared account in a text that is shown today. */
function renamed(locale: string, value: string): string {
  if (!met("accountName")) return value;
  const rules = LEGAL_TEXT.accountName.rules[locale as Locale] ?? LEGAL_TEXT.accountName.rules.en;
  return rules.reduce((text, [pattern, name]) => text.replace(new RegExp(pattern, "g"), name), accountSubject(value));
}

/** The subject of the deletion mail, alone or inside a text. */
export function accountSubject(value: string): string {
  const [from, to] = LEGAL_TEXT.accountName.subject;
  return ready() && met("accountName") ? value.replaceAll(from, to) : value;
}

/** A published text whose only change is the name of the shared account. */
export function accountName(locale: string, published: string): string {
  return ready() ? renamed(locale, published) : published;
}

/** The paragraph `id`; `published` is the one the page shows while the switch is off. */
export function nextText(id: ParagraphId, locale: string, published: string): string {
  if (!ready()) return published;
  const shown = LEGAL_TEXT.paragraphs[id]
    .filter(({ when, unless }) => (!when || when.every(met)) && !unless?.every(met))
    .map((part) => part.text?.[locale as Locale] ?? published);
  if (shown.length === 0) throw new Error(`The legal texts are on but ${id} is empty`);
  return renamed(locale, joinSentences(locale, shown));
}

/** The versions of a page: the published ones, before them one for every day on which its text changed. */
export function legalDoc(doc: LegalDocKey): LegalDoc {
  const published = LEGAL_VERSIONS[doc];
  if (!ready()) return published;
  const first = NEXT_NOTICE_VERSION as string;
  const days = new Map<string, LegalChange[]>();
  for (const { docs, step, text } of LEGAL_TEXT.notes) {
    const from = step ? LEGAL_STEPS[step] : first;
    if (!docs.includes(doc) || from === null) continue;
    const day = from > first ? from : first;
    days.set(day, [...(days.get(day) ?? []), { tr: text.tr, en: text.en, all: text }]);
  }
  const versions = [...days].sort(([a], [b]) => (a < b ? 1 : -1)).map(([date, changes]) => ({ date, changes }));
  if (versions.length === 0) return published;
  const [current, ...earlier] = [...versions, published.current];
  return {
    current,
    archive: [...earlier.map(({ date, changes }) => ({ date, changes: changes.map(({ tr, en }) => [tr, en] as const) })), ...published.archive],
  };
}

/** The page's "Last updated" date (always the date of the current version). */
export const lastUpdated = (doc: LegalDocKey): string => legalDoc(doc).current.date;
