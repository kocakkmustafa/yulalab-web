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

const DEFAULT = "en"; // DEFAULT_LOCALE of src/i18n/locales.ts; a test compares them
// A request of Next's own script wants something else than a page.
const NOT_A_VISIT = ["rsc", "next-action", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "x-nextjs-data"];

/** { page, locale } for a visit the file answers, else null: then the site answers, as without this file. The address alone names the language. */
export function privateVisit(request, locales) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (NOT_A_VISIT.some((name) => request.headers.has(name))) return null;
  const { pathname } = new URL(request.url);
  const [, prefix, page] = /^(?:\/([A-Za-z0-9-]+))?(\/data-request\/verify|\/motion\/consent)$/.exec(pathname) ?? [];
  if (!page || (prefix !== undefined && (prefix === DEFAULT || !locales.includes(prefix)))) return null;
  return { page, locale: prefix ?? DEFAULT };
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
  if (request.method === "HEAD") await file.body?.cancel();
  return new Response(request.method === "HEAD" ? null : file.body, { status: 200, headers });
}
