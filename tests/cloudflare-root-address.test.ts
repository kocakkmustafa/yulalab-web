import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { copyStaticPages, plainPrerender } from "../scripts/cloudflare-static-config.mjs";
import {
  heldBack,
  listRootAddresses,
  ROOT_AT_ADDRESS,
  ROOT_GROUPS,
  rootAddresses,
  rootAddressProblems,
} from "../scripts/cloudflare-root-address.mjs";
import { ROOT_STATIC_PAGES } from "../scripts/cloudflare-root-pages.mjs";
import { projects } from "../src/data/projects";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { goodRootPage, writeRootPage, writeRootPages } from "./helpers/root-pages";

// YL-039, YL-LANG: English pages as files at the address without a language. What a group does runs with groups given by hand.
// The line that offers another language: tests/language-line.test.ts.

const others = SUPPORTED_LOCALES.filter((l) => l !== "en");
const ALL = Object.keys(ROOT_GROUPS);
const legal = [...ROOT_GROUPS.legal];
const page = goodRootPage("/privacy");
const temp = () => mkdtempSync(path.join(tmpdir(), "cf-root-own-"));

function build() {
  const app = writeRootPages(temp());
  for (const url of [...ROOT_GROUPS.products, ...ROOT_GROUPS.contact]) writeRootPage(app, url);
  writeRootPage(app, "", "<html>home</html>");
  const pages = others.flatMap((l) => rootAddresses(ALL).map((url) => ({ url: `/${l}${url}` })));
  return { app, options: { pages, isPlain: plainPrerender } };
}

describe("the switch", () => {
  it("is on for the legal, support and product pages the project list and the contact page; the home page has no switch", () => {
    expect(ROOT_AT_ADDRESS).toEqual(["legal", "products", "contact"]);
    expect([...rootAddresses()].sort()).toEqual([
      "/accessibility", "/contact", "/delete-account/lifeos", "/delete-account/motion", "/privacy", "/privacy/braavolabs",
      "/privacy/burunfarki", "/privacy/lifeos", "/privacy/motion", "/projects", "/projects/braavolabs", "/projects/choreia",
      "/projects/gravita", "/projects/jablab", "/projects/lifeos", "/projects/lissom", "/projects/ostinato", "/support", "/terms",
    ]);
    expect(rootAddresses()).not.toContain("/");
    expect(ROOT_GROUPS.contact).toEqual(["/contact"]);
    expect(rootAddresses([])).toEqual([]);
    expect(heldBack()).toEqual([]);
    expect(heldBack(["legal", "products"])).toEqual(["/contact"]);
    expect(heldBack([]).sort()).toEqual([...rootAddresses(ALL)].sort());
  });

  it("knows the legal and support pages and every product page, not the home page, and no other name", () => {
    expect([...ROOT_GROUPS.legal, "/projects"].sort()).toEqual(Object.keys(ROOT_STATIC_PAGES).sort());
    expect([...ROOT_GROUPS.products].sort()).toEqual(["/projects", ...projects.map((p) => `/projects/${p.slug}`)].sort());
    expect(rootAddresses(ALL)).not.toContain("/");
    expect(() => rootAddresses(["Legal"])).toThrow(/no group Legal/);
  });

  it("off, writes nothing; on, writes exactly the pages of the group", () => {
    const { app, options } = build();
    expect(listRootAddresses(app, { ...options, groups: [] })).toEqual([]);
    const out = temp();
    const own = listRootAddresses(app, { ...options, groups: ["legal"] });
    copyStaticPages(app, out, own);
    const written = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".html"));
    expect(written.map((f) => `/${f.replace(/\.html$/, "")}`).sort()).toEqual([...legal].sort());
    expect(() => copyStaticPages(app, out, own)).toThrow(/overwrite/);
  });

  it("refuses a page that is missing, moves on, breaks a rule or has no counterpart", () => {
    const { app, options } = build();
    rmSync(path.join(app, "en/terms.html"));
    writeRootPage(app, "/support", undefined, JSON.stringify({ status: 307, headers: { location: "/contact" } }));
    writeRootPage(app, "/privacy", page.replace("<h1>", "<input><h1>"));
    writeRootPage(app, "/projects/lifeos", goodRootPage("/projects/lifeos").replace("<h1>", "<input><h1>"));
    writeRootPage(app, "/projects/ostinato", goodRootPage("/projects/ostinato").replace("<h1>", "<form></form><h1>"));
    const pages = options.pages.filter((p) => p.url !== "/ja/accessibility");
    let said = "";
    try { listRootAddresses(app, { ...options, pages, groups: ALL }); } catch (e) { said = (e as Error).message; }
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
  it("the guards refuse another text, a missing file, and any such file while the switch is off; the home page is always one", () => {
    const { app, options } = build();
    const assets = temp();
    const worker = (url: string) => {
      const built = path.join(app, `en${url === "/" ? "" : url}.html`);
      return existsSync(built) ? readFileSync(built, "utf8") : null;
    };
    const home = { file: "index.html", source: "en.html", url: "/" };
    expect(rootAddressProblems(assets, worker, [])).toEqual([expect.stringMatching(/ \/ is switched on.*missing/)]);
    copyStaticPages(app, assets, [home]);
    expect(rootAddressProblems(assets, worker, [])).toEqual([]);
    copyStaticPages(app, assets, listRootAddresses(app, { ...options, groups: ["legal"] }));
    expect(rootAddressProblems(assets, worker, ["legal"])).toEqual([]);
    expect(rootAddressProblems(assets, worker, [])).toHaveLength(legal.length);
    expect(rootAddressProblems(assets, worker, [])[0]).toMatch(/at its own address/);

    for (const [name, url] of [["terms.html", "/terms"], ["index.html", "/"]]) {
      const at = path.join(assets, name);
      const good = readFileSync(at, "utf8");
      for (const text of [good.replace("</html>", "!</html>"), `${good}\n`, ""]) {
        writeFileSync(at, text);
        expect(rootAddressProblems(assets, worker, ["legal"])).toEqual([`build: the file ${url} is not the page of the Worker (YL-039)`]);
      }
      writeFileSync(at, good);
      expect(rootAddressProblems(assets, (u) => (u === url ? null : worker(u)), ["legal"])).toHaveLength(1);
    }
    rmSync(path.join(assets, "terms.html"));
    expect(rootAddressProblems(assets, worker, ["legal"])).toEqual([expect.stringMatching(/\/terms is switched on.*missing/)]);
    mkdirSync(path.join(assets, "projects"), { recursive: true });
    writeFileSync(path.join(assets, "projects/lifeos.html"), "x");
    expect(rootAddressProblems(assets, worker, ["legal"])).toHaveLength(2);
  });
});
