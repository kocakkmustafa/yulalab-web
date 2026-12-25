// YL-039, YL-LANG: the pages without a language in their address (/privacy) are files in English, the same for everybody,
// answered without the Worker. A visitor who chose another language is moved on by the page itself, and one whose browser
// speaks another of our languages gets one line with the link: both come with the page (src/i18n/language-line.ts), so
// nothing is added to a file here. Every other English page is a file too (listStaticPages in cloudflare-static-config.mjs);
// this list names the ones that are read closely before a build may hold them. docs/cloudflare-preview.md
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_LOCALE, localePath, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { CONTACT_PAGE, ROOT_STATIC_PAGES, rootPageProblems } from "./cloudflare-root-pages.mjs";

/**
 * THE SWITCH: names of ROOT_GROUPS. The pages of a group that is not named here stay with the Worker. Changed only by a
 * reviewed change, never by an environment variable.
 */
export const ROOT_AT_ADDRESS = Object.freeze(["legal", "products", "contact"]);

/** `/projects` is no legal page: it goes with the products. */
export const ROOT_GROUPS = Object.freeze({
  legal: Object.freeze(Object.keys(ROOT_STATIC_PAGES).filter((url) => url !== "/projects")),
  products: Object.freeze(["/projects", ...["braavolabs", "choreia", "gravita", "jablab", "lifeos", "lissom", "ostinato"].map((slug) => `/projects/${slug}`)]),
  // YL-091: /privacy and /support send people there. The founder's yes: 2026-12-25.
  contact: Object.freeze([CONTACT_PAGE]),
});

/** The addresses that are files with these groups on. An unknown name stops the build, a typing error is not "off". */
export function rootAddresses(groups = ROOT_AT_ADDRESS) {
  const unknown = groups.filter((g) => !Object.hasOwn(ROOT_GROUPS, g));
  if (unknown.length) throw new Error(`ROOT_AT_ADDRESS: no group ${unknown.join(", ")}`);
  return [...new Set(groups.flatMap((g) => ROOT_GROUPS[g]))];
}

/** The addresses of the groups that are off: the Worker answers them. */
export function heldBack(groups = ROOT_AT_ADDRESS) {
  const on = rootAddresses(groups);
  return rootAddresses(Object.keys(ROOT_GROUPS)).filter((url) => !on.includes(url));
}

/** The other languages, each with a page of its own behind every link of the line. */
export const OTHER_LOCALES = Object.freeze(SUPPORTED_LOCALES.filter((l) => l !== DEFAULT_LOCALE));

/**
 * [{ file: "privacy.html", source: "en/privacy.html", url: "/privacy" }] of the groups that are on. Throws when a page is
 * missing, not a plain 200, not complete without script, or lacks its counterpart in another language (`pages`).
 * @param {string} appDir
 * @param {{ pages: { url: string }[], isPlain: (meta: string) => boolean, preview?: boolean, formsOpen?: boolean, groups?: readonly string[] }} options
 */
export function listRootAddresses(appDir, { pages, isPlain, preview = false, formsOpen = false, groups = ROOT_AT_ADDRESS }) {
  const have = new Set(pages.map((p) => p.url));
  const own = rootAddresses(groups).map((url) => ({ file: `${url.slice(1)}.html`, source: `${DEFAULT_LOCALE}${url}.html`, url }));
  const problems = own.flatMap(({ source, url }) => {
    const html = path.join(appDir, source);
    if (!existsSync(html)) return [`${url}: the build has no such page`];
    if (!isPlain(html.replace(/\.html$/, ".meta"))) return [`${url}: not a plain 200 page`];
    const dead = OTHER_LOCALES.filter((l) => !have.has(localePath(l, url)));
    // A product page shows its demo, with buttons and fields that send nothing; the same page is a file in every language.
    const found = rootPageProblems(readFileSync(html, "utf8"), url, { contact: ROOT_STATIC_PAGES[url] ?? (url === CONTACT_PAGE ? "main" : "page"), preview, formsOpen, demo: ROOT_GROUPS.products.includes(url) });
    return [...found, ...(dead.length ? [`${url}: no ready page in ${dead.join(", ")}`] : [])];
  });
  if (problems.length) throw new Error(`pages at an address without a language refused:\n  ${problems.join("\n  ")}`);
  return own;
}

/**
 * For the deploy guards. A group that is off: none of its pages may lie at its own address. On: each must, and be exactly
 * the page the Worker has for the same address, so a legal text can never be one version here and another there. The home
 * page is a file as well: the address most people type must not wait for the Worker.
 * @param {string} assets
 * @param {(url: string) => string | null} workerPage the HTML in the Worker's page cache, by address
 * @param {readonly string[]} [groups]
 */
export function rootAddressProblems(assets, workerPage, groups = ROOT_AT_ADDRESS) {
  const off = heldBack(groups);
  return ["/", ...rootAddresses(Object.keys(ROOT_GROUPS))].flatMap((url) => {
    const file = path.join(assets, url === "/" ? "index.html" : `${url.slice(1)}.html`);
    if (off.includes(url)) return existsSync(file) ? [`build: ${url} is switched off as a file (YL-039) and lies at its own address`] : [];
    if (!existsSync(file)) return [`build: ${url} is switched on as a file (YL-039) and is missing`];
    const page = workerPage(url);
    return page !== null && readFileSync(file, "utf8") === page ? [] : [`build: the file ${url} is not the page of the Worker (YL-039)`];
  });
}
