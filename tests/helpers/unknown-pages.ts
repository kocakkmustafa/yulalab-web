import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { namesWithPage, SOURCE_PAGE, writeUnknownPages } from "../../scripts/cloudflare-unknown-address.mjs";
import { SUPPORTED_LOCALES } from "../../src/i18n/locales";

// YL-091: a made-up build, for the tests of the ready not-found pages and of everything that reads a finished build.

const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** A `.next` folder with a few routes as Next writes them; returns its `server/app`. */
export function writeNextBuild(next: string, html = '<html><head><meta name="robots" content="noindex, nofollow"/><title>Yula Lab</title></head><body></body></html>') {
  const known = [
    { page: "/[locale]", regex: "^/([^/]+?)(?:/)?$" },
    { page: "/[locale]/[...rest]", regex: "^/([^/]+?)/(.+?)(?:/)?$" },
    { page: `/[locale]/${SOURCE_PAGE}`, regex: `^/([^/]+?)/${SOURCE_PAGE}(?:/)?$` },
    { page: "/[locale]/privacy", regex: "^/([^/]+?)/privacy(?:/)?$" },
    { page: "/[locale]/projects/[slug]", regex: "^/([^/]+?)/projects/([^/]+?)(?:/)?$" },
    { page: "/[locale]/notes/[slug]", regex: "^/([^/]+?)/notes/([^/]+?)(?:/)?$" },
  ];
  put(path.join(next, "routes-manifest.json"), JSON.stringify({ staticRoutes: [{ page: "/robots.txt", regex: "^/robots\\.txt(?:/)?$" }], dynamicRoutes: known }));
  put(path.join(next, "prerender-manifest.json"), JSON.stringify({ routes: Object.fromEntries(["/tr", "/tr/privacy", "/tr/projects/lifeos", "/de/projects/lifeos", "/tr/projects/ostinato", "/tr/notes/first", `/tr/${SOURCE_PAGE}`, "/robots.txt", "/_not-found"].map((url) => [url, {}])) }));
  put(path.join(next, "app-path-routes-manifest.json"), JSON.stringify({ "/_not-found/page": "/_not-found", "/api/health/route": "/api/health", ...Object.fromEntries(known.map((r) => [`${r.page}/page`, r.page])) }));
  const app = path.join(next, "server/app");
  for (const l of SUPPORTED_LOCALES) {
    put(path.join(app, l, `${SOURCE_PAGE}.html`), html);
    put(path.join(app, l, `${SOURCE_PAGE}.meta`), JSON.stringify({ status: 404 }));
  }
  return app;
}

/** Adds to a made-up `.open-next` what the build step leaves there, and the page cache of build `b1` it was made from. `urls`: the other pages in that cache. */
export function writeUnknownBuild(dir: string, html: string, urls: string[] = []) {
  const app = mkdtempSync(path.join(tmpdir(), "yl091-app-"));
  const site = path.join(dir, "server-functions/default/handler.mjs");
  if (!existsSync(site)) put(site, "export const handler = async () => new Response('site');\n");
  const pages = SUPPORTED_LOCALES.map((locale, i) => {
    const source = path.join(app, `${locale}.html`);
    put(source, html);
    put(path.join(dir, `cache/b1/route-cache/APP_PAGE/u${i}/$/${locale}/${SOURCE_PAGE}.cache`), JSON.stringify({ type: "app", html }));
    return { locale, source };
  });
  writeUnknownPages(dir, path.join(dir, "assets"), pages, namesWithPage(urls));
  rmSync(app, { recursive: true });
}
