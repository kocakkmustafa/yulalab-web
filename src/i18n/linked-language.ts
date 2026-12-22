import { SUPPORTED_LOCALES } from "./locales";

/**
 * YL-027: apps, stores and mails open these pages, often without a language in the address. The language then
 * follows the saved choice or the browser. A browser that asks only for languages we do not have would end on the
 * Turkish page; here English is its last choice.
 *
 * `/data-request/verify` is left out on purpose: its mails always name the language.
 */
const LINKED_PAGE = /^\/(?:(?:privacy|delete-account|projects)(?:\/[^/]+)?|terms|support|motion\/consent)\/?$/;

const OUR_LANGUAGES = new Set(SUPPORTED_LOCALES.map((locale) => locale.split("-")[0]));

/** A header entry the visitor accepts: `q=0` means "not this one", `*` names no language. */
function namedLanguages(header: string): string[] {
  return header.split(",").flatMap((entry) => {
    const [tag, ...parameters] = entry.split(";").map((part) => part.trim().toLowerCase());
    const refused = parameters.some((parameter) => /^q\s*=\s*0(?:\.0*)?$/.test(parameter));
    return !refused && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(tag) ? [tag.split("-")[0]] : [];
  });
}

/**
 * The language header to route with. `sent` is what the browser sent, `usable` the same without the Chinese
 * variants we do not have (`filterUnsupportedChineseLanguages`). Everything but the case above comes back
 * unchanged: no header, `*` alone, or any of our languages at any rank.
 */
export function withEnglishAsLastChoice(pathname: string, sent: string | null, usable: string | null): string | null {
  if (!sent || !LINKED_PAGE.test(pathname) || namedLanguages(sent).length === 0) return usable;
  if (namedLanguages(usable ?? "").some((language) => OUR_LANGUAGES.has(language))) return usable;
  return "en";
}
