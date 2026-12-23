import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  assertAssetFolder,
  buildRedirectsFile,
  copyStaticPages,
  listTurkishPages,
  STATIC_PAGE_WORKER_ONLY,
  writeReadyFiles,
} from "../scripts/cloudflare-static-config.mjs";
import { TURKISH_STATIC_PAGES, turkishListProblems, turkishPageProblems, withLanguageLinks } from "../scripts/cloudflare-turkish-pages.mjs";
import { LOCALE_LABELS, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { goodTurkishPage, writeTurkishPage, writeTurkishPages } from "./helpers/turkish-pages";

// YL-032 slice a: the Turkish pages that may be served without the Worker are an explicit list.
// e2e/turkish-ready-pages.spec.ts runs the same page rules on the pages of a real build.

const root = path.resolve(__dirname, "..");
const listed = Object.keys(TURKISH_STATIC_PAGES);
const appDir = () => writeTurkishPages(mkdtempSync(path.join(tmpdir(), "cf-tr-app-")));

let redirectsFile: string;
beforeAll(async () => {
  const config = (await import("../next.config.mjs")).default;
  redirectsFile = buildRedirectsFile(await config.redirects!());
});

describe("the list", () => {
  it("is exactly these pages", () => {
    expect(listed).toEqual([
      "/accessibility", "/delete-account/lifeos", "/delete-account/motion", "/privacy", "/privacy/braavolabs",
      "/privacy/burunfarki", "/privacy/lifeos", "/privacy/motion", "/projects", "/support", "/terms",
    ]);
    expect(Object.isFrozen(TURKISH_STATIC_PAGES)).toBe(true);
  });

  it("names every legal and support page of the source, so a new one needs a decision here", () => {
    const app = path.join(root, "src/app/[locale]");
    const pages = readdirSync(app, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith("/page.tsx")).map((f) => `/${path.dirname(f)}`);
    const legal = pages.filter((p) => /^\/(privacy|delete-account|terms|support|accessibility)(\/|$)/.test(p));
    expect(legal.sort()).toEqual(listed.filter((p) => p !== "/projects"));
    // On a preview every page is noindex, so a page's own robots rule is looked for in its source.
    for (const p of listed) expect(readFileSync(path.join(app, p, "page.tsx"), "utf8")).not.toMatch(/\brobots\b/);
  });

  it("covers the target of each old Turkish address, except /lab and pictures", () => {
    const old = redirectsFile.split("\n").filter((l) => l.startsWith("/"))
      .filter((l) => !(SUPPORTED_LOCALES as readonly string[]).includes(l.split("/")[1]))
      .filter((l) => !l.includes("opengraph-image"));
    expect(old.sort()).toEqual([
      "/case-studies /lab 307", // target is a Lab experiment page: Worker only, slice b
      "/case-studies/* /lab 307",
      "/delete-account/braavolabs https://www.braavolabs.com/legal/account-deletion 308",
      "/privacy/ostinato /privacy/motion 308",
      "/projects/burunfarki /projects 308",
    ]);
    expect(listed).toEqual(expect.arrayContaining(["/privacy/motion", "/projects"]));
    expect(listed).not.toContain("/lab");
  });

  it.each([
    "/data-request/verify", "/motion/consent", "/", "", "/index", "/tr", "/tr/privacy", "/en/privacy", "/links", "/api/health",
    "/studio", "/contact", "/consulting", "/start", "/lab", "/prototype/contact", "/notes", "/projects/lifeos",
    "/privacy/", "/privacy/../data-request/verify", "/privacy/%2e%2e", "/Privacy", "/privacy/a/b", "/privacy.html", "//privacy",
    "/privacy/index", "/privacy/verify", "/delete-account/confirm", "/privacy/consent",
  ])("refuses %j even when someone adds it", (url) => {
    expect(turkishListProblems([url], () => false)).toHaveLength(1);
    expect(() => listTurkishPages(appDir(), { allow: { ...TURKISH_STATIC_PAGES, [url]: "page" } })).toThrow(/outside the areas/);
  });

  it("refuses an address that a redirect owns", () => {
    expect(() => listTurkishPages(appDir(), { redirectsFile, allow: { "/privacy/ostinato": "main" } })).toThrow(/_redirects rule owns/);
    expect(listTurkishPages(appDir(), { redirectsFile }).pages).toHaveLength(listed.length);
  });

  it("never holds the two private verification paths, and the asset check stops them on its own", () => {
    for (const secret of ["data-request/verify", "motion/consent"]) {
      expect(STATIC_PAGE_WORKER_ONLY).toContain(secret);
      expect(listed.filter((p) => p.includes(secret))).toEqual([]);
      const app = appDir();
      writeTurkishPage(app, `/${secret}`);
      const { pages, unlisted } = listTurkishPages(app, { redirectsFile });
      expect(pages.map((p) => p.url)).toEqual(listed);
      expect(unlisted).toEqual([`/${secret}`]);
      const forced = [{ file: `${secret}.html`, url: `/${secret}` }];
      const out = mkdtempSync(path.join(tmpdir(), "cf-tr-out-"));
      copyStaticPages(path.join(app, "tr"), out, forced);
      expect(() => assertAssetFolder(out, forced)).toThrow(/must reach the Worker/);
    }
  });
});

describe("the pages of a build", () => {
  it("writes exactly the list, and only where a visitor cannot open it; a new page stays out by itself", () => {
    const app = appDir();
    writeTurkishPage(app, "/privacy/newapp");
    writeTurkishPage(app, "/contact");
    const { pages, unlisted } = listTurkishPages(app, { redirectsFile });
    expect(unlisted).toEqual(["/contact", "/privacy/newapp"]);
    const out = mkdtempSync(path.join(tmpdir(), "cf-tr-out-"));
    const others = SUPPORTED_LOCALES.filter((l) => l !== "tr");
    const targets = others.flatMap((l) => listed.map((p) => ({ url: `/${l}${p}` })));
    expect(() => writeReadyFiles(app, out, pages, targets.slice(1), LOCALE_LABELS)).toThrow(/no ready page behind.*\/en\/accessibility/);
    expect(readdirSync(out)).toEqual([]);
    writeReadyFiles(app, out, pages, targets, LOCALE_LABELS);
    assertAssetFolder(out, []);
    const files = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".html"));
    expect(files.map((f) => f.replace(/^cdn-cgi\/_yula_ready(.*)\.html$/, "$1")).sort()).toEqual(listed);

    const html = readFileSync(path.join(out, "cdn-cgi/_yula_ready/privacy/lifeos.html"), "utf8");
    const nav = html.match(/<body><nav [\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(html.replace(nav, "<body>")).toBe(goodTurkishPage("/privacy/lifeos"));
    expect([...nav.matchAll(/<a href="([^"]*)" hreflang="([^"]*)"/g)].map((m) => [m[1], m[2]]))
      .toEqual(others.map((l) => [`/${l}/privacy/lifeos`, l]));
    expect(turkishPageProblems(html, "/privacy/lifeos")).toEqual([]);
    expect(nav).toContain("padding:8rem"); // below the fixed 120px header, or the links cannot be clicked
    expect(nav).toMatch(/<script>[^<]*location\.pathname!==p[^<]*n\.remove\(\)[^<]*<\/script><\/nav>$/);
    expect(() => withLanguageLinks("<p>x</p>", "/terms", LOCALE_LABELS)).toThrow(/one body tag/);
  });

  it("fails when a listed page is missing, or does not answer a plain 200", () => {
    const app = appDir();
    rmSync(path.join(app, "tr/terms.html"));
    writeTurkishPage(app, "/support", undefined, JSON.stringify({ status: 307, headers: { location: "/contact" } }));
    writeTurkishPage(app, "/privacy", undefined, JSON.stringify({ headers: { "set-cookie": "a=1" } }));
    const run = () => listTurkishPages(app, { redirectsFile });
    expect(run).toThrow(/\/terms: the build has no such page/);
    expect(run).toThrow(/\/support: not a plain 200/);
    expect(run).toThrow(/\/privacy: not a plain 200/);
  });

  it("fails when a listed page breaks a page rule", () => {
    const app = appDir();
    writeTurkishPage(app, "/delete-account/motion", goodTurkishPage("/delete-account/motion").replace("<h1>", "<form></form><h1>"));
    expect(() => listTurkishPages(app, { redirectsFile })).toThrow(/^Turkish ready pages refused:\n {2}\/delete-account\/motion: holds a form$/);
  });

  it("both builds and both profiles have the ready files switched on", () => {
    for (const f of ["package.json", "scripts/cloudflare-profile.mjs"]) {
      expect(readFileSync(path.join(root, f), "utf8")).toContain("--turkish-pages");
    }
    for (const f of ["wrangler.jsonc", "wrangler.production.jsonc"]) {
      expect(readFileSync(path.join(root, f), "utf8")).toContain('"main": "scripts/cloudflare-worker.mjs"');
    }
    // Still no file at a page's own address.
    expect(existsSync(path.join(root, "public/privacy.html"))).toBe(false);
  });
});

describe("page rules: one mutation of a good page breaks exactly one rule", () => {
  const good = goodTurkishPage("/privacy");
  const inMain = (html: string) => good.replace("<h1>", `${html}<h1>`);
  const body = "Metin burada. ".repeat(60);

  it("accepts the good page", () => {
    expect(turkishPageProblems(good, "/privacy")).toEqual([]);
    expect(turkishPageProblems(inMain('<img src="/brand/logo@2x.png"/>'), "/privacy")).toEqual([]);
  });

  const mutations: [string, string, RegExp][] = [
    ["another language", good.replace('lang="tr"', 'lang="en"'), /language/],
    ["an empty title", good.replace(/<title>.*<\/title>/, "<title> </title>"), /no title/],
    ["no heading", good.replace(/<h1>.*<\/h1>/, "<h1><span></span></h1>"), /no heading/],
    ["text that only script holds", good.replace(body, `<script>"${body}"</script>`), /main text under/],
    ["text that only a template holds", good.replace(body, `<template>${body}</template>`), /main text under/],
    ["a late streamed part", inMain('<div hidden id="S:0">x</div>'), /only with script/],
    ["text hidden until script runs", inMain('<div style="opacity:0;transform:none">x</div>'), /only with script/],
    ["a client-only part", inMain('<template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING"></template>'), /only with script/],
    ["contact only in the footer", good.replace(/<a href="mailto[^>]*KVKK">.*?<\/a>/, ""), /no contact address/],
    ["a canonical link of another page", good.replace("yulalab.com/privacy", "yulalab.com/en/privacy"), /canonical/],
    ["a canonical link of another host", good.replace("https://yulalab.com/privacy", "https://x.workers.dev/privacy"), /canonical/],
    ["no canonical link", good.replace(/<link rel="canonical"[^>]*>/, ""), /canonical/],
    ["two canonical links", good.replace(/(<link rel="canonical"[^>]*>)/, "$1$1"), /canonical/],
    ["a form", inMain('<form action="/api/data-request"></form>'), /holds a form/],
    ["an input without a form", inMain('<input name="email">'), /holds a form/],
    ["a choice in the main text", inMain("<select></select>"), /holds a form/],
    ["a nonce", good.replace("<script>", '<script nonce="abc">'), /nonce/],
    ["a link to a verification page", inMain('<a href="/data-request/verify">x</a>'), /verification address/],
    ["a token in a link", inMain('<a href="/x?a=1&amp;token=abc">x</a>'), /verification address/],
    ["a cookie", good.replace("<title>", '<meta http-equiv="set-cookie" content="a=1"><title>'), /cookie/],
    ["a timed move", good.replace("<title>", '<meta http-equiv="refresh" content="0"><title>'), /moves the visitor/],
    ["somebody's e-mail address", good.replace("self.x=1", 'self.x="ayse@example.com"'), /e-mail address outside/],
    ["a Lab experiment", inMain('<section data-testid="lab-demos"></section>'), /Lab experiment/],
    ["text that only noscript holds", good.replace(body, `<noscript>${body}</noscript>`), /main text under/],
    ["a part still waiting for script", inMain("<!--$?-->"), /only with script/],
    ["a part that failed on the server", inMain("<!--$!-->"), /only with script/],
    ["a late part outside the main text", good.replace("<footer>", '<div hidden id="S:0">x</div><footer>'), /only with script/],
    ["text made invisible", inMain('<div style="visibility:hidden">x</div>'), /only with script/],
    ["text not displayed", inMain('<div style="display:none">x</div>'), /only with script/],
    ["a text field", inMain("<textarea></textarea>"), /holds a form/],
    ["a frame", inMain("<iframe></iframe>"), /holds a form/],
    ["a form inside noscript", inMain("<noscript><form></form></noscript>"), /holds a form/],
    ["a button that sends", inMain('<button formAction="/x">x</button>'), /holds a form/],
    ["editable text", inMain('<p contentEditable="true">x</p>'), /holds a form/],
    ["a link to the consent page", inMain('<a href="/motion/consent">x</a>'), /verification address/],
    ["an encoded verification address", inMain('<a href="/data-request%2Fverify">x</a>'), /verification address/],
    ["a code in a link", inMain('<a href="/x?code=1">x</a>'), /verification address/],
    ["a session in a link", inMain('<a href="/x?session=1">x</a>'), /verification address/],
    ["a signature in a link", inMain('<a href="/x?signature=1">x</a>'), /verification address/],
    ["a token in the page data", good.replace("self.x=1", 'self.x="/x?a=1\\u0026access_token=1"'), /verification address/],
    ["an encoded e-mail address", inMain('<a href="mailto:ayse%40example.com">x</a>'), /e-mail address outside/],
    ["robots none", good.replace("<title>", '<meta name="robots" content="none"/><title>'), /noindex/],
    ["noindex", good.replace("<title>", '<meta name="robots" content="noindex, nofollow"/><title>'), /noindex/],
  ];
  it.each(mutations)("%s", (_, html, problem) => {
    expect(html).not.toBe(good);
    const found = turkishPageProblems(html, "/privacy");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(problem);
  });

  describe("the deletion form with the forms open (YL-110)", () => {
    const url = "/delete-account/lifeos";
    const field = '<input id="e" type="email" required="" name="email"/>';
    const form = `<div class="mt-8" data-account-deletion-request="true" data-product="lifeos"><h3>Talep</h3><form method="post" noValidate="" class="mt-4"><label>E-posta</label>${field}<button type="submit" disabled="">Gönder</button></form></div>`;
    const withForm = (html: string, page = url) => turkishPageProblems(goodTurkishPage(page).replace("</main>", `${html}</main>`), page);

    it("may stand on its own page", () => {
      expect(withForm(form)).toEqual([]);
      expect(withForm(form.replace('product="lifeos"', 'product="motion"'), "/delete-account/motion")).toEqual([]);
    });
    it.each<[string, string, string?]>([
      ["on another page", form, "/privacy/lifeos"],
      ["of the other product", form.replace('product="lifeos"', 'product="motion"')],
      ["a second time", form + form],
      ["with a second field", form.replace(field, `${field}<input name="name"/>`)],
      ["with a filled-in field", form.replace('name="email"', 'name="email" value="x"')],
      ["with a text field", form.replace(field, `${field}<textarea></textarea>`)],
      ["with an address of its own", form.replace('method="post"', 'method="post" action="/x"')],
      ["with a button that sends elsewhere", form.replace("<button", '<button formAction="/x"')],
      ["beside the marked part, not in it", form.replace("<form", "</div><section><form").replace("</form></div>", "</form></section>")],
      ["with an address of its own, written with blanks", form.replace('method="post"', 'method="post" action = "/x"')],
      ["with a filled field, written with blanks", form.replace('name="email"', 'name="email" value = "a"')],
      ["without the mark of the deletion form", form.replace(' data-account-deletion-request="true"', "")],
    ])("is refused %s", (_name, html, page) => {
      expect(withForm(html, page)).toEqual([expect.stringMatching(/holds a form/)]);
    });
    it("what lies in it is still judged", () => {
      expect(withForm(form.replace("Gönder", "ayse@example.com"))).toEqual([expect.stringMatching(/e-mail address outside/)]);
    });
  });

  it("accepts noindex only on a preview build, and a footer contact only where the list says so", () => {
    expect(turkishPageProblems(mutations.at(-1)![1], "/privacy", { preview: true })).toEqual([]);
    const footerOnly = mutations.find(([name]) => name === "contact only in the footer")![1];
    expect(turkishPageProblems(footerOnly, "/privacy", { contact: "page" })).toEqual([]);
    expect(turkishPageProblems(footerOnly.replace(/mailto:/g, ""), "/privacy", { contact: "page" })).toHaveLength(1);
    expect(Object.entries(TURKISH_STATIC_PAGES).filter(([, where]) => where !== "main")).toEqual([["/projects", "page"]]);
  });
});
