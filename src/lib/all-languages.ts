import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { hasOpenMark } from "@/lib/open-marks";

/** A name in braces that is filled in later: `{contactDays}`. */
export const TOKEN = /\{([A-Za-z]+)\}/g;
export const tokens = (value: string) => [...value.matchAll(TOKEN)].map((match) => match[1]).sort();
/** Digits that are a word of one language: "teens", "once", "a day", "a third", and the number the Turkish text gives a law it names. */
const WORDS = /(?<!\d)(?:10代|1回|1か月|1日最大|3分の1|3분의 1|6502 sayılı)/g;
/** Numbers written out in the text (law articles). Digits of other scripts count as the same number. */
const numbers = (value: string) =>
  (value.replace(TOKEN, " ").replace(WORDS, " ").replace(/\p{Nd}/gu, (digit) => String(digitValue(digit))).match(/\d+/g) ?? []).sort();

function digitValue(digit: string): number {
  const code = digit.codePointAt(0) ?? 0;
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && code - zero < 9) zero -= 1;
  return /\d/.test(digit) ? Number(digit) : code - zero;
}

/** What is wrong with one text: a missing or unknown language, another value or number than Turkish, an open mark, English left over. */
export function languageProblems(where: string, text: Partial<Record<Locale, string>>): string[] {
  const problems: string[] = [];
  const extra = Object.keys(text).filter((locale) => !(SUPPORTED_LOCALES as readonly string[]).includes(locale));
  if (extra.length > 0) problems.push(`${where}: unknown language ${extra.join(", ")}`);
  const source = text.tr ?? "";
  for (const locale of SUPPORTED_LOCALES) {
    const value = text[locale];
    if (!value?.trim()) problems.push(`${where} ${locale}: missing`);
    else if (String(tokens(value)) !== String(tokens(source))) problems.push(`${where} ${locale}: other values than tr`);
    else if (String(numbers(value)) !== String(numbers(source))) problems.push(`${where} ${locale}: other numbers than tr`);
    else if (hasOpenMark(value)) problems.push(`${where} ${locale}: an open mark`);
    else if (locale !== "en" && value.length > 40 && value === text.en) problems.push(`${where} ${locale}: English text`);
  }
  return problems;
}

/** The space between two sentences; Japanese and Chinese have none. */
export const joinSentences = (locale: string, sentences: readonly string[]): string =>
  sentences.join(locale === "ja" || locale === "zh-Hans" ? "" : " ");
