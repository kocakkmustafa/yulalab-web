import { defineRouting } from "next-intl/routing";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

/**
 * YL-033: NEXT_LOCALE travels over https only in a production build. Absent (never `false`) elsewhere:
 * next-intl's language menu writes the bare word "secure" for any value. No HttpOnly: that menu is script.
 */
export const LOCALE_COOKIE_SECURE = process.env.NODE_ENV === "production" ? { secure: true } : {};

/** `/en/x` leads to `/x`. One value for every place that writes this redirect; temporary, a browser keeps a permanent one. */
export const ENGLISH_PREFIX_STATUS: 307 | 308 = 307;

export const routing = defineRouting({
  locales: SUPPORTED_LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  localePrefix: "as-needed",
  // The address alone decides the language; the saved choice is read by the page itself.
  localeDetection: false,
  localeCookie: LOCALE_COOKIE_SECURE,
});

export type Locale = (typeof routing.locales)[number];
