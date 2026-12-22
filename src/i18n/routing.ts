import { defineRouting } from "next-intl/routing";
import { SUPPORTED_LOCALES } from "./locales";

/**
 * YL-033: NEXT_LOCALE travels over https only in a production build. Absent (never `false`) elsewhere:
 * next-intl's language menu writes the bare word "secure" for any value. No HttpOnly: that menu is script.
 */
export const LOCALE_COOKIE_SECURE = process.env.NODE_ENV === "production" ? { secure: true } : {};

export const routing = defineRouting({
  locales: SUPPORTED_LOCALES,
  defaultLocale: "tr",
  localePrefix: "as-needed",
  localeCookie: LOCALE_COOKIE_SECURE,
});

export type Locale = (typeof routing.locales)[number];
