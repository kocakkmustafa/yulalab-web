import { SUPPORTED_LOCALES, normalizeLocale, type Locale } from "@/i18n/locales";

/**
 * Social-card URL per interface language. Turkish (the default voice) keeps
 * the original /opengraph-image address. Every other language lives at
 * /opengraph-image/<locale>.png: the dot keeps the path out of the locale
 * middleware matcher, so no rewrite can turn the card into a 404.
 */
export function ogImagePath(locale: string): string {
  const canonical = normalizeLocale(locale) ?? "tr";
  return canonical === "tr" ? "/opengraph-image" : `/opengraph-image/${canonical}.png`;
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
