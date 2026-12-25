import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";

// The first part of language-line.ts, in a file of its own: every page needs it, the texts there only a few visitors do.
export type OtherLocale = Exclude<Locale, typeof DEFAULT_LOCALE>;
const isOther = (locale: Locale): locale is OtherLocale => locale !== DEFAULT_LOCALE;
export const OTHERS: readonly OtherLocale[] = SUPPORTED_LOCALES.filter(isOther);

/** After this time the page is shown after all: the move did not happen. */
const SHOW_AGAIN_MS = 3000;
/** The saved language in `document.cookie`, as the text of a regular expression. */
export const SAVED = "/(?:^|;\\s*)NEXT_LOCALE=([^;]*)/";

/**
 * Only a language of our list, only the same path on this site, and only where the address names no language: a page in
 * the chosen language never holds this script, and an English page shown under another address does not move again.
 * `replace` keeps the "back" button working; the query and what stands behind `#` go along.
 */
export const SAVED_LANGUAGE_SCRIPT = `(()=>{try{const o=${JSON.stringify(OTHERS)},l=(${SAVED}.exec(document.cookie)||[])[1],p=location,s=p.pathname.split("/")[1].toLowerCase(),r=document.documentElement.style;`
  + `if(!o.includes(l)||o.concat("${DEFAULT_LOCALE}").some(x=>x.toLowerCase()===s))return;`
  + `const w=()=>{r.visibility=""};r.visibility="hidden";setTimeout(w,${SHOW_AGAIN_MS});addEventListener("pageshow",e=>{if(e.persisted)w()});`
  + `p.replace(p.origin+"/"+l+(p.pathname==="/"?"":p.pathname)+p.search+p.hash)}catch{}})()`;
