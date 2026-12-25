/** Approved public interface locales. Form/mail intake remains a separate contract. */
export const SUPPORTED_LOCALES = [
  "tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar",
  "it", "ko", "id", "pl", "hi", "zh-Hans",
] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const LOCALE_LABELS: Record<Locale, string> = {
  tr: "Türkçe", en: "English", "es-419": "Español (Latinoamérica)",
  "pt-BR": "Português (Brasil)", de: "Deutsch", fr: "Français", ja: "日本語", ar: "العربية",
  it: "Italiano", ko: "한국어", id: "Bahasa Indonesia", pl: "Polski", hi: "हिन्दी", "zh-Hans": "简体中文",
};
export const OG_LOCALES: Record<Locale, string> = {
  tr: "tr_TR", en: "en_US", "es-419": "es_419", "pt-BR": "pt_BR", de: "de_DE", fr: "fr_FR", ja: "ja_JP", ar: "ar_AR",
  it: "it_IT", ko: "ko_KR", id: "id_ID", pl: "pl_PL", hi: "hi_IN", "zh-Hans": "zh_CN",
};
export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && SUPPORTED_LOCALES.some((locale) => locale === value);
}

/** Case aliases and explicitly Simplified Chinese tags only, never bare zh or Traditional regions/scripts. */
export function normalizeLocale(value: unknown): Locale | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.toLowerCase();
  const supported = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === lower);
  if (supported) return supported;
  if (["zh-cn", "zh-sg", "zh-hans-cn", "zh-hans-sg"].includes(lower)) return "zh-Hans";
  return undefined;
}

/** Prevent best-fit negotiation from silently turning unsupported Chinese scripts/regions into Simplified. */
export function filterUnsupportedChineseLanguages(header: string | null): string | null {
  if (header === null) return null;
  return header.split(",").filter((entry) => {
    const language = entry.trim().split(";", 1)[0];
    return !/^zh(?:-|$)/i.test(language) || normalizeLocale(language) === "zh-Hans";
  }).join(",");
}

/** THE RULE: an address without a language shows this one. `src/i18n/routing.ts` and everything else read it from here (that file imports this one). */
export const DEFAULT_LOCALE = "en" satisfies Locale;

/** How long a chosen language is remembered, in seconds; null: until the browser is closed, as the privacy text says. */
export const SAVED_LANGUAGE_SECONDS: number | null = null;

/** `/en/x` leads to `/x`. One value for every place that writes this redirect; temporary, a browser keeps a permanent one. */
export const ENGLISH_PREFIX_STATUS: 307 | 308 = 307;

export function localePath(locale: string, path = "/"): string {
  const canonical = normalizeLocale(locale) ?? DEFAULT_LOCALE;
  const prefix = canonical === DEFAULT_LOCALE ? "" : `/${canonical}`;
  return `${prefix}${path === "/" ? "" : path}` || "/";
}
/**
 * hreflang map for a page: every supported locale plus `x-default` (WEB-090), pointing at the default
 * locale's URL exactly as the sitemap does (`src/app/sitemap.ts`), so the page and the sitemap agree.
 */
export function localeAlternates(path = "/"): Record<string, string> {
  return {
    ...Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, localePath(locale, path)])),
    "x-default": localePath(DEFAULT_LOCALE, path),
  };
}
