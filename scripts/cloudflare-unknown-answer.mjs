// YL-091: the ready not-found page for an address that belongs to no page. Runs inside the Worker: no Node imports here.
// scripts/cloudflare-unknown-address.mjs copies this file beside the server part of the generated Worker and puts it in
// front of it. By then the language step has run: the visitor was sent on when their language asks for it, the request
// carries the language in its path, the cookie to set, and the routes of this build that match. Next itself is not loaded.

/** The route that takes what no other route takes: src/app/[locale]/[...rest]. */
export const CATCH_ALL = "/[locale]/[...rest]";
/** In the asset folder, outside every public address (Cloudflare keeps /cdn-cgi/ to itself). */
export const UNKNOWN_DIR = "cdn-cgi/_yula_unknown";

const ROUTES = "x-opennext-resolved-routes";
// The order counts: a header of next.config.mjs replaces one of the language step, as in OpenNext.
const HANDED_OVER = ["x-middleware-response-", "x-opennext-next-config-response-"];
// A request of Next's own script, for page data or an action, wants something else than a page.
const NOT_A_VISIT = ["rsc", "next-action", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "x-nextjs-data"];

/**
 * Whether a route that makes one page per name has no page of this name. `names`: route -> every name the build made a
 * page for. Compared decoded; what cannot be read counts as known, so the site answers.
 */
function nobodyKnows(route, names, pathname) {
  const [, , folder, name, ...more] = pathname.split("/");
  if (!Object.hasOwn(names, route) || route !== `/[locale]/${folder}/[slug]` || !name || more.length) return false;
  try {
    return !names[route].includes(decodeURIComponent(name));
  } catch {
    return false;
  }
}

/**
 * The language of the not-found page this request must get, or null: then the site answers, as without this file.
 * Not null only when no route of the build matches but the catch-all and those that have no page of this name.
 * @param {Request} request as the language step hands it over
 * @param {readonly string[]} locales
 * @param {Readonly<Record<string, readonly string[]>>} [names]
 */
export function unknownLanguage(request, locales, names = {}) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (NOT_A_VISIT.some((name) => request.headers.has(name))) return null;
  let routes;
  try {
    routes = JSON.parse(request.headers.get(ROUTES) ?? "");
  } catch {
    return null;
  }
  const { pathname } = new URL(request.url);
  if (!Array.isArray(routes) || !routes.length || routes.some((r) => r?.route !== CATCH_ALL && !nobodyKnows(r?.route, names, pathname))) return null;
  const locale = pathname.split("/")[1];
  return locales.includes(locale) ? locale : null;
}

/**
 * The answer, or null when the site must answer. A missing file is no answer either.
 * @param {Request} request
 * @param {any} env
 * @param {Record<string, string>} links the languages, each with the `Link` header of its page
 * @param {Readonly<Record<string, readonly string[]>>} [names] the names that have a page, see `unknownLanguage`
 */
export async function unknownAnswer(request, env, links, names = {}) {
  const locale = unknownLanguage(request, Object.keys(links), names);
  if (!locale) return null;
  // A new request: nothing of the visitor's reaches the file lookup.
  const file = await env.ASSETS?.fetch(new Request(new URL(`/${UNKNOWN_DIR}/${locale}`, request.url)), { redirect: "manual" })?.catch(() => null);
  if (file?.status !== 200) {
    await file?.body?.cancel();
    return null;
  }
  const headers = new Headers();
  for (const prefix of HANDED_OVER) {
    for (const [name, value] of request.headers) if (name.startsWith(prefix)) headers.set(name.slice(prefix.length), value);
  }
  // The language step hands several cookies over as one line; a browser wants one line each.
  const cookies = headers.get("set-cookie")?.split(/,(?=\s*[^;,=\s]+=)/) ?? [];
  headers.delete("set-cookie");
  for (const cookie of cookies) headers.append("set-cookie", cookie.trim());
  // As Next answers a page it renders for one request.
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-cache, no-store, max-age=0, must-revalidate");
  headers.set("Vary", "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch");
  if (links[locale]) headers.append("Link", links[locale]);
  if (request.method === "HEAD") await file.body?.cancel();
  return new Response(request.method === "HEAD" ? null : file.body, { status: 404, headers });
}
