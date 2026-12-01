import type { Locale } from "@/i18n/locales";

/**
 * Social-card text per language. It reuses the landing hero strings, so the
 * card says exactly what the page says, in the same language.
 */
export type OgCopy = { title: string; eyebrow: string; rtl: boolean };

/**
 * The card renderer (satori) cannot shape Arabic (joined, right-to-left) or
 * Devanagari (vowel-sign reordering). Those two cards are rendered once with
 * a real text shaper and committed in public/brand/og; tests tie them to the copy.
 */
export const OG_STATIC_LOCALES = ["ar", "hi"] as const;
export type OgStaticLocale = (typeof OG_STATIC_LOCALES)[number];

export function isOgStaticLocale(locale: Locale): locale is OgStaticLocale {
  return OG_STATIC_LOCALES.some((candidate) => candidate === locale);
}

type OgFontGroup = "latin" | "ja" | "ko" | "zh-hans";

/** Noto Sans subsets (OFL-1.1) in public/brand/og; the default card font has no CJK glyphs and lacks Turkish letters. */
const OG_FONT_LOCALES: Record<OgFontGroup, readonly Locale[]> = {
  latin: ["tr", "en", "es-419", "pt-BR", "de", "fr", "it", "id", "pl"],
  ja: ["ja"],
  ko: ["ko"],
  "zh-hans": ["zh-Hans"],
};

/** Locales the card renderer draws itself, i.e. every locale except the pre-rendered ones. */
export const OG_DRAWN_LOCALES: readonly Locale[] = Object.values(OG_FONT_LOCALES).flat();

export function ogFontGroup(locale: Locale): OgFontGroup {
  const found = (Object.keys(OG_FONT_LOCALES) as OgFontGroup[]).find((group) => OG_FONT_LOCALES[group].includes(locale));
  if (!found) throw new Error(`No card font for locale ${locale}`);
  return found;
}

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
