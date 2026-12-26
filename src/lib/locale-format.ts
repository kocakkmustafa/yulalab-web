/**
 * YL-029b: the one place where numbers, money, percentages, dates and plural
 * forms are written for a page locale. Components must not call
 * `Intl.NumberFormat` / `Intl.DateTimeFormat` / `Intl.PluralRules` themselves
 * (tests/locale-format-yl029b.test.ts scans for it).
 *
 * YL-088: every number and date asks for Latin digits by name. Which digits the plain locale "ar" gets depends on
 * the language data of the engine; where the browser's differ from the server's, React builds the page anew.
 * The option stands in each function by itself, because the consent page copies the text of `formatDate`.
 */

export function formatNumber(value: number, locale: string, options: Intl.NumberFormatOptions = {}): string {
  return new Intl.NumberFormat(locale, { numberingSystem: "latn", ...options }).format(value);
}

/** `value` is a fraction (0.29 = 29%). */
export function formatPercent(value: number, locale: string, maximumFractionDigits = 0): string {
  return formatNumber(value, locale, { style: "percent", maximumFractionDigits });
}

export function formatMoney(value: number, locale: string, currency: string): string {
  return formatNumber(value, locale, { style: "currency", currency });
}

export function formatDate(value: Date | number, locale: string, options: Intl.DateTimeFormatOptions = { dateStyle: "long" }): string {
  return new Intl.DateTimeFormat(locale, { numberingSystem: "latn", ...options }).format(value);
}

/**
 * Keeps a date like 2026-11-14 together inside a sentence: after an Arabic letter the browser shows it as 14-11-2026.
 * The two signs around it (U+2066, U+2069) are invisible. A date in `<time>` needs none (globals.css).
 */
export function keepDates(sentence: string, locale: string): string {
  return locale === "ar" ? sentence.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "\u2066$&\u2069") : sentence;
}

/** Parts in a fixed Latin calendar (for arithmetic, never shown to people). */
export function dateParts(value: Date | number, options: Intl.DateTimeFormatOptions, locale = "en-US"): Intl.DateTimeFormatPart[] {
  return new Intl.DateTimeFormat(locale, { numberingSystem: "latn", ...options }).formatToParts(value);
}

export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

export function pluralCategory(count: number, locale: string): PluralCategory {
  return new Intl.PluralRules(locale).select(count) as PluralCategory;
}

/** Picks the form for `count`; falls back to `other`. Arabic uses all six forms, Polish one/few/many/other. */
export function pluralize(count: number, locale: string, forms: Partial<Record<PluralCategory, string>> & { other: string }): string {
  return forms[pluralCategory(count, locale)] ?? forms.other;
}
