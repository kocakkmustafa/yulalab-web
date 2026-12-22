import { isLocale, type Locale } from "@/i18n/locales";

/**
 * Display language and process language (YL-065 a).
 *
 * - DISPLAY language: the language of the page a person reads. One of the
 *   fourteen in `SUPPORTED_LOCALES`, type `Locale`.
 * - PROCESS language: the language a form is recorded and answered in by the
 *   system. Only languages in which an approved text exists today.
 *
 * Every stored `locale` of a lead or a data request is a PROCESS language:
 * `leads.locale` and `event_outbox.payload_json.locale`. Rows written before
 * this file keep exactly that meaning. The page language has a column of its
 * own, `display_locale` (migration 0019): empty means "not recorded".
 *
 * Adding a language here is not enough: it needs an approved mail template
 * (`TEMPLATE_CATALOG`, a type error until it is there) and a wider CHECK on
 * `leads.locale` (tests/process-locale.test.ts is red until it is there).
 * The whole path: docs/operations/display-and-process-language.md.
 */
export const PROCESS_LOCALES = ["tr", "en"] as const satisfies readonly Locale[];
export type ProcessLocale = (typeof PROCESS_LOCALES)[number];

/** What a display language without its own approved text gets. */
export const PROCESS_FALLBACK_LOCALE: ProcessLocale = "en";

/** A data request that names no language at all: Turkish since the first version. Not for an unknown value. */
export const UNSTATED_PROCESS_LOCALE: ProcessLocale = "tr";

/** Mail to our own inbox, whatever language the person used. */
export const STAFF_PROCESS_LOCALE = "tr" satisfies ProcessLocale;

/**
 * The only check for a value that came from outside (request body, stored row).
 * False means refuse or hold it: an unknown value is never mapped on the server.
 */
export function isProcessLocale(value: unknown): value is ProcessLocale {
  return typeof value === "string" && (PROCESS_LOCALES as readonly string[]).includes(value);
}

/**
 * The only mapping from the page language to the process language: itself when
 * it has an approved text, otherwise PROCESS_FALLBACK_LOCALE. Takes a string
 * because page params are untyped; an unknown one gets the fallback too.
 */
export function processLocaleFor(display: string): ProcessLocale {
  return isProcessLocale(display) ? display : PROCESS_FALLBACK_LOCALE;
}

/**
 * The one way to read a stored record: in which language do we answer it?
 * The page language, when we have approved texts in it; otherwise the stored
 * process language, as before (every row from before migration 0019, and the
 * language the first mail went out in). When that is gone, the fallback for a
 * known page language, else null: hold it for a person, never guess.
 */
export function answerLocaleFor(display: unknown, stored: unknown): ProcessLocale | null {
  if (isProcessLocale(display)) return display;
  if (isProcessLocale(stored)) return stored;
  return isLocale(display) ? processLocaleFor(display) : null;
}
