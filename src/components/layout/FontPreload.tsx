import { preload } from "react-dom";
import type { Locale } from "@/i18n/locales";
import { preloadedFonts } from "@/lib/font-preload";

/** Asks for the language's own typeface files early (the call next/font makes, with a list per language). */
export function FontPreload({ locale }: { locale: Locale }) {
  for (const href of preloadedFonts(locale)) preload(href, { as: "font", type: "font/woff2", crossOrigin: "" });
  return null;
}
