// YL-092: the two private pages (mail link of a data request, consent of a parent) from a ready file. Runs inside the
// Worker, in front of the site: no Node imports here. scripts/cloudflare-private-pages.mjs copies this file into
// `.open-next` and writes the pages beside it; docs/cloudflare-preview.md, "Private pages".
//
// The page is the same for everybody. What is secret stands behind "#" in the mail's link: no browser sends that part to
// a server, and the page's script removes it from the address bar. Nothing here reads, passes on or logs the address.

/** In the asset folder, outside every public address (Cloudflare keeps /cdn-cgi/ to itself; the answer rules refuse it). */
export const PRIVATE_DIR = "cdn-cgi/_yula_private";
/** Address without a language -> name of its files. */
export const PRIVATE_PAGES = Object.freeze({ "/data-request/verify": "verify", "/motion/consent": "consent" });

const DEFAULT = "tr"; // src/i18n/routing.ts
// A request of Next's own script wants something else than a page.
const NOT_A_VISIT = ["rsc", "next-action", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "x-nextjs-data"];

/** The saved choice: a language, undefined when there is none, null when it cannot be told for certain. */
export function savedLanguage(cookie, locales) {
  const own = (cookie ?? "").split(";").map((c) => c.trim()).filter((c) => /^NEXT_LOCALE\s*(=|$)/.test(c));
  if (!own.length) return /NEXT_LOCALE/.test(cookie ?? "") ? null : undefined;
  const value = own.length === 1 ? own[0].slice("NEXT_LOCALE=".length) : "";
  return locales.includes(value) ? value : null;
}

/**
 * The language the site would choose from `Accept-Language`: undefined when the browser names none, null when it cannot be
 * told for certain. Certain is only the plain case: the first wish is one of our languages, or a country's form of it ("de-AT") with nothing or "de" after it.
 */
export function browserLanguage(header, locales) {
  if (header === null) return undefined;
  if (header.length > 300) return null;
  const tags = [];
  let last = 1;
  for (const entry of header.split(",")) {
    const [, tag, q = "1"] = /^\s*([a-z]{2,3}(?:-[a-z0-9]{2,8})*)(?:;q=(0\.\d{1,3}|1(?:\.0{1,3})?))?\s*$/i.exec(entry) ?? [];
    if (!tag || Number(q) > last || Number(q) === 0) return null;
    last = Number(q);
    tags.push(tag);
  }
  const [first, second] = tags;
  if (locales.includes(first)) return first;
  const [base, country, ...more] = first.split("-");
  const plain = locales.includes(base) && /^[A-Z]{2}$/.test(country ?? "") && !more.length;
  return plain && (second === undefined || second === base) ? base : null;
}

/** { page, locale, remember } for a visit the file answers, else null: then the site answers, as without this file. */
export function privateVisit(request, locales) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (NOT_A_VISIT.some((name) => request.headers.has(name))) return null;
  const { pathname } = new URL(request.url);
  const [, prefix, page] = /^(?:\/([A-Za-z0-9-]+))?(\/data-request\/verify|\/motion\/consent)$/.exec(pathname) ?? [];
  if (!page || (prefix !== undefined && (prefix === DEFAULT || !locales.includes(prefix)))) return null;
  const saved = savedLanguage(request.headers.get("cookie"), locales);
  if (saved === null) return null;
  const visitor = saved ?? browserLanguage(request.headers.get("accept-language"), locales);
  if (visitor === null) return null;
  // Without a language in the address the visitor's own decides; for another one the site sends them on.
  if (prefix === undefined && visitor !== undefined && visitor !== DEFAULT) return null;
  // The language of the page is remembered when it is not the visitor's already, as next-intl does it.
  const locale = prefix ?? DEFAULT;
  return { page, locale, remember: visitor !== locale };
}

/**
 * The answer, or null when the site must answer. A missing file is no answer either.
 * @param {Request} request
 * @param {{ ASSETS: { fetch: (request: Request, init?: object) => Promise<Response> } }} env
 * @param {{ locales: readonly string[], headers: Record<string, Record<string, string>> }} pages headers by "<file>/<language>"
 */
export async function privateAnswer(request, env, { locales, headers: known }) {
  const visit = privateVisit(request, locales);
  if (!visit) return null;
  const name = `${PRIVATE_PAGES[visit.page]}/${visit.locale}`;
  if (!Object.hasOwn(known, name)) return null;
  // A new request: nothing of the visitor's (address, cookie, conditions) reaches the file lookup.
  const file = await env.ASSETS?.fetch(new Request(new URL(`/${PRIVATE_DIR}/${name}`, request.url)), { redirect: "manual" })?.catch(() => null);
  if (file?.status !== 200) {
    await file?.body?.cancel();
    return null;
  }
  // The page's own headers, written with its text; nothing of the file's. The site-wide ones follow in the answer rules.
  const headers = new Headers(known[name]);
  // As Next says it of every answer: its own script is answered differently at the same address.
  headers.set("Vary", "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch");
  if (visit.remember) headers.append("Set-Cookie", `NEXT_LOCALE=${visit.locale}; Path=/; Secure; SameSite=lax`);
  if (request.method === "HEAD") await file.body?.cancel();
  return new Response(request.method === "HEAD" ? null : file.body, { status: 200, headers });
}
