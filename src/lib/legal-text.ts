import { LEGAL_PLACES } from "@/data/legal-places";
import { LEGAL_COMPANIES, LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, LEGAL_RECIPIENT_NAMES, LEGAL_RECIPIENTS, type LegalCompanies, type LegalRecipients } from "@/data/legal-recipients";
import { LEGAL_STEP_AFTER, LEGAL_STEP_NAMES, LEGAL_STEP_PARTS, LEGAL_STEPS, LEGAL_TEXT_DAY, type LegalStep, type LegalStepParts, type LegalSteps } from "@/data/legal-steps";
import { MAIL_PROVIDER, type MailProvider } from "@/data/mail-provider-switch";
import google from "@/data/mail-sender-google.json";
import ses from "@/data/mail-sender-ses.json";
import source from "@/data/legal-text.json";
import wording from "@/data/legal-wording.json";
import { LEGAL_VERSIONS, type LegalChange, type LegalDoc, type LegalDocKey } from "@/data/legal-versions";
import { companyChoices, PRIVACY_NOTICE, type PrivacyNotice } from "@/data/privacy-notice";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { TERMS_NOTICE_DAYS, TERMS_STARTS, type TermsStart } from "@/data/terms-starts";
import type { Locale } from "@/i18n/locales";
import { withHostMove } from "@/lib/host-text";
import { joinSentences, languageProblems, TOKEN, tokens } from "@/lib/all-languages";
import { COMPANY_TOKENS, companyValue } from "@/lib/legal-companies";
import { keepDates } from "@/lib/locale-format";
import { text as publishedText } from "@/lib/localized";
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
  /** Shown when one of these has its day. */
  any?: LegalStep[];
  /** Not shown when all of these have their day. */
  unless?: LegalStep[];
  /** Not shown when one of these has its day. */
  none?: LegalStep[];
  text?: Texts;
  /** In place of a text of its own: the published paragraph, as the page has it. */
  published?: true;
}
interface Note {
  docs: LegalDocKey[];
  step?: LegalStep;
  /** Every note of the terms says it: `wait`, a significant change that applies from a later day; `words`, no significant change. */
  terms?: "wait" | "words";
  text: Texts;
}

export interface LegalText {
  accountName: { subject: string[]; rules: Record<Locale, [string, string][]> };
  paragraphs: Record<ParagraphId, Part[]>;
  notes: Note[];
  /** `{from}` is the day of `terms-starts.ts`. */
  termsStart: { applies: Texts; earlier: Texts };
}
/** One paragraph names the sender of the mails (YL-094). */
export function legalTextFor(provider: MailProvider): LegalText {
  const legal = source as unknown as LegalText;
  if (provider === "sendgrid") return legal;
  const { webForm } = { google, ses }[provider];
  return { ...legal, paragraphs: { ...legal.paragraphs, "motion.webForm": [{ text: webForm }] } };
}
export const LEGAL_TEXT = legalTextFor(MAIL_PROVIDER);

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
      step(`${id} ${index}`, part.any);
      step(`${id} ${index}`, part.unless);
      step(`${id} ${index}`, part.none);
      if (Boolean(part.text) === Boolean(part.published)) problems.push(`${id} ${index}: either a text or the published paragraph`);
      if (part.text) {
        problems.push(...languageProblems(`${id} ${index}`, part.text));
        if (Object.values(part.text).some((value) => tokens(value).some((name) => !COMPANY_TOKENS.includes(name)))) problems.push(`${id} ${index}: a value nobody fills in`);
      }
    });
  }
  for (const section of notice?.sections ?? []) {
    section.paragraphs.forEach((paragraph, index) => step(`${section.id} ${index}`, paragraph.later?.map((sentence) => sentence.step)));
  }
  // A step that only a note names changes no text.
  for (const name of LEGAL_STEP_NAMES) if (!used.has(name)) problems.push(`${name}: used by no paragraph`);
  // Without its note a change of the terms would have no first day and no line under "What changed".
  for (const [id, parts] of Object.entries(legal.paragraphs)) {
    if (!id.startsWith("terms.")) continue;
    for (const name of new Set(parts.flatMap(({ when, any, unless, none }) => [...(when ?? []), ...(any ?? []), ...(unless ?? []), ...(none ?? [])]))) {
      if (!legal.notes.some((note) => note.step === name && note.docs.includes("terms"))) problems.push(`${id}: no note of the terms for ${name}`);
    }
  }
  legal.notes.forEach((note, index) => {
    if (note.step) step(`note ${index}`, [note.step]);
    problems.push(...languageProblems(`note ${index}`, note.text));
    if (note.docs.includes("terms") !== (note.terms === "wait" || note.terms === "words")) problems.push(`note ${index}: a note of the terms, and no other, says wait or words`);
  });
  for (const [name, text] of Object.entries(legal.termsStart)) {
    problems.push(...languageProblems(name, text));
    if (String(tokens(text.tr)) !== "from") problems.push(`${name}: names the day once`);
  }
  return problems;
}

/** The day a step is on the page: not before the first day of the texts. */
const shownOn = (step: LegalStep | undefined, first: string, steps: LegalSteps): string | null => {
  const from = step ? steps[step] : first;
  return from === null ? null : from > first ? from : first;
};
const daysLater = (day: string, count: number) => new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/** Every significant change of the terms has its first day, and no other day has one. */
function termsStartProblems(first: string, steps: LegalSteps, starts: readonly TermsStart[]): string[] {
  const problems: string[] = [];
  const days = LEGAL_TEXT.notes.flatMap(({ terms, step }) => (terms === "wait" ? shownOn(step, first, steps) ?? [] : []));
  for (const day of new Set(days)) {
    const count = starts.filter((start) => start.day === day).length;
    if (count !== 1) problems.push(`terms of ${day}: ${count === 0 ? "no first day" : "two first days"}`);
  }
  starts.forEach(({ day, told, from }, index) => {
    if (!days.includes(day)) problems.push(`terms of ${day}: no significant change on this day`);
    else if (!realDay(told)) problems.push(`terms of ${day}: not a day: ${told}`);
    else if (!realDay(from)) problems.push(`terms of ${day}: not a day: ${from}`);
    else if (told < day) problems.push(`terms of ${day}: told on ${told}, before they can be read`);
    // The day of telling is not over when the last person is told, so it does not count.
    else if (from <= daysLater(told, TERMS_NOTICE_DAYS)) problems.push(`terms of ${day}: apply from ${from}, less than ${TERMS_NOTICE_DAYS} whole days after ${told}`);
    // Never more than two texts at a time: the one in force and the next one.
    if (index > 0 && day < starts[index - 1].from) problems.push(`terms of ${day}: the terms before them do not apply yet`);
  });
  return problems;
}

/** A text on several things is true only when all of them are so: one day for the parts, and the same one for the step. */
function stepPartProblems(first: string | null, steps: LegalSteps, parts: LegalStepParts): string[] {
  const problems: string[] = [];
  const shownFrom = (day: string | null) => (day !== null && first !== null && day < first ? first : day);
  for (const [name, days] of Object.entries(parts) as [LegalStep, Readonly<Record<string, string | null>>][]) {
    const [one, ...others] = new Set(Object.values(days).map(shownFrom));
    if (others.length > 0) problems.push(`${name}: one day for all its parts: ${Object.entries(days).map(([part, day]) => `${part} ${day ?? "no day"}`).join(", ")}`);
    else if (shownFrom(steps[name]) !== one) problems.push(`${name}: ${steps[name] ?? "no day"}, but its parts are so from ${one ?? "no day"}`);
  }
  return problems;
}

/** What keeps the texts from being shown on this day. */
export function legalDayProblems(
  version: string | null = NEXT_NOTICE_VERSION,
  steps: LegalSteps = LEGAL_STEPS,
  places: Readonly<Record<string, Readonly<Texts> | null>> = LEGAL_PLACES,
  today = siteDate(new Date()),
  starts: readonly TermsStart[] = TERMS_STARTS,
  first: string | null = LEGAL_TEXT_DAY,
  recipients: LegalRecipients = LEGAL_RECIPIENTS,
  companies: LegalCompanies = LEGAL_COMPANIES,
  parts: LegalStepParts = LEGAL_STEP_PARTS,
): string[] {
  const problems: string[] = [];
  const day = (where: string, value: string) => {
    if (!realDay(value)) problems.push(`${where}: not a day: ${value}`);
    else if (value > today) problems.push(`${where}: still to come: ${value}`);
  };
  if (version === null) problems.push("the version has no day");
  else day("version", version);
  if (first === null) problems.push("the texts have no first day");
  else day("first day", first);
  if (first !== null && version !== null && first > version) problems.push(`first day: after the version of ${version}`);
  for (const name of LEGAL_STEP_NAMES) if (steps[name] !== null) day(name, steps[name]);
  for (const [name, days] of Object.entries(parts)) for (const [part, value] of Object.entries(days)) if (value !== null) day(`${name} ${part}`, value);
  for (const [name, earlier] of Object.entries(LEGAL_STEP_AFTER) as [LegalStep, LegalStep][]) {
    const [from, base] = [steps[name], steps[earlier]];
    if (from !== null && (base === null || from < base)) problems.push(`${name}: not before ${earlier}; give ${earlier} the same day or an earlier one`);
  }
  // Only days that are right can be compared.
  if (problems.length === 0) {
    problems.push(...stepPartProblems(first, steps, parts));
    if (first !== null) problems.push(...termsStartProblems(first, steps, starts));
  }
  // The list of versions runs backwards from the newest, so the next one comes after every one that is published.
  for (const doc of new Set(LEGAL_TEXT.notes.filter(({ step }) => !step).flatMap(({ docs }) => docs))) {
    const { date: published, afterTexts } = withHostMove(doc, LEGAL_VERSIONS[doc]).current;
    if (first !== null && !afterTexts && first <= published) problems.push(`first day: not after ${published}, the version of ${doc}`);
    if (first !== null && afterTexts && published < first) problems.push(`${doc}: the version of ${published} is before the first day`);
  }
  // The version is what a person confirms to have read, so a new sentence in the notice needs a new one.
  for (const { step } of (PRIVACY_NOTICE?.sections ?? []).flatMap((section) => section.paragraphs.flatMap((paragraph) => paragraph.later ?? []))) {
    const from = steps[step];
    if (from !== null && version !== null && from > version) problems.push(`${step}: the notice needs a version of ${from} or later`);
  }
  for (const [name, text] of Object.entries(places)) problems.push(...(text ? languageProblems(name, text) : [`${name}: empty`]));
  for (const name of LEGAL_RECIPIENT_NAMES) {
    const checked = recipients[name] ?? null;
    if (checked === null) problems.push(`recipient ${name}: no day`);
    else day(`recipient ${name}`, checked);
  }
  for (const name of LEGAL_COMPANY_NAMES) {
    if (!PRIVACY_NOTICE || !(companyChoices(PRIVACY_NOTICE, name) as readonly unknown[]).includes(companies[name])) problems.push(`company ${name}: not chosen`);
  }
  if (MAIL_PROVIDER === "google" && companies.mailSender !== companies.mailbox) problems.push("company mailSender: Google sends from our mailbox, so both are the same company");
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

/** The last significant change of the terms: its day, and the first day it applies. `null` while the switch is off. */
export function termsStart(): TermsStart | null {
  return ready() ? TERMS_STARTS.at(-1) ?? null : null;
}

export function termsStartText(name: keyof LegalText["termsStart"], locale: string, { from }: TermsStart): string {
  return keepDates(LEGAL_TEXT.termsStart[name][locale as Locale].replace("{from}", from), locale);
}

/** The name of the shared account in a text that is shown today. */
function renamed(locale: string, value: string, has = met): string {
  if (!has("accountName")) return value;
  const rules = LEGAL_TEXT.accountName.rules[locale as Locale] ?? LEGAL_TEXT.accountName.rules.en;
  const [from, to] = LEGAL_TEXT.accountName.subject;
  return rules.reduce((text, [pattern, name]) => text.replace(new RegExp(pattern, "g"), name), value.replaceAll(from, to));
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

/** The parts of a paragraph that are shown, joined; `null` when none is. */
function shownText(id: ParagraphId, locale: string, published: string, has: (step: LegalStep) => boolean): string | null {
  const shown = LEGAL_TEXT.paragraphs[id]
    .filter(({ when, any, unless, none }) => (!when || when.every(has)) && (!any || any.some(has)) && !unless?.every(has) && !none?.some(has))
    .map((part) => part.text?.[locale as Locale].replace(TOKEN, (token, name: string) => companyValue(name, locale as Locale) ?? token) ?? published);
  return shown.length === 0 ? null : renamed(locale, joinSentences(locale, shown), has);
}

/** Which steps count on the page of today or, with `before`, on the page until that day; `null`: the published words. */
function stepsAt(before?: string): ((step: LegalStep) => boolean) | null {
  if (!ready()) return null;
  if (!before) return met;
  const first = LEGAL_TEXT_DAY as string;
  return before <= first ? null : (step) => (shownOn(step, first, LEGAL_STEPS) ?? before) < before;
}

/** A paragraph the published page does not have: `null` while the switch is off or its step has no day. */
export function addedText(id: ParagraphId, locale: string, before?: string): string | null {
  const has = stepsAt(before);
  return has ? shownText(id, locale, "", has) : null;
}

/**
 * The paragraph `id`; `published` is the one the page shows while the switch is off. With `before`, the paragraph as the page
 * had it until that day.
 */
export function nextText(id: ParagraphId, locale: string, published: string, before?: string): string {
  const has = stepsAt(before);
  if (!has) return published;
  const shown = shownText(id, locale, published, has);
  if (shown === null) throw new Error(`The legal texts are on but ${id} is empty`);
  return shown;
}

/** Whether the page shows the next texts; `false` for the words that were published before them, also in the earlier terms of that time. */
export const showsNext = (before?: string): boolean => ready() && !(before && before <= (LEGAL_TEXT_DAY as string));

export type LegalPage = LegalDocKey | "privacy";
/** Names and forms of address in a published text that is otherwise unchanged: `[published, next]`, per page and language. */
export const LEGAL_WORDING = wording as unknown as Record<"all" | LegalPage, Partial<Record<Locale, [string, string][]>> | undefined>;

export function reworded(page: LegalPage, locale: string, value: string): string {
  const rules = [LEGAL_WORDING.all, LEGAL_WORDING[page]].flatMap((one) => one?.[locale as Locale] ?? []);
  return rules.reduce((left, [from, to]) => left.replaceAll(from, to), value);
}

/**
 * `text`, `nextText` and `addedText` for one page, with its wording. The switch off, or `before` not later than the first day of the
 * texts: the published words.
 */
export function legalPage(page: LegalPage, before?: string) {
  const own = (locale: string, value: string) => (showsNext(before) ? reworded(page, locale, value) : value);
  return {
    text: (...args: Parameters<typeof publishedText>) => own(args[0], publishedText(...args)),
    nextText: (id: ParagraphId, locale: string, published: string) => own(locale, nextText(id, locale, published, before)),
    addedText: (id: ParagraphId, locale: string) => {
      const added = addedText(id, locale, before);
      return added === null ? null : own(locale, added);
    },
  };
}

/** The versions of a page: the published ones, and one for every day on which its text changed. */
export function legalDoc(doc: LegalDocKey): LegalDoc {
  const published = withHostMove(doc, LEGAL_VERSIONS[doc]);
  if (!ready()) return published;
  // A page can also be changed by itself, later than a step, so the published version takes its place by date.
  const days = new Map<string, readonly LegalChange[]>([[published.current.date, published.current.changes]]);
  for (const { docs, step, text } of LEGAL_TEXT.notes) {
    const day = shownOn(step, LEGAL_TEXT_DAY as string, LEGAL_STEPS);
    if (!docs.includes(doc) || day === null) continue;
    days.set(day, [...(days.get(day) ?? []), { tr: text.tr, en: text.en, all: text }]);
  }
  const [newest, ...earlier] = [...days].sort(([a], [b]) => (a < b ? 1 : -1)).map(([date, changes]) => ({ date, changes }));
  // Until new terms apply, a later step changes them once more. The box then still names, in every language, all that differs from the
  // terms in force; the list of earlier versions alone would say it in Turkish and English.
  const waiting = doc === "terms" ? TERMS_STARTS.find(({ day, from }) => day < newest.date && newest.date < from) : undefined;
  const pending = waiting ? earlier.filter(({ date }) => date >= waiting.day).flatMap(({ changes }) => changes) : [];
  return {
    current: { ...newest, changes: [...newest.changes, ...pending] },
    archive: [...earlier.map(({ date, changes }) => ({ date, changes: changes.map(({ tr, en }) => [tr, en] as const) })), ...published.archive]
      .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1)),
  };
}

/** The page's "Last updated" date (always the date of the current version). */
export const lastUpdated = (doc: LegalDocKey): string => legalDoc(doc).current.date;
