// YL-091: on a real build, every kind of address with the ready not-found pages and without them. Used by
// cloudflare-ready-check.mjs; `ask` is its HTTP client, so a test can give answers of its own.
import { copyFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { hasPlainText, SOURCE_PAGE, withPlainText } from "./cloudflare-unknown-address.mjs";

/** In a copy of the build: the server part as it was before the ready pages, Next answers everything. */
export const oldWay = (server) => copyFileSync(path.join(server, "next-handler.mjs"), path.join(server, "handler.mjs"));

const VISITORS = { "no cookie": {}, "cookie de": { cookie: "NEXT_LOCALE=de" }, "English browser": { "accept-language": "en-US,en;q=0.9" }, "Turkish browser": { "accept-language": "tr-TR,tr;q=0.9" } };
const german = (url) => `/de${url}`;
/** Beside the two private pages (YL-092), which have files of their own. */
const BESIDE_PRIVATE = ["/data-request", "/data-request/none", "/data-request/verifyx", "/motion/none", "/motion/consent/x"];
/** Addresses that belong to no page. */
export const UNKNOWN = ["/yok-boyle", "/yok-boyle?x=1&token=made-up", "/yok%20boyle", "/%C3%A7ay", "/constructor", "/privacy/none", "/projects/yok-boyle", "/projects/LifeOS", "/projects/constructor", "/notes/yok-boyle", "/projects/x/y", "/consulting/x", ...BESIDE_PRIVATE, "/tr/yok-boyle", ...[...BESIDE_PRIVATE, "/yok-boyle", "/yok/boyle", "/x.txt", "/privacy/none/x", "/projects/yok-boyle", "/projects/x.txt", "/notes/yok%20boyle", "/projects/x/y", "/manifestox", "/prototype"].map(german)];
/** Addresses that must stay as they were: hidden pages, odd spellings, the service addresses. */
const STAYS = ["/en/yok-boyle", "/yok/boyle", "/yok/boyle/yok", "/press", "/de/press", "/projects/burunfarki", "/de/projects/%6Cifeos", "/de/projects/yok-boyle/", "/prototype/contact", "/prototype/projects/lifeos", `/${SOURCE_PAGE}`, `/de/${SOURCE_PAGE}`, "/yok-boyle/", "/de/yok-boyle/",
  "/TR/yok-boyle", "/DE/yok-boyle", "/sv/yok-boyle", "/wp/x.php", "/x.php", "/yok.php", "//yok", "/de//yok", "/%ff", "/_next/data/x/index.json", "/_next/static/none.js", "/links", "/de/links", "/studio", "/de/studio", "/data-request/verify", "/motion/consent",
  ...["/data-request/verify", "/motion/consent"].flatMap((p) => [`${p}/`, `/en${p}`, `/TR${p}`, `/de${p}/`, `/${p}`, `/de/${p}`, `/${p.slice(1).replace("/", "%2F")}`]),
  "/api/none", "/api/health", "/api/health/deep", "/api/leads", "/api/events", "/api/events/opt-out", "/api/mail", "/api/purge", "/api/data-request", "/api/challenge?purpose=lead"];
/** Questions that are no visit of a page. */
const OTHER = [["/yok-boyle", { rsc: "1" }], ["/de/yok-boyle", { rsc: "1", "next-router-prefetch": "1" }], ["/yok-boyle", {}, "POST"], ["/yok-boyle", {}, "OPTIONS"], ["/de/yok-boyle", { "next-action": "x" }, "POST"], ["/api/none", {}, "POST"]];
// A visitor cannot reach the file by claiming what only the language step may say.
const CLAIMS = [["/privacy", { "x-opennext-resolved-routes": '[{"route":"/[locale]/[...rest]","type":"app"}]' }], ["/de/press", { "x-opennext-resolved-routes": '[{"route":"/[locale]/[...rest]","type":"app"}]' }]];

const head = (html) => ["<html[^>]*lang=\"[^\"]*\"", "<title>[^<]*</title>", "<meta name=\"robots\"[^>]*>", "<link rel=\"canonical\"[^>]*>"].map((p) => html.match(new RegExp(p))?.[0] ?? "");
/**
 * The page without its scripts. The preview forbids search in every page it builds; a page rendered for one request has only
 * the shorter tag, and both have the header.
 */
const seen = (html) => html.replace(/<script[\s\S]*?<\/script>|<link rel="(?:preload|modulepreload)"[^>]*>|<template[^>]*>|<\/template>|<!--[\s\S]*?-->|<meta name="robots" content="noindex, nofollow"\/>/g, "");
/**
 * A name nobody knows below a real page: Next makes that page for the request, so it has the headers and the style sheets of a
 * page that is no file. What the ready page must equal is the old answer to an address without such a route.
 */
const BELOW_A_PAGE = / · (\/de)?\/(?:projects|notes)\/[^/]+$/;
const besides = (name) => name.replace(BELOW_A_PAGE, " · $1/yok-boyle");
/** The asset layer makes the ETag of a file from the copy it serves, and Next says "identity" for a page it streams. */
const headers = (r) => JSON.stringify(Object.entries(r.headers).filter(([k, v]) => !(k === "content-encoding" && v === "identity") && !(k === "etag" && "cf-cache-status" in r.headers)).sort());
const plain = (r) => JSON.stringify([r.status, headers(r), r.body]).replace(/nonce(-|=\\+")[\w+/=-]+/g, "nonce").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "time");

/** Every answer one server gives: name -> { status, headers, body }. `pages`: the addresses of all pages the build made. */
export async function askAll(ask, pages) {
  const answers = new Map();
  for (const url of UNKNOWN) {
    for (const [visitor, headers] of Object.entries(VISITORS)) answers.set(`unknown · ${visitor} · ${url}`, await ask(url, headers));
    answers.set(`unknown · HEAD · ${url}`, await ask(url, {}, "HEAD"));
  }
  for (const url of [...pages, ...STAYS]) answers.set(`stays · ${url}`, await ask(url, {}));
  for (const url of STAYS) for (const visitor of ["cookie de", "English browser"]) answers.set(`stays · ${visitor} · ${url}`, await ask(url, VISITORS[visitor]));
  for (const [url, headers, method = "GET"] of [...OTHER, ...CLAIMS]) answers.set(`stays · ${method} ${JSON.stringify(headers)} · ${url}`, await ask(url, headers, method));
  return answers;
}

/**
 * @param {Map<string, any>} before the answers of the old way
 * @param {Map<string, any>} now
 * @param {(locale: string) => string} file the ready page of a language
 * @param {(ok: boolean, text: string) => void} check
 */
export function compareUnknown(before, now, file, check) {
  const files = new Map(SUPPORTED_LOCALES.map((l) => [file(l), l]));
  let fromFile = 0;
  for (const [name, own] of before) {
    const r = now.get(name);
    let old = own;
    if (name.startsWith("stays")) {
      check(plain(r) === plain(old), `${name}: was ${old.status}, is ${r.status}, or another header or text`);
      // Next itself has the page of this one address ready, with the same text.
      check(!files.has(r.body) || name.includes(SOURCE_PAGE), `${name}: answered from the not-found file`);
      continue;
    }
    if (BELOW_A_PAGE.test(name)) {
      old = before.get(besides(name));
      check(r.status === own.status && head(own.body).join() === head(old.body).join() && seen(own.body) === seen(old.body), `${name}: a visitor saw another page here than at ${besides(name)}`);
    }
    check(r.status === old.status && headers(r) === headers(old), `${name}: status or a header changed: ${old.status} ${JSON.stringify(old.headers)} -> ${r.status} ${JSON.stringify(r.headers)}`);
    check(!files.has(old.body) || old.body === "", `${name}: the old way was not the old way`);
    if (r.status !== 404 || name.includes("HEAD")) check(r.body === old.body || r.status === 404, `${name}: another text`);
    else {
      fromFile += 1;
      check(files.has(r.body), `${name}: not answered from the file`);
      // The file is Next's page and the text for a browser without JavaScript, nothing else.
      const wanted = withPlainText(old.body, files.get(r.body) ?? DEFAULT_LOCALE);
      check(hasPlainText(r.body, files.get(r.body) ?? DEFAULT_LOCALE), `${name}: nothing to read without JavaScript`);
      check(JSON.stringify(head(r.body)) === JSON.stringify(head(wanted)), `${name}: language, title, robots tag or canonical address changed: ${head(wanted)} -> ${head(r.body)}`);
      check(seen(r.body) === seen(wanted), `${name}: a visitor sees another page`);
      check(files.get(r.body) === (/ · \/de(\/|$)/.test(name) ? "de" : / · \/tr\//.test(name) ? "tr" : DEFAULT_LOCALE), `${name}: the file of another language`);
    }
  }
  check(fromFile > 0, "no unknown address was answered from a file");
  return fromFile;
}
