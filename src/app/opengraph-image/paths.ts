import { DEFAULT_LOCALE, SUPPORTED_LOCALES, normalizeLocale, type Locale } from "@/i18n/locales";

/**
 * Social-card URL per interface language: /opengraph-image/<locale>.png, a static
 * file written at build time by scripts/build/og-cards.tsx. The dot keeps the path
 * out of the locale middleware matcher. The old bare /opengraph-image address
 * answers a 308 to the English card (next.config.mjs).
 */
export function ogImagePath(locale: string): string {
  const canonical = normalizeLocale(locale) ?? DEFAULT_LOCALE;
  return `/opengraph-image/${canonical}.png`;
}

/** Static params for the [locale] route: every approved locale, dot included. */
export function ogImageParams(): { locale: string }[] {
  return SUPPORTED_LOCALES.map((locale) => ({ locale: `${locale}.png` }));
}

export function ogLocaleFromParam(param: string): Locale | undefined {
  if (!param.endsWith(".png")) return undefined;
  const locale = param.slice(0, -".png".length);
  return SUPPORTED_LOCALES.find((candidate) => candidate === locale);
}
