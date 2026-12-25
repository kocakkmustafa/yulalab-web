import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error The existing jsdom runtime has no installed declarations; this Node-only harness adds no dependency.
import { JSDOM } from "jsdom";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { plainPrerender } from "../scripts/cloudflare-static-config.mjs";
import {
  lineLanguage,
  listTurkishAddresses,
  NAMES,
  READ_HERE,
  TURKISH_AT_ADDRESS,
  TURKISH_GROUPS,
  turkishAddresses,
  turkishAddressProblems,
  withLanguageLine,
  writeTurkishAddresses,
} from "../scripts/cloudflare-turkish-address.mjs";
import { TURKISH_STATIC_PAGES } from "../scripts/cloudflare-turkish-pages.mjs";
import { projects } from "../src/data/projects";
import { LOCALE_LABELS, SUPPORTED_LOCALES } from "../src/i18n/locales";
import middleware from "../src/middleware";
import { LANGUAGE_CASES } from "./fixtures/url-matrix";
import { goodTurkishPage, writeTurkishPage, writeTurkishPages } from "./helpers/turkish-pages";

// YL-039: Turkish pages as files at their own address. The legal pages, the product pages and the project list are on; what a group does runs with groups given by hand.

const others = SUPPORTED_LOCALES.filter((l) => l !== "tr");
const ALL = Object.keys(TURKISH_GROUPS);
const legal = [...TURKISH_GROUPS.legal];
const page = goodTurkishPage("/privacy");
const file = withLanguageLine(page, "/privacy");
const temp = () => mkdtempSync(path.join(tmpdir(), "cf-tr-own-"));

function build() {
  const app = writeTurkishPages(temp());
  for (const url of [...TURKISH_GROUPS.products, ...TURKISH_GROUPS.contact]) writeTurkishPage(app, url);
  const pages = others.flatMap((l) => turkishAddresses(ALL).map((url) => ({ url: `/${l}${url}` })));
  return { app, options: { pages, isPlain: plainPrerender } };
}

describe("the switch", () => {
  it("is on for the legal, support and product pages and the project list, not for the home page", () => {
    expect(TURKISH_AT_ADDRESS).toEqual(["legal", "products"]);
    expect([...turkishAddresses()].sort()).toEqual([
      "/accessibility", "/delete-account/lifeos", "/delete-account/motion", "/privacy", "/privacy/braavolabs",
      "/privacy/burunfarki", "/privacy/lifeos", "/privacy/motion", "/projects", "/projects/braavolabs", "/projects/choreia",
      "/projects/gravita", "/projects/jablab", "/projects/lifeos", "/projects/lissom", "/projects/ostinato", "/support", "/terms",
    ]);
    expect(turkishAddresses()).not.toContain("/");
    expect(turkishAddresses()).not.toContain("/contact"); // YL-091: built, waits for the founder's yes
    expect(TURKISH_GROUPS.contact).toEqual(["/contact"]);
    expect(turkishAddresses([])).toEqual([]);
  });

  it("knows the legal and support pages and every product page, not the home page, and no other name", () => {
    expect([...TURKISH_GROUPS.legal, "/projects"].sort()).toEqual(Object.keys(TURKISH_STATIC_PAGES).sort());
    expect([...TURKISH_GROUPS.products].sort()).toEqual(["/projects", ...projects.map((p) => `/projects/${p.slug}`)].sort());
    expect(turkishAddresses(ALL)).not.toContain("/");
    expect(() => turkishAddresses(["Legal"])).toThrow(/no group Legal/);
  });

  it("off, writes nothing; on, writes exactly the pages of the group", () => {
    const { app, options } = build();
    expect(listTurkishAddresses(app, { ...options, groups: [] })).toEqual([]);
    const out = temp();
    const own = listTurkishAddresses(app, { ...options, groups: ["legal"] });
    writeTurkishAddresses(app, out, own);
    const written = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".html"));
    expect(written.map((f) => `/${f.replace(/\.html$/, "")}`).sort()).toEqual([...legal].sort());
    expect(() => writeTurkishAddresses(app, out, own)).toThrow(/EEXIST/);
  });

  it("refuses a page that is missing, moves on, breaks a rule or has no counterpart", () => {
    const { app, options } = build();
    rmSync(path.join(app, "tr/terms.html"));
    writeTurkishPage(app, "/support", undefined, JSON.stringify({ status: 307, headers: { location: "/contact" } }));
    writeTurkishPage(app, "/privacy", page.replace("<h1>", "<input><h1>"));
    writeTurkishPage(app, "/projects/lifeos", goodTurkishPage("/projects/lifeos").replace("<h1>", "<input><h1>"));
    writeTurkishPage(app, "/projects/ostinato", goodTurkishPage("/projects/ostinato").replace("<h1>", "<form></form><h1>"));
    const pages = options.pages.filter((p) => p.url !== "/ja/accessibility");
    let said = "";
    try { listTurkishAddresses(app, { ...options, pages, groups: ALL }); } catch (e) { said = (e as Error).message; }
    expect(said.split("\n").slice(1).map((l) => l.trim())).toEqual([
      "/accessibility: no ready page in ja",
      "/privacy: holds a form",
      "/support: not a plain 200 page",
      "/terms: the build has no such page",
      "/projects/ostinato: holds a form", // the field of the LifeOS demo is allowed, a form is not
    ]);
  });
});

describe("the file holds the page of the Worker, letter for letter", () => {
  it("adds one block after the body tag and changes nothing else", () => {
    expect(file).not.toBe(page);
    expect(file.replace(/<nav [\s\S]*?<\/nav>/, "")).toBe(page);
    expect(() => withLanguageLine("<p>x</p>", "/terms")).toThrow(/one body tag/);
    expect({ tr: "Türkçe", ...NAMES }).toEqual(LOCALE_LABELS);
    expect(Object.keys(READ_HERE)).toEqual(Object.keys(NAMES));
  });

  it("the guards refuse another text, a missing file, a missing or changed line, and any such file while the switch is off", () => {
    const { app, options } = build();
    const assets = temp();
    const worker = (url: string) => (existsSync(path.join(app, `tr${url}.html`)) ? readFileSync(path.join(app, `tr${url}.html`), "utf8") : null);
    expect(turkishAddressProblems(assets, worker, [])).toEqual([]);
    writeTurkishAddresses(app, assets, listTurkishAddresses(app, { ...options, groups: ["legal"] }));
    expect(turkishAddressProblems(assets, worker, ["legal"])).toEqual([]);
    expect(turkishAddressProblems(assets, worker, [])).toHaveLength(legal.length);
    expect(turkishAddressProblems(assets, worker, [])[0]).toMatch(/at its own address/);

    const terms = path.join(assets, "terms.html");
    const good = readFileSync(terms, "utf8");
    const only = (text: string) => {
      writeFileSync(terms, text);
      expect(turkishAddressProblems(assets, worker, ["legal"])).toEqual([expect.stringMatching(/\/terms is not the page of the Worker plus the line/)]);
    };
    only(good.replace("Metin burada.", "Metin burada!"));
    only(worker("/terms")!);
    only(good.replace("Read this page in English", "Read this"));
    only(good.replace("</nav>", "<b>x</b></nav>"));
    writeFileSync(terms, good);
    expect(turkishAddressProblems(assets, (url) => (url === "/terms" ? null : worker(url)), ["legal"])).toHaveLength(1);
    rmSync(terms);
    expect(turkishAddressProblems(assets, worker, ["legal"])).toEqual([expect.stringMatching(/\/terms is switched on.*missing/)]);
    mkdirSync(path.join(assets, "projects"), { recursive: true });
    writeFileSync(path.join(assets, "projects/lifeos.html"), "x");
    expect(turkishAddressProblems(assets, worker, ["legal"])).toHaveLength(2);
    writeFileSync(path.join(assets, "index.html"), "x");
    expect(turkishAddressProblems(assets, worker, ["legal"])).toEqual(expect.arrayContaining([expect.stringMatching(/ \/ is a file/)]));
  });
});

describe("the line", () => {
  const open = (languages: string[], cookie = "", html = file) => {
    const dom = new JSDOM(html, {
      url: "https://yulalab.com/privacy",
      runScripts: "dangerously",
      beforeParse(window: Window) {
        Object.defineProperty(window.navigator, "languages", { value: languages });
        if (cookie) window.document.cookie = `NEXT_LOCALE=${cookie}`;
      },
    });
    const nav = dom.window.document.querySelector<HTMLElement>("nav[data-turkish-file]")!;
    const links = [...nav.querySelectorAll("a")];
    const result = { hidden: nav.hidden, links: links.map((a) => [a.getAttribute("href"), a.lang, a.dir, a.textContent]), first: nav === dom.window.document.body.firstElementChild };
    dom.window.close();
    return result;
  };

  it.each(others)("%s: one line in that language, to the same page", (l) => {
    const line = [`/${l}/privacy`, l, l === "ar" ? "rtl" : "ltr", READ_HERE[l]];
    expect(open([l])).toEqual({ hidden: false, links: [line], first: true });
    expect(open(["tr-TR"], l).links).toEqual([line]); // the saved choice comes first
  });

  it("nothing for a Turkish reader, by browser or by choice", () => {
    for (const r of [open(["tr-TR", "en"]), open(["tr"]), open(["en-US"], "tr"), open(["nl", "tr"]), open([])]) expect(r).toMatchObject({ hidden: true, links: [] });
  });

  it("without script: a plain link to every language", () => {
    const { document } = new JSDOM(file).window;
    const links = [...document.querySelectorAll("noscript a")].map((a) => [a.getAttribute("href"), a.getAttribute("hreflang"), a.textContent]);
    expect(links).toEqual(others.map((l) => [`/${l}/privacy`, l, LOCALE_LABELS[l]]));
    expect(document.querySelector("nav[data-turkish-file]")!.hasAttribute("hidden")).toBe(false);
  });

  it("names the language the Worker would have chosen", async () => {
    const lists = [...LANGUAGE_CASES.map((c) => c.acceptLanguage).filter((l) => l !== "*"), ...SUPPORTED_LOCALES,
      "es-ES", "pt-PT", "de-AT,en;q=0.5", "zh-CN", "zh-SG", "zh-Hant-HK,ja;q=0.5", "zh", "sv,fr;q=0.8"];
    for (const header of lists) {
      const response = await middleware(new NextRequest("https://yulalab.com/privacy", { headers: { "accept-language": header } }));
      const to = response.headers.get("location");
      const worker = to ? new URL(to, "https://yulalab.com").pathname.split("/")[1] : "tr";
      expect([header, lineLanguage("", header.split(",").map((e) => e.split(";")[0].trim()), others)]).toEqual([header, worker]);
    }
  });

  it("on purpose, the first language counts even when a later one matches more exactly", () => {
    // The Worker answers this list in Turkish, because "tr" is an exact match and "en-GB" is not.
    expect(lineLanguage("", ["en-GB", "tr"], others)).toBe("en");
  });

  it("a made-up saved choice is not used", () => {
    expect(lineLanguage("NEXT_LOCALE=xx; a=1", ["de"], others)).toBe("de");
    expect(lineLanguage("a=1; NEXT_LOCALE=fr", ["de"], others)).toBe("fr");
    expect(lineLanguage("X_NEXT_LOCALE=fr", ["de"], others)).toBe("de");
  });
});
