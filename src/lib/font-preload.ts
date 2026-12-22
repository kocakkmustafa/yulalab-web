import type { Locale } from "@/i18n/locales";

// YL-041b: which Hanken Grotesk files a page asks for before its first paint. Every face stays declared in
// globals.css, so a letter outside this list still loads its file when it is on the page.
const LATIN = "/brand/fonts/hanken-grotesk-latin-1f21c6eaa000.woff2";
const LATIN_EXT = "/brand/fonts/hanken-grotesk-latin-ext-a1376a563717.woff2";

const PRELOADED: Record<Locale, readonly string[]> = {
  // ğ ı ş İ, ą ę ł ż: the extended file is part of the first view.
  tr: [LATIN, LATIN_EXT],
  pl: [LATIN, LATIN_EXT],
  en: [LATIN],
  "es-419": [LATIN],
  "pt-BR": [LATIN],
  de: [LATIN],
  fr: [LATIN],
  it: [LATIN],
  id: [LATIN],
  // globals.css sets these in the system's own fonts (html[lang=…] { --font-sans }): Hanken is not their font.
  ar: [],
  hi: [],
  ja: [],
  ko: [],
  "zh-Hans": [],
};

export function preloadedFonts(locale: Locale): readonly string[] {
  return PRELOADED[locale];
}
