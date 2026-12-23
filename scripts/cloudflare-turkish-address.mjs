// YL-039: Turkish pages as files at their OWN address (/privacy), answered without the Worker. OFF.
//
// What changes for a visitor when a group is on: a file is the same for everybody. Today somebody with an English
// browser or a saved language who opens /privacy is sent to /en/privacy; then they get the Turkish page with one line
// above it in their language ("Read this page in English"). Nobody is moved on by script. That is a decision of the
// founder, so a group is switched on only by a reviewed change of TURKISH_AT_ADDRESS, never by an environment variable.
// The build, both deploy guards and the checks on a real build read the same list. docs/cloudflare-preview.md
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LEAVE, TURKISH_STATIC_PAGES, turkishPageProblems } from "./cloudflare-turkish-pages.mjs";

/** THE SWITCH: names of TURKISH_GROUPS. Empty = off: every address without a language asks the Worker, as before. */
export const TURKISH_AT_ADDRESS = Object.freeze([]);

/** `/` is in no group: it needs a way of its own that keeps the language choice. */
export const TURKISH_GROUPS = Object.freeze({
  legal: Object.freeze(Object.keys(TURKISH_STATIC_PAGES)),
  products: Object.freeze(["braavolabs", "choreia", "gravita", "jablab", "lifeos", "lissom", "ostinato"].map((slug) => `/projects/${slug}`)),
});

/** The addresses that are files with these groups on. An unknown name stops the build, a typing error is not "off". */
export function turkishAddresses(groups = TURKISH_AT_ADDRESS) {
  const unknown = groups.filter((g) => !Object.hasOwn(TURKISH_GROUPS, g));
  if (unknown.length) throw new Error(`TURKISH_AT_ADDRESS: no group ${unknown.join(", ")}`);
  return [...new Set(groups.flatMap((g) => TURKISH_GROUPS[g]))];
}

/** Written by an AI session, not read by a person of each language: docs/operations/language-reading.md. */
export const READ_HERE = Object.freeze({
  en: "Read this page in English",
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
});

/**
 * Which language the line names, or "tr" for no line: the saved choice, then the browser's list in its order, as the
 * Worker does. A browser that names none of our languages gets English. Runs in the browser as text (`toString`), so it
 * may use nothing from outside.
 * @param {string} cookie document.cookie
 * @param {readonly string[]} wanted navigator.languages
 * @param {readonly string[]} ours languages that have a page
 */
export function lineLanguage(cookie, wanted, ours) {
  const saved = (/(?:^|;\s*)NEXT_LOCALE=([^;]*)/.exec(cookie) || [])[1];
  if (saved === "tr" || ours.includes(saved)) return saved;
  for (const tag of wanted) {
    const t = tag.toLowerCase();
    const base = t.split("-")[0];
    if (base === "tr") return "tr";
    // Traditional Chinese (and a bare "zh") is not matched to Simplified: src/i18n/locales.ts.
    if (base === "zh") {
      if (/^zh-(hans(-cn|-sg)?|cn|sg)$/.test(t)) return "zh-Hans";
      continue;
    }
    const hit = ours.find((l) => l.split("-")[0] === base);
    if (hit) return hit;
  }
  return wanted.length ? "en" : "tr";
}

const OPEN = '<nav aria-label="Diğer diller" data-turkish-file="">';
const BLOCK = /(<body\b[^>]*>)<nav aria-label="Diğer diller" data-turkish-file="">[\s\S]*?<\/nav>/i;
// Below the fixed header (120px on wide screens, globals.css), like the links of the YL-032 files.
const PLACE = "padding:8rem 1.5rem 0;font-size:.875rem;line-height:1.5";

/**
 * The file of a page: the built HTML, untouched, plus one block that comes first in the body, where React skips an
 * element it does not know. With script: one line, or nothing for a Turkish reader. Without: a plain link to every language.
 * @param {string} html
 * @param {string} url
 * @param {Record<string, string>} names LOCALE_LABELS
 */
export function withLanguageLine(html, url, names) {
  const others = Object.keys(names).filter((l) => l !== "tr");
  const untold = others.filter((l) => !READ_HERE[l]);
  if (untold.length) throw new Error(`no line for ${untold.join(", ")}`);
  const dir = (l) => (l === "ar" ? "rtl" : "ltr");
  const links = others.map((l) => `<a href="/${l}${url}" hreflang="${l}" lang="${l}" dir="${dir(l)}" style="text-decoration:underline;padding:.25rem 0">${names[l]}</a>`).join("");
  const plain = `<noscript><div style="display:flex;flex-wrap:wrap;gap:.25rem 1rem;${PLACE}"><span>Diğer diller:</span>${links}</div></noscript>`;
  const script = `(()=>{const n=document.currentScript.parentNode,T=${JSON.stringify(Object.fromEntries(others.map((l) => [l, READ_HERE[l]])))},`
    + `l=(${lineLanguage.toString().replace(/\n\s*\/\/[^\n]*/g, "")})(document.cookie,navigator.languages||[],Object.keys(T));`
    + `if(l==="tr"){n.hidden=true;return}`
    + `const a=document.createElement("a");a.href="/"+l+${JSON.stringify(url)};a.lang=a.hreflang=l;a.dir=l==="ar"?"rtl":"ltr";a.textContent=T[l];`
    + `a.style.cssText="display:inline-block;text-decoration:underline;padding:.5rem 0";n.style.cssText=${JSON.stringify(PLACE)};n.dir=a.dir;n.append(a)})();`;
  const parts = html.split(/(<body\b[^>]*>)/i);
  if (parts.length !== 3) throw new Error(`${url}: the page must have exactly one body tag`);
  return `${parts[0]}${parts[1]}${OPEN}${plain}<script>${script}${LEAVE}</script></nav>${parts[2]}`;
}

/** The page inside such a file: what the Worker would answer, letter for letter. */
export const withoutLanguageLine = (html) => html.replace(BLOCK, "$1");

/**
 * [{ file: "privacy.html", source: "tr/privacy.html", url: "/privacy" }] of the groups that are on. Throws when a page is
 * missing, not a plain 200, not complete without script, or lacks its counterpart in another language (`pages`).
 * @param {string} appDir
 * @param {{ pages: { url: string }[], names: Record<string, string>, isPlain: (meta: string) => boolean, preview?: boolean, groups?: readonly string[] }} options
 */
export function listTurkishAddresses(appDir, { pages, names, isPlain, preview = false, groups = TURKISH_AT_ADDRESS }) {
  const have = new Set(pages.map((p) => p.url));
  const own = turkishAddresses(groups).map((url) => ({ file: `${url.slice(1)}.html`, source: `tr${url}.html`, url }));
  const problems = own.flatMap(({ source, url }) => {
    const html = path.join(appDir, source);
    if (!existsSync(html)) return [`${url}: the build has no such page`];
    if (!isPlain(html.replace(/\.html$/, ".meta"))) return [`${url}: not a plain 200 page`];
    const dead = Object.keys(names).filter((l) => l !== "tr" && !have.has(`/${l}${url}`));
    // A product page shows its demo, with buttons and fields that send nothing; the same page is a file in 13 languages already.
    const found = turkishPageProblems(readFileSync(html, "utf8"), url, { contact: TURKISH_STATIC_PAGES[url] ?? "page", preview, demo: TURKISH_GROUPS.products.includes(url) });
    return [...found, ...(dead.length ? [`${url}: no ready page in ${dead.join(", ")}`] : [])];
  });
  if (problems.length) throw new Error(`Turkish pages at their own address refused:\n  ${problems.join("\n  ")}`);
  return own;
}

/** Writes them into the asset folder; never overwrites an asset. */
export function writeTurkishAddresses(appDir, out, own, names) {
  for (const { file, source, url } of own) {
    mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    writeFileSync(path.join(out, file), withLanguageLine(readFileSync(path.join(appDir, source), "utf8"), url, names), { flag: "wx" });
  }
}

/**
 * For the deploy guards. Off: none of these pages may lie at its own address. On: each must, and hold exactly the page
 * the Worker has for the same address, so a legal text can never be one version here and another there.
 * @param {string} assets
 * @param {(url: string) => string | null} workerPage the HTML in the Worker's page cache
 * @param {readonly string[]} [groups]
 */
export function turkishAddressProblems(assets, workerPage, groups = TURKISH_AT_ADDRESS) {
  const on = turkishAddresses(groups);
  return turkishAddresses(Object.keys(TURKISH_GROUPS)).flatMap((url) => {
    const file = path.join(assets, `${url.slice(1)}.html`);
    if (!on.includes(url)) return existsSync(file) ? [`build: ${url} lies at its own address and would answer before the language choice`] : [];
    if (!existsSync(file)) return [`build: ${url} is switched on as a file (YL-039) and is missing`];
    const html = readFileSync(file, "utf8");
    if (!BLOCK.test(html)) return [`build: the file ${url} has no line to the other languages (YL-039)`];
    return withoutLanguageLine(html) === workerPage(url) ? [] : [`build: the file ${url} holds another text than the page of the Worker (YL-039)`];
  });
}
