import { SUPPORTED_LOCALES } from "./locales";

/**
 * YL-027: apps, stores and mails open these pages, often without a language in the address. The language then
 * follows the saved choice or the browser. When a browser names only languages we do not have, and none of ours is
 * close to them either (Catalan still opens Spanish), English is the last choice instead of the site's default.
 *
 * `/data-request/verify` is left out on purpose: its mails always name the language.
 */
const LINKED_PAGE = /^\/(?:(?:privacy|delete-account|projects)(?:\/[^/]+)?|terms|support|motion\/consent)\/?$/;

const OUR_LANGUAGES = new Set(SUPPORTED_LOCALES.map((locale) => locale.split("-")[0]));

/**
 * On linked pages Cantonese, Min Nan, Hakka and Traditional Mandarin count like `zh-TW`: they are not matched to Simplified Chinese.
 * `filterUnsupportedChineseLanguages` knows only the `zh` tags and stays as it is for all other pages.
 */
export function withoutTraditionalChinese(pathname: string, usable: string | null): string | null {
  if (!usable || !LINKED_PAGE.test(pathname)) return usable;
  const entries = usable.split(",");
  const kept = entries.filter((entry) => !/^\s*(?:(?:yue|nan|hak)(?!-hans)|cmn-(?:hant|tw|hk|mo))(?![a-z0-9])/i.test(entry));
  return kept.length === entries.length ? usable : kept.join(",");
}

/** A header entry the visitor accepts: `q=0` means "not this one", `*` names no language. */
function namedLanguages(header: string | null): string[] {
  return (header ?? "").split(",").flatMap((entry) => {
    const [tag, ...parameters] = entry.split(";").map((part) => part.trim().toLowerCase());
    const refused = parameters.some((parameter) => /^q\s*=\s*0(?:\.0*)?$/.test(parameter));
    return !refused && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(tag) ? [tag.split("-")[0]] : [];
  });
}

/**
 * Asked only after the ordinary negotiation has ended on the default language. `sent` is what the browser sent,
 * `usable` the same without the Chinese variants we do not have (`filterUnsupportedChineseLanguages`).
 * `fetchSite` is `Sec-Fetch-Site`: links and prefetches inside our own pages stay in the language of the page
 * they stand on; otherwise a prefetch would save English for a visitor who is reading Turkish.
 */
export function endsInEnglish(pathname: string, sent: string | null, usable: string | null, fetchSite: string | null): boolean {
  return fetchSite !== "same-origin" && LINKED_PAGE.test(pathname) && namedLanguages(sent).length > 0
    && !namedLanguages(usable).some((language) => OUR_LANGUAGES.has(language));
}
