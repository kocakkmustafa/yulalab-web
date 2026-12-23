import type { Locale } from "@/i18n/locales";

// YL-041b: which Hanken Grotesk files a page asks for before its first paint. Every face stays declared in
// globals.css, so a letter outside this list still loads its file when it is on the page.
const LATIN = "/brand/fonts/hanken-grotesk-latin-1f21c6eaa000.woff2";
// YL-041: the letters of the extended file that these two languages use, in a file of their own (5 KB, not 20).
const LATIN_TR_PL = "/brand/fonts/hanken-grotesk-latin-tr-pl-4fef48e98b78.woff2";

const PRELOADED: Record<Locale, readonly string[]> = {
  // ğ ı ş İ, ą ę ł ż: these letters are part of the first view.
  tr: [LATIN, LATIN_TR_PL],
  pl: [LATIN, LATIN_TR_PL],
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
