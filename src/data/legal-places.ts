import type { Locale } from "@/i18n/locales";

/** Filled for a release, in every language. `PRIVACY_NOTICE_LIVE` cannot be on before. */
export const LEGAL_PLACES: Readonly<Record<"line1", Readonly<Record<Locale, string>> | null>> = { line1: null };
