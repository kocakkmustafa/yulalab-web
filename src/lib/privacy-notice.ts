import { NOTICE_CONDITIONS, PRIVACY_NOTICE, type NoticeCondition, type PrivacyNotice } from "@/data/privacy-notice";
import { NEXT_NOTICE_VERSION, PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import { PRIVACY_PERIODS, PRIVACY_RECIPIENTS } from "@/data/privacy-facts";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { hasOpenMark } from "@/lib/open-marks";

const TOKEN = /\{([A-Za-z]+)\}/g;
const tokens = (value: string) => [...value.matchAll(TOKEN)].map((match) => match[1]).sort();
/** Numbers written out in the text (law articles). Digits of other scripts count as the same number. */
const numbers = (value: string) =>
  (value.replace(TOKEN, " ").replace(/\p{Nd}/gu, (digit) => String(digitValue(digit))).match(/\d+/g) ?? []).sort();

function digitValue(digit: string): number {
  const code = digit.codePointAt(0) ?? 0;
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && code - zero < 9) zero -= 1;
  return /\d/.test(digit) ? Number(digit) : code - zero;
}

/** What keeps a notice from being shown. Empty: it matches the code and is the same in every language. */
export function privacyNoticeProblems(notice: PrivacyNotice, version: string | null): string[] {
  const problems: string[] = [];
  const facts: Record<string, number | string | null> = { ...PRIVACY_PERIODS, ...PRIVACY_RECIPIENTS };
  const values = notice.values as Record<string, number | string>;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(notice.version)) problems.push(`version is not a date: ${notice.version}`);
  if (notice.version !== version) problems.push(`version ${notice.version} is not the switch's version ${version}`);
  for (const [name, fact] of Object.entries(facts)) {
    if (fact === null) problems.push(`${name}: the code names no recipient yet`);
    else if (values[name] !== fact) problems.push(`${name}: the notice says ${values[name]}, the code ${fact}`);
  }
  for (const name of Object.keys(values)) if (!(name in facts)) problems.push(`${name}: unknown value`);

  const used = new Set<string>();
  const ids = notice.sections.map((section) => section.id);
  if (ids.length === 0) problems.push("no sections");
  if (new Set(ids).size !== ids.length) problems.push("a section id is used twice");
  const compare = (where: string, text: Record<Locale, string>) => {
    const extra = Object.keys(text).filter((locale) => !(SUPPORTED_LOCALES as readonly string[]).includes(locale));
    if (extra.length > 0) problems.push(`${where}: unknown language ${extra.join(", ")}`);
    const source = text.tr ?? "";
    for (const token of tokens(source)) {
      used.add(token);
      if (!(token in facts)) problems.push(`${where}: unknown value {${token}}`);
    }
    for (const locale of SUPPORTED_LOCALES) {
      const value = text[locale];
      if (!value?.trim()) problems.push(`${where} ${locale}: missing`);
      else if (String(tokens(value)) !== String(tokens(source))) problems.push(`${where} ${locale}: other values than tr`);
      else if (String(numbers(value)) !== String(numbers(source))) problems.push(`${where} ${locale}: other numbers than tr`);
      else if (hasOpenMark(value)) problems.push(`${where} ${locale}: an open mark`);
      else if (locale !== "en" && value.length > 40 && value === text.en) problems.push(`${where} ${locale}: English text`);
    }
  };
  for (const section of notice.sections) {
    compare(`${section.id} title`, section.title);
    if (section.paragraphs.length === 0) problems.push(`${section.id}: no paragraphs`);
    section.paragraphs.forEach((paragraph, index) => {
      if (paragraph.when && !NOTICE_CONDITIONS.includes(paragraph.when)) problems.push(`${section.id} ${index}: unknown condition`);
      compare(`${section.id} ${index}`, paragraph.text);
    });
  }
  for (const name of Object.keys(facts)) if (!used.has(name)) problems.push(`${name}: never mentioned`);
  return problems;
}

/** The notice to show, or `null` for the published page. A notice that is on but wrong stops the build. */
export function livePrivacyNotice(
  live = PRIVACY_NOTICE_LIVE,
  notice: PrivacyNotice | null = PRIVACY_NOTICE,
  version = NEXT_NOTICE_VERSION,
): PrivacyNotice | null {
  if (!live) return null;
  const problems = notice ? privacyNoticeProblems(notice, version) : ["there is no text"];
  if (problems.length > 0) throw new Error(`The privacy notice is on but not ready:\n${problems.join("\n")}`);
  return notice;
}

export function noticeText(notice: PrivacyNotice, text: Record<Locale, string>, locale: Locale): string {
  const values = notice.values as Record<string, number | string>;
  return text[locale].replace(TOKEN, (_token, name: string) => String(values[name]));
}

export type NoticeState = Record<NoticeCondition, boolean>;
