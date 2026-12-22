/**
 * YL-029b: the one place where numbers, money, percentages, dates and plural
 * forms are written for a page locale. Components must not call
 * `Intl.NumberFormat` / `Intl.DateTimeFormat` / `Intl.PluralRules` themselves
 * (tests/locale-format-yl029b.test.ts scans for it).
 */

export function formatNumber(value: number, locale: string, options: Intl.NumberFormatOptions = {}): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

/** `value` is a fraction (0.29 = 29%). */
export function formatPercent(value: number, locale: string, maximumFractionDigits = 0): string {
  return formatNumber(value, locale, { style: "percent", maximumFractionDigits });
}

export function formatMoney(value: number, locale: string, currency: string): string {
  return formatNumber(value, locale, { style: "currency", currency });
}

export function formatDate(value: Date | number, locale: string, options: Intl.DateTimeFormatOptions = { dateStyle: "long" }): string {
  return new Intl.DateTimeFormat(locale, options).format(value);
}

/** Parts in a fixed Latin calendar (for arithmetic, never shown to people). */
export function dateParts(value: Date | number, options: Intl.DateTimeFormatOptions, locale = "en-US"): Intl.DateTimeFormatPart[] {
  return new Intl.DateTimeFormat(locale, options).formatToParts(value);
}

export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

export function pluralCategory(count: number, locale: string): PluralCategory {
  return new Intl.PluralRules(locale).select(count) as PluralCategory;
}

/** Picks the form for `count`; falls back to `other`. Arabic uses all six forms, Polish one/few/many/other. */
export function pluralize(count: number, locale: string, forms: Partial<Record<PluralCategory, string>> & { other: string }): string {
  return forms[pluralCategory(count, locale)] ?? forms.other;
}
