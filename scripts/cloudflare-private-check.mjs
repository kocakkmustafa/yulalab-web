// YL-092: on a real build, the two private pages from their files and, in a second copy, from Next. Used by
// cloudflare-ready-check.mjs; `ask` is its HTTP client, so a test can give answers of its own.
import { localePath, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
import { PRIVATE_PAGES } from "./cloudflare-private-answer.mjs";
import { PRIVATE_CALL } from "./cloudflare-private-pages.mjs";

const TOKEN = "c0ffee42".repeat(8); // made up
const VISITORS = {
  "no cookie": {}, "cookie tr": { cookie: "NEXT_LOCALE=tr" }, "cookie de": { cookie: "a=b; NEXT_LOCALE=de" }, "unknown cookie": { cookie: "NEXT_LOCALE=sv" },
  "English browser": { "accept-language": "en-US,en;q=0.9" }, "Turkish browser": { "accept-language": "tr-TR,tr;q=0.9,en-US;q=0.8" }, "German browser": { "accept-language": "de-AT,de;q=0.9,en;q=0.8" }, "any language": { "accept-language": "*" },
};
/** Asked by a script of Next, by another method, or with conditions: [headers, method, body]. */
const OTHER = [[{}, "HEAD"], [{}, "POST", `token=${TOKEN}`], [{}, "OPTIONS"], [{}, "PUT", "x"], [{ rsc: "1" }], [{ rsc: "1", "next-router-prefetch": "1" }], [{ "next-action": "x" }, "POST", "x"], [{ "if-none-match": "*", range: "bytes=0-1" }]];
const spellings = (page) => [`${page}/`, `${page}/?token=${TOKEN}`, `/en${page}`, `/en${page}?token=${TOKEN}`, `/TR${page}`, `/sv${page}`, `/${page}`, `/de/${page}`, `/${page.slice(1).replace("/", "%2F")}`, page.replace(/(.)$/, (c) => `%${c.charCodeAt(0).toString(16)}`), `${page}/x`, page.toUpperCase()];

/** worker.js as it is with the switch off: Next answers. */
export function withoutReadyPages(worker) {
  if (!worker.includes(`, ${PRIVATE_CALL}`)) throw new Error("the Worker of this build does not answer the private pages from their files");
  return worker.replace(`, ${PRIVATE_CALL}`, "");
}

/** Every answer one server gives: name -> { status, headers, body }. */
export async function askPrivate(ask) {
  const answers = new Map();
  for (const page of Object.keys(PRIVATE_PAGES)) {
    for (const locale of SUPPORTED_LOCALES) {
      const url = localePath(locale, page);
      for (const [visitor, headers] of Object.entries(VISITORS)) for (const tail of ["", `?token=${TOKEN}`]) answers.set(`${visitor} · ${url}${tail}`, await ask(`${url}${tail}`, headers));
    }
    for (const url of [page, `/de${page}`]) for (const [headers, method = "GET", body] of OTHER) answers.set(`${method} ${JSON.stringify(headers)} · ${url}`, await ask(url, headers, method, body));
    for (const url of spellings(page)) for (const visitor of ["no cookie", "cookie de"]) answers.set(`${visitor} · ${url}`, await ask(url, VISITORS[visitor]));
  }
  return answers;
}

const KEY = / nonce="[^"]+"/g;
/** Both build tools write the copied date helper in their own way; tests/cloudflare-private-pages.test.ts runs it. */
const text = (body) => body.replace(KEY, "").replace(/const formatDay = [\s\S]*?;\n {2}function resolveLocale/, "const formatDay\n  function resolveLocale");
const policy = (value = "") => value.replace(/(script|style)-src (?:'(?:nonce-|sha256-)[\w+/=-]+' ?)+/g, "$1-src key");
/** Next says "identity" for an answer it streams: no encoding, the same as no such header. */
const said = (r) => JSON.stringify([r.status, Object.entries({ ...r.headers, "content-security-policy": policy(r.headers["content-security-policy"]) }).filter(([k, v]) => k !== "content-encoding" || v !== "identity").sort()]);

/**
 * @param {Map<string, any>} before the answers of Next
 * @param {Map<string, any>} now
 * @param {(ok: boolean, text: string) => void} check
 * @returns {number} how many answers came from a file
 */
export function comparePrivate(before, now, check) {
  let fromFile = 0;
  for (const [name, old] of before) {
    const r = now.get(name);
    check(said(r) === said(old), `${name}: status or a header changed: ${said(old)} -> ${said(r)}`);
    check(text(r.body) === text(old.body), `${name}: another text`);
    check(!/sha256-/.test(old.headers["content-security-policy"] ?? ""), `${name}: the old way was not the old way`);
    if (/script-src 'sha256-/.test(r.headers["content-security-policy"] ?? "")) fromFile += 1;
  }
  // Every visitor gets the file of the address, whatever the browser speaks or the cookie says, and nothing is saved.
  for (const page of Object.keys(PRIVATE_PAGES)) for (const locale of SUPPORTED_LOCALES) for (const visitor of Object.keys(VISITORS)) {
    const url = localePath(locale, page);
    const { headers = {}, body = "" } = now.get(`${visitor} · ${url}`) ?? {};
    check(/script-src 'sha256-/.test(headers["content-security-policy"] ?? "") && body.includes(`<html lang="${locale}"`) && !headers["set-cookie"], `${visitor} · ${url}: not answered from its file, in another language, or a cookie is set`);
  }
  return fromFile;
}
