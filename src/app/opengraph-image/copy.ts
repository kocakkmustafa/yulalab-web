import type { Locale } from "@/i18n/locales";

/**
 * Social-card text per language. It reuses the landing hero strings, so the
 * card says exactly what the page says, in the same language.
 */
export type OgCopy = { title: string; eyebrow: string; rtl: boolean };

/**
 * The card renderer (satori) cannot shape Arabic (joined, right-to-left) or
 * Devanagari (vowel-sign reordering). Those two cards are rendered once with
 * a real text shaper and committed in ./static; tests tie them to the copy.
 */
export const OG_STATIC_LOCALES = ["ar", "hi"] as const;
export type OgStaticLocale = (typeof OG_STATIC_LOCALES)[number];

export function isOgStaticLocale(locale: Locale): locale is OgStaticLocale {
  return OG_STATIC_LOCALES.some((candidate) => candidate === locale);
}

type OgFontGroup = "latin" | "ja" | "ko" | "zh-hans";

/** Noto Sans subsets (OFL-1.1) in ./fonts; the default card font has no CJK glyphs and lacks Turkish letters. */
export const OG_FONT_GROUP: Record<Exclude<Locale, OgStaticLocale>, OgFontGroup> = {
  tr: "latin", en: "latin", "es-419": "latin", "pt-BR": "latin", de: "latin", fr: "latin",
  it: "latin", id: "latin", pl: "latin", ja: "ja", ko: "ko", "zh-Hans": "zh-hans",
};

export const OG_FONT_FILE: Record<OgFontGroup, string> = {
  latin: "og-latin.ttf", ja: "og-ja.ttf", ko: "og-ko.ttf", "zh-hans": "og-zh-hans.ttf",
};

export async function loadOgCopy(locale: Locale): Promise<OgCopy> {
  const messages = (await import(`../../../messages/${locale}.json`)).default as {
    landing: { heroTitle: string; heroEyebrow: string };
  };
  return {
    title: messages.landing.heroTitle,
    eyebrow: messages.landing.heroEyebrow,
    rtl: locale === "ar",
  };
}
