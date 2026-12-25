import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addEnglishPrefixRules,
  assertAssetFolder,
  buildRedirectsFile,
  copyStaticPages,
  listStaticPages,
  PLAIN_PRERENDER_HEADERS,
  plainPrerender,
  redirectPatterns,
  STATIC_PAGE_WORKER_ONLY,
} from "../scripts/cloudflare-static-config.mjs";
import { FEED_LOCALES } from "../src/app/rss/feed";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { routing } from "../src/i18n/routing";
import { copyStaticAnswers, listStaticAnswers, STATIC_ANSWERS } from "../scripts/cloudflare-static-answers.mjs";
import { heldBack, rootAddresses } from "../scripts/cloudflare-root-address.mjs";
import { cloudflareHeaderValues } from "./helpers/cloudflare-headers-model";
import { goodRootPage, writeRootPage, writeRootPages } from "./helpers/root-pages";
import { writeNextBuild } from "./helpers/unknown-pages";

// YENI-17, YL-LANG: `cf:build` copies the prerendered HTML of the 14 languages into the Cloudflare asset folder, English at
// the address without a language and the others under their prefix, so the Worker is not invoked for them. Capability
// pages, the links alias and every redirected path must stay with the Worker.

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts", "cloudflare-static-config.mjs");
const locales = [...SUPPORTED_LOCALES];
const prefixed = locales.filter((l) => l !== "en");
/** The address and the file of a page in one language. */
const at = (l: string, rest = "") => (l === "en" ? rest || "/" : `/${l}${rest}`);

let redirectsFile: string;
beforeAll(async () => {
  const config = (await import("../next.config.mjs")).default;
  redirectsFile = buildRedirectsFile(await config.redirects!());
});

const PLAIN_META = JSON.stringify({ headers: { "x-nextjs-stale-time": "300", "x-nextjs-prerender": "1", "x-next-cache-tags": "_N_T_/x" } });

/**
 * A fake `.next/server/app` with the shapes Next writes (html + meta + rsc, route bodies, internal pages).
 * Every `.html` gets a plain `.meta` unless `metas` overrides it (null = no meta file).
 */
function fixture(extra: string[] = [], omit: string[] = [], metas: Record<string, string | null> = {}): string {
  const dir = writeNextBuild(mkdtempSync(path.join(tmpdir(), "cf-static-app-"))); // YL-091: with its lists of routes and its not-found pages
  const files = [
    "index.html", "_not-found.html", "_global-error.html", "tr.rsc", "en.rsc", "en.meta",
    ...locales.flatMap((l) => [
      `${l}.html`,
      `${l}/projects.html`,
      `${l}/projects/lifeos.html`,
      `${l}/privacy/burunfarki.html`,
      `${l}/links.html`,
      `${l}/data-request/verify.html`,
      `${l}/motion/consent.html`,
      `${l}/projects/burunfarki.html`,
      `${l}/privacy/ostinato.html`,
      `${l}/case-studies.html`,
      `${l}/case-studies/some-case.html`,
      `${l}/delete-account/braavolabs.html`,
      `${l}/_not-found.html`,
      `${l}/studio.html`,
    ]),
    "xx.html",
    "xx/projects.html",
    ...extra,
  ].filter((f) => !omit.includes(f));
  for (const f of files) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), `<!doctype html><title>${f}</title>`);
    if (!f.endsWith(".html")) continue;
    const base = f.slice(0, -".html".length);
    // Next stores a build-time redirect() as status + location in the page's .meta (real shape, /en/studio).
    const studio = /(^|\/)studio$/.test(base)
      ? JSON.stringify({ status: 307, headers: { location: `/${base.split("/")[0]}/contact`, "x-nextjs-prerender": "1" } })
      : PLAIN_META;
    const meta = base in metas ? metas[base] : studio;
    if (meta !== null) writeFileSync(path.join(dir, `${base}.meta`), meta);
  }
  for (const url of STATIC_ANSWERS) writeAnswer(dir, url);
  return dir;
}

/** The same pages in the other languages (YL-039): a build without them is refused. */
const LEGAL = prefixed.flatMap((l) => rootAddresses().map((url) => `${l}${url}.html`)).filter((f) => !f.endsWith("/privacy/burunfarki.html"));

// The `.meta` of each answer as Next 16.5.2 writes it (read from a real build, 2026-12-23).
const FEED = { "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400", "content-type": "application/rss+xml; charset=utf-8" };
const ANSWER_HEADERS: Record<string, Record<string, string>> = {
  "/robots.txt": { "cache-control": "public, max-age=0, must-revalidate", "content-type": "text/plain" },
  "/rss.xml": FEED,
  "/rss/en.xml": FEED,
  "/sitemap.xml": { "cache-control": "public, max-age=0, must-revalidate", "content-type": "application/xml" },
  "/version.json": { "content-type": "application/json" },
};
function writeAnswer(dir: string, url: string, meta: object = { status: 200, headers: { ...ANSWER_HEADERS[url], "x-next-cache-tags": "_N_T_/x" } }) {
  mkdirSync(path.dirname(path.join(dir, url)), { recursive: true });
  writeFileSync(path.join(dir, `${url}.body`), `body of ${url} \u015f\n`);
  writeFileSync(path.join(dir, `${url}.meta`), JSON.stringify(meta));
}

describe("answers that are fixed at build time (YL-039)", () => {
  it("names every feed, and robots.txt, the sitemap and the version", () => {
    const feeds = FEED_LOCALES.map((l) => (l === "tr" ? "/rss.xml" : `/rss/${l}.xml`));
    expect([...STATIC_ANSWERS]).toEqual([...feeds, "/robots.txt", "/sitemap.xml", "/version.json"].sort());
  });

  it("copies byte for byte and refuses to overwrite an existing asset", () => {
    const app = fixture();
    const out = mkdtempSync(path.join(tmpdir(), "cf-answers-"));
    const answers = listStaticAnswers(app);
    copyStaticAnswers(answers, out);
    for (const url of STATIC_ANSWERS) expect(readFileSync(path.join(out, url))).toEqual(readFileSync(path.join(app, `${url}.body`)));
    expect(() => copyStaticAnswers(answers, out)).toThrow(/overwrite an existing asset: \/robots\.txt/);
  });

  it("stops the build when an answer is no longer finished, changed its kind, or is not named", () => {
    const broken = (change: (app: string) => void) => {
      const app = fixture();
      change(app);
      return () => listStaticAnswers(app);
    };
    expect(broken((app) => rmSync(path.join(app, "sitemap.xml.body")))).toThrow(/\/sitemap\.xml: the build has no finished answer/);
    expect(broken((app) => rmSync(path.join(app, "robots.txt.meta")))).toThrow(/\/robots\.txt: the build has no finished answer/);
    expect(broken((app) => writeAnswer(app, "/version.json", { status: 404, headers: ANSWER_HEADERS["/version.json"] }))).toThrow(/\/version\.json: not a plain 200/);
    expect(broken((app) => writeAnswer(app, "/rss.xml", { status: 200, headers: { ...FEED, "set-cookie": "a=1" } }))).toThrow(/\/rss\.xml: not a plain 200.*set-cookie/);
    expect(broken((app) => writeAnswer(app, "/rss.xml", { status: 200, headers: {} }))).toThrow(/\/rss\.xml: not a plain 200/);
    expect(broken((app) => writeAnswer(app, "/rss/de.xml", { status: 200, headers: FEED }))).toThrow(/\/rss\/de\.xml: a finished answer that STATIC_ANSWERS does not name/);
  });

  it("gives each file the type and cache time of the answer, and all other headers of a file", () => {
    const out = mkdtempSync(path.join(tmpdir(), "cf-answers-"));
    const r = spawnSync(process.execPath, [script, "--out", out, "--preview", "--static-pages", writeRootPages(fixture(LEGAL))], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    const headers = readFileSync(path.join(out, "_headers"), "utf8");
    for (const url of STATIC_ANSWERS) {
      const got = cloudflareHeaderValues(headers, url);
      expect(got["content-type"], url).toEqual([ANSWER_HEADERS[url]["content-type"]]);
      expect(got["cache-control"], url).toEqual([ANSWER_HEADERS[url]["cache-control"] ?? "public, max-age=0, must-revalidate"]);
      expect(got["x-content-type-options"], url).toEqual(["nosniff"]);
      expect(got["x-robots-tag"], url).toEqual(["noindex, nofollow"]);
      expect(got["cross-origin-resource-policy"], url).toBeUndefined();
      expect(existsSync(path.join(out, url)), url).toBe(true);
    }
  });
});

describe("listStaticPages", () => {
  it("keeps the default locale the script assumes", () => {
    expect(routing.defaultLocale).toBe("en");
    expect(prefixed).toHaveLength(13);
  });

  it("lists exactly the ordinary pages of the 14 languages, English without a prefix", () => {
    const pages = listStaticPages(fixture(), { locales, redirectsFile });
    const expected = locales.flatMap((l) => [at(l), at(l, "/privacy/burunfarki"), at(l, "/projects"), at(l, "/projects/lifeos")]);
    expect(pages.map((p) => p.url).sort()).toEqual(expected.sort());
    for (const p of pages) {
      expect(p.file).toBe(p.url === "/" ? "index.html" : `${p.url.slice(1)}.html`);
      expect(p.source).toBe(/^\/(?:[a-z]{2}|es-419|pt-BR|zh-Hans)(?:\/|$)/.test(p.url) ? p.file : p.url === "/" ? "en.html" : `en/${p.file}`);
    }
  });

  it("leaves an address without a language to the Worker when it is asked to, in the other languages never", () => {
    const urls = listStaticPages(fixture(), { locales, redirectsFile, leaveOut: ["/projects"] }).map((p) => p.url);
    expect(urls).not.toContain("/projects");
    expect(urls).toEqual(expect.arrayContaining(["/projects/lifeos", "/tr/projects", "/"]));
    expect(heldBack()).toEqual([]); // today every group is on
  });

  it("never lists the former English addresses, unknown prefixes or internal pages", () => {
    const urls = listStaticPages(fixture(), { locales, redirectsFile }).map((p) => p.url);
    expect(urls.filter((u) => u === "/en" || u.startsWith("/en/"))).toEqual([]);
    expect(urls).not.toContain("/index");
    expect(urls.filter((u) => u.startsWith("/xx"))).toEqual([]);
    expect(urls.filter((u) => u.includes("/_"))).toEqual([]);
  });

  it("leaves the links alias and capability pages to the Worker in every locale", () => {
    expect(STATIC_PAGE_WORKER_ONLY).toEqual(["links", "data-request/verify", "motion/consent"]);
    const urls = listStaticPages(fixture(), { locales, redirectsFile }).map((p) => p.url);
    for (const l of locales) {
      for (const w of STATIC_PAGE_WORKER_ONLY) expect(urls).not.toContain(at(l, `/${w}`));
    }
  });

  it("never copies a page that a generated `_redirects` rule covers", () => {
    const patterns = redirectPatterns(redirectsFile);
    expect(patterns).toContain("/en/projects/burunfarki");
    expect(patterns).toContain("/en/case-studies/*");
    const urls = listStaticPages(fixture(), { locales, redirectsFile }).map((p) => p.url);
    for (const l of locales) {
      for (const r of ["projects/burunfarki", "privacy/ostinato", "case-studies", "case-studies/some-case", "delete-account/braavolabs"]) {
        expect(urls).not.toContain(at(l, `/${r}`));
      }
    }
  });

  it("copies only plain 200 prerenders: a build-time redirect, an extra header or a missing .meta stays with the Worker", () => {
    expect(PLAIN_PRERENDER_HEADERS).toEqual(["x-next-cache-tags", "x-nextjs-prerender", "x-nextjs-stale-time"]);
    const app = fixture([], [], {
      "de/projects": null,
      "fr/projects": JSON.stringify({ status: 200, headers: { "x-nextjs-prerender": "1" } }),
      "it/projects": JSON.stringify({ headers: { "x-nextjs-prerender": "1", "set-cookie": "a=1" } }),
      "ko/projects": JSON.stringify({ status: 404, headers: {} }),
    });
    const urls = listStaticPages(app, { locales, redirectsFile }).map((p) => p.url);
    for (const l of locales) expect(urls).not.toContain(at(l, "/studio"));
    expect(urls).not.toContain("/de/projects");
    expect(urls).toContain("/fr/projects");
    expect(urls).not.toContain("/it/projects");
    expect(urls).not.toContain("/ko/projects");
    expect(plainPrerender(path.join(app, "en.meta"))).toBe(true);
    expect(plainPrerender(path.join(app, "en/studio.meta"))).toBe(false);
    expect(plainPrerender(path.join(app, "de/projects.meta"))).toBe(false);
  });

  it("fails when a language has no prerendered home page", () => {
    expect(() => listStaticPages(fixture([], ["ja.html"]), { locales, redirectsFile })).toThrow(/locale\(s\): ja/);
    expect(() => listStaticPages(fixture([], ["en.html"]), { locales, redirectsFile })).toThrow(/locale\(s\): en/);
  });
});

describe("copyStaticPages", () => {
  it("copies byte for byte and refuses to overwrite an existing asset", () => {
    const app = fixture();
    const out = mkdtempSync(path.join(tmpdir(), "cf-static-out-"));
    const pages = listStaticPages(app, { locales, redirectsFile });
    expect(copyStaticPages(app, out, pages)).toBe(pages.length);
    expect(readFileSync(path.join(out, "de/projects/lifeos.html"), "utf8")).toBe(
      readFileSync(path.join(app, "de/projects/lifeos.html"), "utf8"),
    );
    const out2 = mkdtempSync(path.join(tmpdir(), "cf-static-out-"));
    mkdirSync(path.join(out2, "ar"), { recursive: true });
    writeFileSync(path.join(out2, "ar/projects.html"), "existing");
    expect(() => copyStaticPages(app, out2, pages)).toThrow(/overwrite an existing asset: ar\/projects\.html/);
    expect(readFileSync(path.join(out, "projects/lifeos.html"), "utf8")).toBe(readFileSync(path.join(app, "en/projects/lifeos.html"), "utf8"));
    expect(readFileSync(path.join(out, "index.html"), "utf8")).toBe(readFileSync(path.join(app, "en.html"), "utf8"));
    // checked before the first copy: nothing was written
    expect(existsSync(path.join(out2, "index.html"))).toBe(false);
  });
});

describe("the former English addresses", () => {
  const rules = () => addEnglishPrefixRules(redirectsFile, listStaticPages(fixture(), { locales, redirectsFile }), {});

  it("lead to the one English page in one step, with and without the last slash, and a browser keeps none of it", () => {
    const added = rules().split("\n").filter((l) => !redirectsFile.split("\n").includes(l));
    expect(added).toEqual(["/", "/privacy/burunfarki", "/projects", "/projects/lifeos"].flatMap((url) => {
      const from = `/en${url === "/" ? "" : url}`;
      return [`${from} ${url} 307`, `${from}/ ${url} 307`];
    }));
  });

  it("stand before every rule with a pattern, and no rule leads anywhere by a pattern", () => {
    const from = rules().split("\n").filter((l) => l.startsWith("/")).map((l) => l.split(" "));
    const pattern = from.map(([a]) => a.includes("*"));
    expect(pattern.lastIndexOf(false)).toBeLessThan(pattern.indexOf(true));
    expect(from.filter(([, to]) => to.includes(":splat"))).toEqual([]);
    // Turkish stays where it is: nothing sends /tr to the root.
    expect(from.filter(([a, to]) => /^\/tr(\/|$)/.test(a) && !/^(\/tr\/|https:\/\/www\.braavolabs\.com\/)/.test(to))).toEqual([]);
  });

  it("stops before the limit of the host", () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ source: `en/x${i}.html`, url: `/x${i}` }));
    expect(() => addEnglishPrefixRules(redirectsFile, many)).toThrow(/too many static redirects/);
  });
});

describe("assertAssetFolder", () => {
  const setup = (extra: string[]) => {
    const app = fixture();
    const out = mkdtempSync(path.join(tmpdir(), "cf-static-assets-"));
    for (const f of ["_next/static/chunks/app/api/health/route.js", "cdn-cgi/_next_cache/b/en.cache", "brand/logo.svg", ...extra]) {
      mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
      writeFileSync(path.join(out, f), "x");
    }
    const pages = listStaticPages(app, { locales, redirectsFile });
    copyStaticPages(app, out, pages);
    return () => assertAssetFolder(out, pages);
  };

  it("accepts the copied pages, static files and OpenNext's cache folder", () => {
    expect(setup([])).not.toThrow();
  });

  it.each([
    "api/health",
    "api/x.json",
    "data-request/verify",
    "en/data-request/verify.html",
    "de/motion/consent/index.txt",
    "links.html",
    "en/links",
    "en.html",
    "brand/page.html",
    "en/projects.html",
  ])("fails on %s", (f) => {
    expect(setup([f])).toThrow(/must reach the Worker or unexpected HTML/);
  });
});

describe("cloudflare-static-config.mjs --static-pages", () => {
  const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("writes _headers, _redirects and the pages of every language into --out", () => {
    const app = writeRootPages(fixture(LEGAL));
    const out = mkdtempSync(path.join(tmpdir(), "cf-static-cli-"));
    const r = run(["--out", out, "--preview", "--static-pages", app]);
    expect(r.status, r.stderr).toBe(0);
    // YL-032: the list is checked in every build, copied only with the switch.
    expect(r.stdout).toMatch(/root pages: 11 on the list are complete, NOT copied/);
    // YL-039: the legal, support and product pages and the project list lie at their own address, the home page as well (YL-LANG).
    expect(rootAddresses().filter((url) => !existsSync(path.join(out, `${url}.html`)))).toEqual([]);
    expect(existsSync(path.join(out, "projects.html"))).toBe(true);
    expect(readFileSync(path.join(out, "index.html"), "utf8")).toBe(readFileSync(path.join(app, "en.html"), "utf8"));
    expect(readFileSync(path.join(out, "_redirects"), "utf8")).toContain("\n/en / 307\n");
    expect(existsSync(path.join(out, "cdn-cgi"))).toBe(false);
    const sparse = writeRootPages(fixture());
    const early = run(["--out", mkdtempSync(path.join(tmpdir(), "cf-static-cli-")), "--preview", "--static-pages", sparse]);
    expect([early.status, early.stderr]).toEqual([1, expect.stringMatching(/\/terms: no ready page in tr, /)]);
    const withRoot = mkdtempSync(path.join(tmpdir(), "cf-static-cli-"));
    // One prefixed page is missing, so a language link would be dead: refused.
    const refused = run(["--out", withRoot, "--static-pages", writeRootPages(fixture(LEGAL, ["tr/projects.html"])), "--root-pages"]);
    expect([refused.status, refused.stderr]).toEqual([1, expect.stringMatching(/\/projects: no ready page in tr\n/)]);
    expect(existsSync(path.join(withRoot, "privacy.html"))).toBe(false);
    expect(existsSync(path.join(withRoot, "cdn-cgi"))).toBe(false);
    expect(run(["--out", withRoot, "--root-pages"]).status).toBe(2);
    // A noindex page is what a preview build holds; a production build with one is refused.
    writeRootPage(app, "/terms", goodRootPage("/terms").replace("<title>", '<meta name="robots" content="noindex, nofollow"/><title>'));
    const again = (...args: string[]) =>
      run(["--out", mkdtempSync(path.join(tmpdir(), "cf-static-cli-")), "--static-pages", app, ...args]);
    expect(again("--preview").status).toBe(0);
    expect(again().stderr).toMatch(/\/terms: is marked noindex/);
    expect(r.stdout).toContain(`copied ${14 * 20} prerendered pages of 14 languages`);
    expect(existsSync(path.join(out, "_headers"))).toBe(true);
    expect(existsSync(path.join(out, "zh-Hans/projects/lifeos.html"))).toBe(true);
    expect(existsSync(path.join(out, "tr.html"))).toBe(true);
    expect(existsSync(path.join(out, "tr/projects.html"))).toBe(true);
    // No second address for an English page.
    for (const f of ["en.html", "en/projects.html"]) expect(existsSync(path.join(out, f)), f).toBe(false);
    for (const f of ["data-request/verify.html", "projects/burunfarki.html"]) for (const l of ["", "en/", "tr/"]) expect(existsSync(path.join(out, `${l}${f}`)), `${l}${f}`).toBe(false);
  }, 60_000); // seven processes of their own

  it("without the switch copies no page", () => {
    const out = mkdtempSync(path.join(tmpdir(), "cf-static-cli-"));
    expect(run(["--out", out]).status).toBe(0);
    for (const f of ["index.html", "en.html", "tr.html"]) expect(existsSync(path.join(out, f)), f).toBe(false);
  });

  it("rejects --static-pages without a directory", () => {
    const out = mkdtempSync(path.join(tmpdir(), "cf-static-cli-"));
    const r = run(["--out", out, "--static-pages"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--static-pages needs a directory value/);
  });

  it("fails the build when the app folder lacks a locale home page", () => {
    const out = mkdtempSync(path.join(tmpdir(), "cf-static-cli-"));
    const r = run(["--out", out, "--static-pages", fixture([], ["hi.html"])]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/locale\(s\): hi/);
  });
});
