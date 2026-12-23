import { NOTICE_CONDITIONS, PRIVACY_NOTICE, type NoticeCondition, type NoticeParagraph, type PrivacyNotice } from "@/data/privacy-notice";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { NEXT_RECIPIENTS, PRIVACY_PERIODS } from "@/data/privacy-facts";
import { LEGAL_COMPANIES, LEGAL_COMPANY_CHOICES, LEGAL_COMPANY_NAMES, type LegalCompanies, type LegalCompanyName } from "@/data/legal-recipients";
import { LEGAL_STEPS, type LegalSteps } from "@/data/legal-steps";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { joinSentences, languageProblems, TOKEN, tokens } from "@/lib/all-languages";

/** What the opening of the home page keeps in the storage of the tab (`src/components/experience`; compared by the tests). */
export const OPENING_KEYS = ["yula.sound.prompted.v1", "yula.linear-scroll.v1"] as const;
/** The build flag of that opening, as the home page reads it. */
export const openingEnabled = () => process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1";

/** The value in the text that stands for the chosen company. */
const companyToken = (name: LegalCompanyName) => `${name}Company`;

/** The section on the rights of a person, always shown. */
const RIGHTS = "rights";

/** What keeps a notice from being shown. Empty: it matches the code and is the same in every language. */
export function privacyNoticeProblems(notice: PrivacyNotice, version: string | null, opening = false): string[] {
  const problems: string[] = [];
  const facts: Record<string, number | string> = { ...PRIVACY_PERIODS, ...NEXT_RECIPIENTS };
  const values = notice.values as Record<string, number | string>;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(notice.version)) problems.push(`version is not a date: ${notice.version}`);
  if (notice.version !== version) problems.push(`version ${notice.version} is not the switch's version ${version}`);
  for (const [name, fact] of Object.entries(facts)) {
    if (values[name] !== fact) problems.push(`${name}: the notice says ${values[name]}, the code ${fact}`);
  }
  for (const name of Object.keys(values)) if (!(name in facts)) problems.push(`${name}: unknown value`);

  for (const name of LEGAL_COMPANY_NAMES) {
    for (const choice of LEGAL_COMPANY_CHOICES) problems.push(...languageProblems(`${name} ${choice}`, notice.companies[name][choice]));
  }

  const known = new Set([...Object.keys(facts), ...LEGAL_COMPANY_NAMES.map(companyToken)]);
  const used = new Set<string>();
  const ids = notice.sections.map((section) => section.id);
  if (ids.length === 0) problems.push("no sections");
  if (new Set(ids).size !== ids.length) problems.push("a section id is used twice");
  const compare = (where: string, text: Record<Locale, string>) => {
    problems.push(...languageProblems(where, text));
    for (const token of tokens(text.tr ?? "")) {
      used.add(token);
      if (!known.has(token)) problems.push(`${where}: unknown value {${token}}`);
    }
  };
  for (const section of notice.sections) {
    compare(`${section.id} title`, section.title);
    if (section.paragraphs.length === 0) problems.push(`${section.id}: no paragraphs`);
    section.paragraphs.forEach((paragraph, index) => {
      if (paragraph.when && !NOTICE_CONDITIONS.includes(paragraph.when)) problems.push(`${section.id} ${index}: unknown condition`);
      compare(`${section.id} ${index}`, paragraph.text);
      for (const { step, text } of paragraph.later ?? []) {
        if (!(step in LEGAL_STEPS)) problems.push(`${section.id} ${index}: unknown step ${step}`);
        compare(`${section.id} ${index} ${step}`, text);
      }
    });
  }
  for (const name of known) if (!used.has(name)) problems.push(`${name}: never mentioned`);
  const rights = notice.sections.find(({ id }) => id === RIGHTS)?.paragraphs.filter(({ when }) => !when) ?? [];
  // The numbers are the same in every language (`languageProblems`); the authority is named in each.
  const complain = ({ text }: NoticeParagraph) =>
    /30 gün.*60 gün/.test(text.tr ?? "") && SUPPORTED_LOCALES.every((locale) => text[locale]?.includes(locale === "en" ? "Turkish Personal Data Protection Board" : "Kişisel Verileri Koruma Kurulu"));
  if (!rights.some(complain)) problems.push(`${RIGHTS}: no way to complain in every language`);
  if (opening) {
    const said = notice.sections.flatMap(({ paragraphs }) => paragraphs.filter(({ when }) => when === "openingOn"));
    for (const key of OPENING_KEYS) {
      if (!SUPPORTED_LOCALES.every((locale) => said.some(({ text }) => text[locale]?.includes(key)))) problems.push(`the opening is on: ${key} is not named in every language`);
    }
  }
  return problems;
}

/** The notice to show, or `null` for the published page. A notice that is on but wrong stops the build. */
export function livePrivacyNotice(
  live = PRIVACY_NOTICE_LIVE,
  notice: PrivacyNotice | null = PRIVACY_NOTICE,
  version = NEXT_NOTICE_VERSION,
  opening = openingEnabled(),
): PrivacyNotice | null {
  if (!live) return null;
  const problems = notice ? privacyNoticeProblems(notice, version, opening) : ["there is no text"];
  if (problems.length > 0) throw new Error(`The privacy notice is on but not ready:\n${problems.join("\n")}`);
  return notice;
}

export function noticeText(notice: PrivacyNotice, text: Record<Locale, string>, locale: Locale, companies: LegalCompanies = LEGAL_COMPANIES): string {
  const values = notice.values as Record<string, number | string>;
  return text[locale].replace(TOKEN, (_token, token: string) => {
    const name = LEGAL_COMPANY_NAMES.find((one) => companyToken(one) === token);
    if (!name) return String(values[token]);
    const choice = companies[name];
    if (choice === null) throw new Error(`company ${name}: not chosen`);
    return notice.companies[name][choice][locale];
  });
}

/** A paragraph with the sentences whose day has come. */
export function noticeParagraph(notice: PrivacyNotice, paragraph: NoticeParagraph, locale: Locale, steps: LegalSteps = LEGAL_STEPS, companies: LegalCompanies = LEGAL_COMPANIES): string {
  const later = (paragraph.later ?? []).filter(({ step }) => steps[step] !== null).map(({ text }) => text);
  return joinSentences(locale, [paragraph.text, ...later].map((text) => noticeText(notice, text, locale, companies)));
}

export type NoticeState = Record<NoticeCondition, boolean>;
