import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";
import { LINE_ID } from "@/i18n/line-id";
import { DEFAULT_LOCALE, SAVED_LANGUAGE_SECONDS, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales"; // "@/": the build reads this file in plain Node, too

/**
 * What a page WITHOUT a language in its address does for somebody who reads another one. Both parts run in the browser,
 * so the page is the same file for everybody and no server is asked:
 *
 * 1. SAVED_LANGUAGE_SCRIPT, first in the head: somebody who chose a language gets the same address in it.
 * 2. languageLine(), first in the body: one line in the language of the browser, with the link. Nobody is moved.
 *
 * Both are fixed texts, the same on every page. They are written as text and not as functions, because a build changes
 * the text of a function. tests/language-line.test.ts runs them.
 */
export type OtherLocale = Exclude<Locale, typeof DEFAULT_LOCALE>;
const isOther = (locale: Locale): locale is OtherLocale => locale !== DEFAULT_LOCALE;
const OTHERS: readonly OtherLocale[] = SUPPORTED_LOCALES.filter(isOther);

/** Written by an AI session, not read by a person of each language: docs/operations/language-reading.md. */
export const READ_HERE: Readonly<Record<OtherLocale, string>> = {
  tr: "Bu sayfayı Türkçe oku",
  "es-419": "Leer esta página en español",
  "pt-BR": "Ler esta página em português",
  de: "Diese Seite auf Deutsch lesen",
  fr: "Lire cette page en français",
  ja: "このページを日本語で読む",
  ar: "قراءة هذه الصفحة بالعربية",
  it: "Leggi questa pagina in italiano",
  ko: "이 페이지를 한국어로 읽기",
  id: "Baca halaman ini dalam bahasa Indonesia",
  pl: "Czytaj tę stronę po polsku",
  hi: "यह पेज हिन्दी में पढ़ें",
  "zh-Hans": "阅读本页简体中文版",
};

/** After this time the page is shown after all: the move did not happen. */
const SHOW_AGAIN_MS = 3000;
const SAVED = "/(?:^|;\\s*)NEXT_LOCALE=([^;]*)/";

/**
 * Only a language of our list, only the same path on this site, and only where the address names no language: a page in
 * the chosen language never holds this script, and an English page shown under another address does not move again.
 * `replace` keeps the "back" button working; the query and what stands behind `#` go along.
 */
export const SAVED_LANGUAGE_SCRIPT = `(()=>{try{const o=${JSON.stringify(OTHERS)},l=(${SAVED}.exec(document.cookie)||[])[1],p=location,s=p.pathname.split("/")[1].toLowerCase(),r=document.documentElement.style;`
  + `if(!o.includes(l)||o.concat("${DEFAULT_LOCALE}").some(x=>x.toLowerCase()===s))return;`
  + `const w=()=>{r.visibility=""};r.visibility="hidden";setTimeout(w,${SHOW_AGAIN_MS});addEventListener("pageshow",e=>{if(e.persisted)w()});`
  + `p.replace(p.origin+"/"+l+(p.pathname==="/"?"":p.pathname)+p.search+p.hash)}catch{}})()`;

/** How a choice made on the line is kept: the same cookie, for the same time, as one made in the language menu. */
const KEEP = `; Path=/; SameSite=Lax${SAVED_LANGUAGE_SECONDS === null ? "" : `; Max-Age=${SAVED_LANGUAGE_SECONDS}`}`;

export { LINE_ID };

/**
 * Which language: none when one is saved, else the first of the browser's list that we have. Traditional Chinese (and a
 * bare "zh") is not taken for Simplified. A browser that names none of ours gets no line: the page is English already.
 * Link and close button do something only after a tap; the line never takes the focus.
 */
export const LINE_SCRIPT = `(()=>{const n=document.getElementById("${LINE_ID}"),T=${JSON.stringify(Object.fromEntries(OTHERS.map((l) => [l, [READ_HERE[l], MEASUREMENT_TEXTS[l].close]])))},o=Object.keys(T),p=location,b=p.pathname,q=p.search+p.hash,d=document;`
  // The mark says that this script has run (LanguageLineLate.tsx).
  + `if(!n)return;n.dataset.read="";if(${SAVED}.test(d.cookie))return;let l;`
  + `for(const g of navigator.languages||[]){const t=g.toLowerCase(),c=t.split("-")[0];if(c==="${DEFAULT_LOCALE}")return;`
  + `if(c==="zh"?/^zh-(hans(-cn|-sg)?|cn|sg)$/.test(t):o.some(x=>x.split("-")[0]===c)){l=c==="zh"?"zh-Hans":o.find(x=>x.split("-")[0]===c);break}}`
  + `if(!l||b.split("/")[1].toLowerCase()===l.toLowerCase())return;`
  + `const [a,x]=n.children,k=v=>{d.cookie="NEXT_LOCALE="+v+"${KEEP}"+(p.protocol==="https:"?"; Secure":"")},`
  // After a move inside the site the page is another one: the link follows it before it can be used.
  + `u=()=>{const h=p.pathname;a.href="/"+l+(h==="/"?"":h)+(h===b?q:p.search+p.hash)};`
  + `u();n.addEventListener("pointerover",u);n.addEventListener("focusin",u);`
  + `a.lang=a.hreflang=n.lang=l;n.dir=l==="ar"?"rtl":"ltr";a.textContent=T[l][0];n.setAttribute("aria-label",T[l][0]);x.setAttribute("aria-label",T[l][1]);`
  + `a.addEventListener("click",()=>k(l));`
  + `x.addEventListener("click",()=>{k("${DEFAULT_LOCALE}");n.hidden=true;const m=d.querySelector("main");if(m){m.tabIndex=-1;m.focus({preventScroll:true})}});`
  // "Back" may bring this page as it was left, after a language was chosen on the next one.
  + `addEventListener("pageshow",e=>{if(e.persisted&&${SAVED}.test(d.cookie))n.hidden=true});`
  + `n.hidden=false})()`;

/**
 * The line of the two private pages, whose HTML is written by hand; all others have LanguageLine.tsx. It lies over the
 * lower edge, so nothing on the page moves when it comes or goes; the page gets the same room at its end.
 * `key`: the attribute of a script there.
 */
export function privateLanguageLine(locale: Locale, key: string): { head: string; body: string; styles: string } {
  if (locale !== DEFAULT_LOCALE) return { head: "", body: "", styles: "" };
  return {
    head: `<script${key}>${SAVED_LANGUAGE_SCRIPT}</script>`,
    body: `<nav id="${LINE_ID}" hidden><a></a><button type="button">×</button></nav><script${key}>${LINE_SCRIPT}</script>`,
    styles: `html:has(#${LINE_ID}:not([hidden])) { padding-bottom:64px; scroll-padding-bottom:64px; }
  #${LINE_ID} { position:fixed; inset:auto 0 0; z-index:80; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:0 24px; border-top:1px solid var(--border); background:var(--panel); }
  #${LINE_ID}[hidden] { display:none; }
  #${LINE_ID} a { margin:0; }
  #${LINE_ID} button { min-width:44px; min-height:44px; margin:0; padding:0; border:0; background:none; color:var(--ink); font-size:1.25rem; }`,
  };
}
