import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasPlainText, listUnknownPages, linkHeader, NAMED_ROUTES, namesOfBuild, namesWithPage, pagesWithoutRoute, SOURCE_PAGE, UNKNOWN_FROM_FILE, unknownAddressProblems, withPlainText, writeUnknownPages } from "../scripts/cloudflare-unknown-address.mjs";
import { CATCH_ALL, UNKNOWN_DIR, unknownAnswer, unknownLanguage } from "../scripts/cloudflare-unknown-answer.mjs";
import { localePath, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { writeNextBuild, writeUnknownBuild } from "./helpers/unknown-pages";

// YL-091: an address that belongs to no page is answered from a ready file. The same on a real build, compared answer
// by answer with the old way: scripts/cloudflare-ready-check.mjs.

// jsdom brings no types of its own.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as { JSDOM: new (html: string) => { window: { document: Document } } };

const UNKNOWN = JSON.stringify([{ route: CATCH_ALL, type: "app" }]);
const ask = (url: string, { method = "GET", routes = UNKNOWN, ...headers }: Record<string, string> = {}) =>
  new Request(`https://yulalab.com${url}`, { method, headers: { ...(routes ? { "x-opennext-resolved-routes": routes } : {}), ...headers } });
const language = (request: Request) => unknownLanguage(request, SUPPORTED_LOCALES);

const LINKS = { ...Object.fromEntries(SUPPORTED_LOCALES.map((l) => [l, ""])), de: "</a.css>; rel=preload" };

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "yl091-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("which address is unknown", () => {
  it("is on in both profiles", () => {
    expect(UNKNOWN_FROM_FILE).toEqual({ preview: true, production: true });
  });

  it("takes GET and HEAD of an address only the catch-all matches, in each of the 14 languages", () => {
    for (const l of SUPPORTED_LOCALES) for (const method of ["GET", "HEAD"]) expect(language(ask(`/${l}/yok/boyle?x=1`, { method }))).toBe(l);
  });

  it.each<[string, Request]>([
    ["another route matches too, and no list says which names have a page", ask("/tr/projects/x", { routes: JSON.stringify([{ route: "/[locale]/projects/[slug]" }, { route: CATCH_ALL }]) })],
    ["another route alone", ask("/tr/privacy", { routes: '[{"route":"/[locale]/privacy"}]' })],
    ["no list of routes", ask("/tr/x", { routes: "" })],
    ["an empty list", ask("/tr/x", { routes: "[]" })],
    ["a list that cannot be read", ask("/tr/x", { routes: "[{" })],
    ["a list of another shape", ask("/tr/x", { routes: '{"route":"x"}' })],
    ["an entry of another shape", ask("/tr/x", { routes: "[null]" })],
    ["a language we do not have", ask("/sv/x")],
    ["no language in the path", ask("/wp/x.php")],
    ["a language in other letters", ask("/EN/x")],
    ["a name every object has", ask("/constructor/x")],
    ["a form sent to it", ask("/tr/x", { method: "POST" })],
    ["OPTIONS", ask("/tr/x", { method: "OPTIONS" })],
    ...["rsc", "next-action", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "x-nextjs-data"].map((h): [string, Request] => [`page data (${h})`, ask("/tr/x", { [h]: "1" })]),
  ])("leaves to the site: %s", (_name, request) => {
    expect(language(request)).toBeNull();
  });
});

describe("a product or note name nobody knows", () => {
  const [PRODUCTS, NOTES] = NAMED_ROUTES;
  const NAMES = { [PRODUCTS]: ["lifeos", "ostinato"], [NOTES]: ["first"] };
  const routes = (...list: string[]) => JSON.stringify([...list, CATCH_ALL].map((route) => ({ route })));
  const asked = (url: string, route = PRODUCTS, headers: Record<string, string> = {}) => unknownLanguage(ask(url, { routes: routes(route), ...headers }), SUPPORTED_LOCALES, NAMES);

  it("gets the not-found page, in each of the 14 languages", () => {
    for (const l of SUPPORTED_LOCALES) {
      for (const name of ["yok-boyle", "LifeOS", "first", "constructor", "x.txt", "yok%20boyle"]) expect(asked(`/${l}/projects/${name}?x=1`), name).toBe(l);
      expect(asked(`/${l}/notes/lifeos`, NOTES)).toBe(l);
    }
    expect(unknownLanguage(ask("/tr/projects/x", { routes: JSON.stringify([{ route: PRODUCTS }]) }), SUPPORTED_LOCALES, NAMES)).toBe("tr");
  });

  it.each<[string, string | null]>([
    ["a product", asked("/tr/projects/lifeos")],
    ["a product in another spelling", asked("/tr/projects/%6Cifeos")],
    ["a name that cannot be read", asked("/tr/projects/%ff")],
    ["a note", asked("/de/notes/first", NOTES)],
    ["a slash at the end", asked("/tr/projects/x/")],
    ["a longer address", asked("/tr/projects/x/y")],
    ["an address of another route", asked("/tr/privacy/x")],
    ["a route without a list", asked("/tr/prototype/projects/x", "/[locale]/prototype/projects/[slug]")],
    ["a route with a name every object has", asked("/tr/projects/x", "constructor")],
    ["another route beside it", unknownLanguage(ask("/tr/projects/x", { routes: routes(PRODUCTS, "/[locale]/privacy") }), SUPPORTED_LOCALES, NAMES)],
    ["page data", asked("/tr/projects/x", PRODUCTS, { rsc: "1" })],
    ["a form", asked("/tr/projects/x", PRODUCTS, { method: "POST" })],
  ])("leaves to the site: %s", (_name, answer) => {
    expect(answer).toBeNull();
  });

  it("the names come from the pages of the build", () => {
    writeNextBuild(dir);
    expect(namesOfBuild(dir)).toEqual(NAMES);
    expect(namesWithPage(["/tr/projects", "/projects/x", "/og/projects/x/y", "/tr/projects/%C3%A7ay"])).toEqual({ [PRODUCTS]: ["çay"] });
  });
});

describe("the answer", () => {
  const seen: Request[] = [];
  const env = (status = 200) => ({ ASSETS: { fetch: async (r: Request) => (seen.push(r), new Response("<html>page</html>", { status, headers: { etag: "x", "cf-cache-status": "HIT" } })) } });
  beforeEach(() => { seen.length = 0; });

  it("is the page of the language with 404 and what the language step and next.config.mjs set, nothing of the file's own", async () => {
    const r = await unknownAnswer(ask("/de/x?token=made-up", {
      "x-middleware-response-set-cookie": "NEXT_LOCALE=de; Path=/", "x-middleware-response-x-a": "step", "x-opennext-next-config-response-x-a": "config", cookie: "a=b", "if-none-match": "*",
    }), env(), LINKS);
    expect(r!.status).toBe(404);
    expect(await r!.text()).toBe("<html>page</html>");
    expect(Object.fromEntries(r!.headers)).toEqual({
      "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate", "content-type": "text/html; charset=utf-8", link: "</a.css>; rel=preload",
      "set-cookie": "NEXT_LOCALE=de; Path=/", vary: "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch", "x-a": "config",
    });
    const two = await unknownAnswer(ask("/de/x", { "x-middleware-response-set-cookie": "A=1; Expires=Thu, 24 Dec 2026 10:00:00 GMT; Path=/,B=2; Path=/" }), env(), LINKS);
    expect(two!.headers.getSetCookie()).toEqual(["A=1; Expires=Thu, 24 Dec 2026 10:00:00 GMT; Path=/", "B=2; Path=/"]);
    expect(seen.slice(0, 1).map((q) => [q.url, q.method, [...q.headers]])).toEqual([[`https://yulalab.com/${UNKNOWN_DIR}/de`, "GET", []]]);
  });

  it("has no body for HEAD", async () => {
    const r = await unknownAnswer(ask("/en/x", { method: "HEAD" }), env(), LINKS);
    expect([r!.status, r!.body]).toEqual([404, null]);
  });

  it("leaves it to the site when the file is missing, moved or cannot be read", async () => {
    for (const status of [404, 307, 500]) expect(await unknownAnswer(ask("/en/x"), env(status), LINKS)).toBeNull();
    expect(await unknownAnswer(ask("/en/x"), { ASSETS: { fetch: () => Promise.reject(new Error("off")) } }, LINKS)).toBeNull();
    expect(await unknownAnswer(ask("/en/x"), {}, LINKS)).toBeNull();
  });
});

describe("the build", () => {
  it("takes the Link header of the page from the hints in it", () => {
    const row = (text: string) => `<script>self.__next_f.push(${JSON.stringify([1, text])})</script>`;
    const html = `<html><script>(self.__next_f=self.__next_f||[]).push([0])</script>${row('1:"$S"\n:HL["/a.css","style"]\n:HC["/",""]\n5:X\n')}${row('x\n:HL["/f.woff2","font",{"crossOrigin":"","type":"font/woff2"}]\n:HL["/p.png","image"]\n')}</html>`;
    expect(linkHeader(html)).toBe('</>; rel=preconnect; crossorigin="", </f.woff2>; rel=preload; as="font"; crossorigin=""; type="font/woff2", </a.css>; rel=preload; as="style"');
    expect(linkHeader("<html></html>")).toBe("");
  });

  const edit = (file: string, change: (v: never) => void) => {
    const value = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
    change(value as never);
    writeFileSync(path.join(dir, file), JSON.stringify(value));
  };

  it("takes the not-found page of every language", () => {
    const app = writeNextBuild(dir);
    expect(pagesWithoutRoute(dir)).toEqual([]);
    expect(listUnknownPages(app, SUPPORTED_LOCALES).map((p) => p.locale)).toEqual([...SUPPORTED_LOCALES]);
  });

  it("stops when a page or a route of its own would be answered as unknown", () => {
    const app = writeNextBuild(dir);
    edit("prerender-manifest.json", (m: { routes: Record<string, unknown> }) => { m.routes["/tr/new/page"] = {}; });
    expect(() => listUnknownPages(app, SUPPORTED_LOCALES)).toThrow(/\/tr\/new\/page: a page that would be answered as unknown/);
    writeNextBuild(dir);
    edit("app-path-routes-manifest.json", (m: Record<string, string>) => { m["/[locale]/new/page"] = "/[locale]/new"; });
    expect(() => listUnknownPages(app, SUPPORTED_LOCALES)).toThrow(/\/\[locale\]\/new: a page that would be/);
    writeNextBuild(dir);
    edit("routes-manifest.json", (m: { dynamicRoutes: { page: string }[] }) => { m.dynamicRoutes = m.dynamicRoutes.filter((r) => r.page !== CATCH_ALL); });
    expect(() => listUnknownPages(app, SUPPORTED_LOCALES)).toThrow(/no such route/);
    writeNextBuild(dir);
    edit("prerender-manifest.json", (m: { routes: unknown }) => { m.routes = {}; });
    expect(() => listUnknownPages(app, SUPPORTED_LOCALES)).toThrow(/names no page/);
    writeNextBuild(dir);
    edit("prerender-manifest.json", (m: { routes: Record<string, unknown> }) => { delete m.routes["/tr/notes/first"]; });
    expect(() => listUnknownPages(app, SUPPORTED_LOCALES)).toThrow(/notes\/\[slug\]: the build has no page of it/);
  });

  it("stops when a language has no page, or one that does not say 404 and noindex", () => {
    const app = writeNextBuild(dir);
    rmSync(path.join(app, "de", `${SOURCE_PAGE}.html`));
    writeFileSync(path.join(app, "en", `${SOURCE_PAGE}.meta`), "{}");
    writeFileSync(path.join(app, "ar", `${SOURCE_PAGE}.html`), "<html></html>");
    writeFileSync(path.join(app, "ja", `${SOURCE_PAGE}.html`), '<html><head><meta name="robots" content="noindex"/></head></html>');
    expect(() => listUnknownPages(app, SUPPORTED_LOCALES)).toThrow(/(?=[\s\S]*de: the build has no)(?=[\s\S]*en: the not-found page answers 200)(?=[\s\S]*ar: the not-found page is open)(?=[\s\S]*ja: the not-found page has no place for its text)/);
  });

  it.each(SUPPORTED_LOCALES)("says the language, the heading and the way home without JavaScript: %s", (locale) => {
    const { notFound, common } = JSON.parse(readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8"));
    const row = JSON.stringify([1, ':HL["/a.css","style"]\n:HL["/b.css","style"]\n']);
    const next = `<!DOCTYPE html><html id="__next_error__"><head><title>Yula Lab</title></head><body><div hidden=""></div><script>self.__next_f.push(${row})</script></body></html>`;
    // As a browser without JavaScript reads it.
    const plain = new JSDOM(withPlainText(next, locale)).window.document;
    expect([plain.documentElement.lang, plain.documentElement.dir, plain.documentElement.id, plain.title]).toEqual([locale, locale === "ar" ? "rtl" : "ltr", "__next_error__", `${notFound.title} · Yula Lab`]);
    expect([...plain.querySelectorAll("noscript h1")].map((h) => h.textContent)).toEqual([notFound.title]);
    expect([...plain.querySelectorAll("noscript a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([[common.home, localePath(locale)]]);
    expect([...plain.querySelectorAll("noscript link")].map((l) => l.getAttribute("href"))).toEqual(["/a.css", "/b.css"]);
    expect(hasPlainText(withPlainText(next, locale), locale)).toBe(true);
    // A page of Next that looks different one day is refused, not sent without its text.
    for (const odd of [next, withPlainText(next.replace(/<title>.*<\/title>/, ""), locale), withPlainText(next.replace("<body>", ""), locale), withPlainText(next.replace("</head>", "<title>two</title></head>"), locale), withPlainText("", locale)]) expect(hasPlainText(odd, locale)).toBe(false);
    // Nothing of the page Next made is lost: its script draws the page as before.
    expect(withPlainText(next, locale).endsWith(next.slice(next.indexOf('<div hidden=""')))).toBe(true);
  });

  it("puts the answer in front of the site, once, and loads the site only when it must answer", async () => {
    writeUnknownBuild(dir, "<html>v1</html>");
    const server = path.join(dir, "server-functions/default");
    writeFileSync(path.join(server, "next-handler.mjs"), "globalThis.yl091 = (globalThis.yl091 ?? 0) + 1;\nexport const handler = async (r, env, ctx, signal) => new Response(JSON.stringify([env.name, ctx, signal]));\n");
    const source = path.join(dir, "v2.html");
    writeFileSync(source, "<html>v2</html>");
    writeUnknownPages(dir, path.join(dir, "assets"), SUPPORTED_LOCALES.map((locale) => ({ locale, source })), { [NAMED_ROUTES[0]]: ["lifeos"] });
    expect(readFileSync(path.join(server, "next-handler.mjs"), "utf8")).toContain("yl091");
    expect(readFileSync(path.join(dir, "assets", UNKNOWN_DIR, "tr.html"), "utf8")).toBe(withPlainText("<html>v2</html>", "tr"));
    const { handler } = await import(/* @vite-ignore */ path.join(server, "handler.mjs"));
    const env = { name: "e", ASSETS: { fetch: async () => new Response("file") } };
    const loaded = () => (globalThis as { yl091?: number }).yl091;
    expect((await handler(ask("/tr/x"), env, "ctx", "signal")).status).toBe(404);
    const product = (name: string) => ask(`/tr/projects/${name}`, { routes: JSON.stringify([{ route: NAMED_ROUTES[0] }, { route: CATCH_ALL }]) });
    expect((await handler(product("x"), env, "ctx", "signal")).status).toBe(404);
    expect(loaded()).toBeUndefined();
    expect(await (await handler(product("lifeos"), env, "ctx", "signal")).json()).toEqual(["e", "ctx", "signal"]);
    expect(await (await handler(ask("/tr/x", { rsc: "1" }), env, "ctx", "signal")).json()).toEqual(["e", "ctx", "signal"]);
    expect(loaded()).toBe(1);
  });
});

describe("the deploy guard", () => {
  const html = "<html><head><title>x</title></head><body>404</body></html>";
  const problems = (on = true, page: (url: string) => string | null = () => html, urls: string[] = []) => unknownAddressProblems(dir, page, { locales: SUPPORTED_LOCALES, on, urls });
  beforeEach(() => writeUnknownBuild(dir, html));

  it("lets the finished build through, and refuses it when the switch is off", () => {
    expect(problems()).toEqual([]);
    expect(problems(false)).toEqual([expect.stringMatching(/although that is switched off/)]);
    rmSync(path.join(dir, "assets", UNKNOWN_DIR), { recursive: true });
    expect(problems(false)).toHaveLength(1);
    writeFileSync(path.join(dir, "server-functions/default/handler.mjs"), "export const handler = 0;\n");
    // The server part of the build before is still there, and the guard of YL-093 would look at that one.
    expect(problems(false)).toHaveLength(1);
    rmSync(path.join(dir, "server-functions/default/next-handler.mjs"));
    expect(problems(false)).toEqual([]);
  });

  it("refuses a missing, an additional and another page", () => {
    writeFileSync(path.join(dir, "assets", UNKNOWN_DIR, "sv.html"), html);
    expect(problems()).toEqual([expect.stringMatching(/not exactly one per language/)]);
    rmSync(path.join(dir, "assets", UNKNOWN_DIR, "sv.html"));
    rmSync(path.join(dir, "assets", UNKNOWN_DIR, "de.html"));
    expect(problems()).toEqual([expect.stringMatching(/not exactly one per language/)]);
    writeUnknownBuild(dir, html);
    // The page without its plain text is not the file.
    writeFileSync(path.join(dir, "assets", UNKNOWN_DIR, "fr.html"), html);
    expect(problems()).toEqual([expect.stringMatching(/not the one of this build: fr /)]);
    writeUnknownBuild(dir, html);
    expect(problems(true, (url) => (url === `/de/${SOURCE_PAGE}` ? "other" : html))).toEqual([expect.stringMatching(/not the one of this build: de /)]);
    expect(problems(true, () => null)).toEqual([expect.stringMatching(/not the one of this build/)]);
  });

  it("refuses a server part that does not know a page of the build", () => {
    expect(problems(true, () => html, ["/tr", "/tr/projects/lifeos"])).toEqual([expect.stringMatching(/does not answer unknown addresses/)]);
  });

  it("refuses a server part without the answer, with an older one, or without the site behind it", () => {
    for (const file of ["handler.mjs", "unknown-answer.mjs", "next-handler.mjs"]) {
      writeUnknownBuild(dir, html);
      writeFileSync(path.join(dir, "server-functions/default", file), "");
      expect(problems(), file).toEqual([expect.stringMatching(/does not answer unknown addresses/)]);
      rmSync(path.join(dir, "server-functions"), { recursive: true });
    }
    expect(existsSync(path.join(dir, "assets"))).toBe(true);
  });
});
