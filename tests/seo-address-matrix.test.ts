// YL-029 slice a: one matrix over every public route in every locale. The route list is read from the
// code itself (page files under src/app/[locale], the locale list, the product and article data), so a new
// page enters this test by itself: it either appears in the sitemap with matching addresses, or it must be
// named (with a reason) in NOT_LISTED below, or the test fails.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("next/font/google", () => ({
  IBM_Plex_Mono: () => ({ variable: "font-mono-var" }),
}));
vi.mock("@/i18n/navigation", () => ({ Link: () => null, redirect: vi.fn(), usePathname: vi.fn(), useRouter: vi.fn(), getPathname: vi.fn() }));

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { articleNotes } from "@/data/notes";
import { getProjectSlugs } from "@/data/projects";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/i18n/locales";
import { routing } from "@/i18n/routing";

type Params = { locale: string; slug?: string };
type PageModule = {
  generateMetadata?: (a: { params: Promise<Params> }) => Promise<Metadata>;
  metadata?: Metadata;
};

// Page and route files of the localized app tree. `[[]` is the glob escape for a literal "[".
const PAGES = import.meta.glob<PageModule>("../src/app/[[]locale]/**/page.{ts,tsx,js,jsx,mdx}");
const ROUTE_FILES = import.meta.glob("../src/app/[[]locale]/**/route.{ts,tsx,js}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const LAYOUTS = import.meta.glob<PageModule>("../src/app/[[]locale]/**/layout.{ts,tsx,js,jsx}");
const ROOT_LAYOUT = "../src/app/[locale]/layout.tsx";

const PREFIX = "../src/app/[locale]";
const routeOf = (file: string) => file.slice(PREFIX.length).replace(/\/(page|route)\.\w+$/, "") || "/";

/**
 * Pages that exist and are NOT in the sitemap although their metadata says "index". Each needs a reason;
 * an entry for a route that no longer exists, or that the sitemap now lists, fails the test.
 */
const NOT_LISTED: Record<string, string> = {
  "/studio": "closed by the STUDIO_ENABLED flag (while it is off the page redirects to /contact)",
  "/privacy/burunfarki": "Burun Farki is outside the team's work; page stays live (founder 2026-11-18) but was never added to the sitemap. Unconfirmed: see YL-029a receipt",
};

const ORIGIN = "https://yulalab.com";
const ENV_KEYS = ["NEXT_PUBLIC_SITE_URL", "YULA_PREVIEW_NOINDEX", "NETLIFY", "STUDIO_ENABLED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
function setEnv(env: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
}
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

type Page = { route: string; module: () => Promise<PageModule>; params?: { slug: string }; prototype: boolean };

/** Every concrete page route from the file tree; unknown dynamic segments fail loudly. */
function pageRoutes(): { pages: Page[]; errors: string[]; catchAll: string[] } {
  const pages: Page[] = [];
  const errors: string[] = [];
  const catchAll: string[] = [];
  for (const [file, module] of Object.entries(PAGES)) {
    const route = routeOf(file);
    const prototype = route.startsWith("/prototype");
    if (route.includes("[...")) {
      catchAll.push(route);
      continue;
    }
    const dynamic = route.match(/\[(\w+)\]/g) ?? [];
    if (dynamic.length === 0) pages.push({ route, module, prototype });
    else if (dynamic.length === 1 && dynamic[0] === "[slug]" && /^\/(prototype\/)?projects\/\[slug\]$/.test(route)) {
      for (const slug of getProjectSlugs()) pages.push({ route: route.replace("[slug]", slug), module, params: { slug }, prototype });
    } else if (dynamic.length === 1 && dynamic[0] === "[slug]" && route === "/notes/[slug]") {
      for (const note of articleNotes) pages.push({ route: route.replace("[slug]", note.slug), module, params: { slug: note.slug }, prototype });
    } else errors.push(`${route}: no parameter list known for ${dynamic.join(",")}; add one to pageRoutes()`);
  }
  return { pages, errors, catchAll };
}

const expectedUrl = (locale: string, route: string) =>
  `${ORIGIN}${locale === DEFAULT_LOCALE ? "" : `/${locale}`}${route === "/" ? "" : route}`;

/** Resolve a metadata URL value the way Next 16 does with metadataBase: the bare root is written without a slash. */
function resolve(value: unknown, base: string): string {
  if (typeof value !== "string" && !(value instanceof URL)) throw new Error(`not a plain address: ${JSON.stringify(value)}`);
  const url = new URL(String(value), base);
  return url.pathname === "/" && url.search === "" ? url.origin : url.href;
}
// Addresses are compared exactly: a trailing slash is a different address (and a redirect).
const strip = (url: string) => url;

const isNoindex = (robotsMeta: Metadata["robots"]) =>
  robotsMeta != null && (typeof robotsMeta === "string" ? /noindex|none/i.test(robotsMeta) : (robotsMeta as { index?: boolean }).index === false);

async function metaOf(page: Page, locale: string): Promise<{ own: Metadata; effective: Metadata }> {
  const mod = await page.module();
  const params = Promise.resolve({ locale, ...page.params });
  const own = (mod.generateMetadata ? await mod.generateMetadata({ params }) : mod.metadata) ?? {};
  // Next merges metadata per top-level key, the child over its parents: every layout on the way down counts.
  const segments = page.route.split("/").filter(Boolean);
  let rootMeta: Metadata = {};
  for (let depth = 0; depth <= segments.length; depth++) {
    const dir = [PREFIX, ...segments.slice(0, depth)].join("/");
    const key = Object.keys(LAYOUTS).find((f) => f.replace(/\/layout\.\w+$/, "") === dir);
    if (!key) continue;
    const layout = await LAYOUTS[key]();
    const layoutMeta = layout.generateMetadata ? await layout.generateMetadata({ params: Promise.resolve({ locale }) }) : layout.metadata;
    rootMeta = { ...rootMeta, ...(layoutMeta ?? {}) };
  }
  const protoMeta = {};
  const effective = { ...rootMeta, ...protoMeta, ...own };
  // The home page has no metadata of its own: its address and alternates are the layout's, on purpose.
  return { own: page.route === "/" ? { ...own, alternates: effective.alternates } : own, effective };
}

type Row = { page: Page; locale: string; own: Metadata; effective: Metadata; canonical: string; languages: Record<string, string> };
const rows: Row[] = [];
let tree: ReturnType<typeof pageRoutes>;

beforeAll(async () => {
  setEnv({});
  tree = pageRoutes();
  for (const page of tree.pages) {
    for (const locale of SUPPORTED_LOCALES) {
      const { own, effective } = await metaOf(page, locale);
      const base = String((effective.metadataBase as URL | undefined) ?? "");
      const canonical = own.alternates?.canonical == null ? "" : resolve(own.alternates.canonical, base);
      const languages = Object.fromEntries(
        Object.entries(own.alternates?.languages ?? {}).map(([k, v]) => [k, resolve(v, base)]),
      );
      rows.push({ page, locale, own, effective, canonical, languages });
    }
  }
}, 120_000);

const indexable = (row: Row) => !isNoindex(row.effective.robots);
const routes = () => [...new Set(rows.map((r) => r.page.route))];
const indexableRoutes = () => routes().filter((route) => rows.filter((r) => r.page.route === route).every(indexable));

describe("route list comes from the code", () => {
  it("every page file has a known parameter list, and the tree is not empty", () => {
    expect(tree.errors).toEqual([]);
    expect(routes().length).toBeGreaterThan(30);
    expect(rows.length).toBe(routes().length * SUPPORTED_LOCALES.length);
  });

  it("locale lists agree: routing, the supported list and next.config's redirect locales", async () => {
    expect([...routing.locales]).toEqual([...SUPPORTED_LOCALES]);
    expect(routing.defaultLocale).toBe(DEFAULT_LOCALE);
    const source = readFileSync(join(__dirname, "../next.config.mjs"), "utf8");
    const list = source.match(/const verificationLocales = \[([^\]]+)\]/)![1].split(",").map((s) => s.trim().replace(/"/g, ""));
    expect(list).toEqual([...SUPPORTED_LOCALES]);
  });
});

describe("one canonical address per page", () => {
  it("every indexable page publishes its own canonical and language map (none inherited from the layout)", () => {
    const missing = rows.filter((r) => indexable(r) && (!r.own.alternates?.canonical || !r.own.alternates?.languages)).map((r) => `${r.locale}${r.page.route}`);
    expect(missing).toEqual([]);
  });

  it("canonical is absolute, https, on the production host, no query or hash, English without prefix, and is the page's own address", () => {
    const wrong: string[] = [];
    for (const r of rows.filter(indexable)) {
      const url = new URL(r.canonical);
      const ok =
        url.origin === ORIGIN &&
        url.search === "" &&
        url.hash === "" &&
        r.canonical === expectedUrl(r.locale, r.page.route) &&
        (r.locale !== "en" || !/^\/en(\/|$)/.test(url.pathname)) &&
        (url.pathname === "/" || !url.pathname.endsWith("/"));
      if (!ok) wrong.push(`${r.locale}${r.page.route}: ${r.canonical}`);
    }
    expect(wrong).toEqual([]);
  });

  it("no two pages share a canonical", () => {
    const urls = rows.filter(indexable).map((r) => r.canonical);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe("language alternates", () => {
  const expectedLanguages = (route: string) => ({
    ...Object.fromEntries(SUPPORTED_LOCALES.map((l) => [l, expectedUrl(l, route)])),
    "x-default": expectedUrl(DEFAULT_LOCALE, route),
  });
  const norm = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, strip(v)]));

  it("every indexable page lists all locales plus x-default, itself included, with exactly the sibling addresses", () => {
    const sorted = (map: Record<string, string>) => JSON.stringify(Object.entries(norm(map)).sort());
    const wrong = rows.filter(indexable).filter((r) => sorted(r.languages) !== sorted(expectedLanguages(r.page.route)));
    expect(wrong.map((r) => `${r.locale}${r.page.route}`)).toEqual([]);
  });

  it("is reciprocal: the page itself is in its map, and every sibling's map is the same map", () => {
    const wrong: string[] = [];
    for (const route of indexableRoutes()) {
      const siblings = rows.filter((r) => r.page.route === route);
      const first = JSON.stringify(Object.entries(norm(siblings[0].languages)).sort());
      for (const r of siblings) {
        if (strip(r.languages[r.locale] ?? "") !== strip(r.canonical)) wrong.push(`${r.locale}${route}: own entry is not the canonical`);
        if (JSON.stringify(Object.entries(norm(r.languages)).sort()) !== first) wrong.push(`${r.locale}${route}: map differs from its siblings`);
        for (const l of SUPPORTED_LOCALES) {
          const sibling = siblings.find((s) => s.locale === l)!;
          if (strip(r.languages[l] ?? "") !== strip(sibling.canonical)) wrong.push(`${r.locale}${route}: ${l} does not point at that page's canonical`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("an indexable page is indexable in every language (no alternate points at a noindex page)", () => {
    const mixed = routes().filter((route) => {
      const states = new Set(rows.filter((r) => r.page.route === route).map((r) => indexable(r)));
      return states.size > 1;
    });
    expect(mixed).toEqual([]);
  });

  it("no alternate or canonical points at a redirect or at a route that does not exist", async () => {
    const config = (await import("../next.config.mjs")).default as { redirects: () => Promise<{ source: string }[]> };
    const rules = (await config.redirects()).map(({ source }) => {
      const locales = SUPPORTED_LOCALES.join("|");
      const pattern = source
        .replace(/:locale\(([^)]+)\)/g, "\u0001")
        .replace(/\/:path\*/g, "\u0002")
        .replace(/[.+?^${}|[\]\\()-]/g, "\\$&")
        .replace(/\u0001/g, `(?:${locales})`)
        .replace(/\u0002/g, "(?:/.*)?");
      if (/:\w/.test(source.replace(/:locale\([^)]+\)/g, "").replace(/\/:path\*/g, ""))) throw new Error(`redirect source ${source} uses a parameter this test cannot read; extend the conversion`);
      return new RegExp(`^${pattern}/?$`);
    });
    const known = new Set(routes().flatMap((route) => SUPPORTED_LOCALES.map((l) => strip(expectedUrl(l, route)))));
    const bad: string[] = [];
    for (const r of rows.filter(indexable)) {
      for (const url of [r.canonical, ...Object.values(r.languages)]) {
        const { pathname } = new URL(url);
        if (rules.some((rule) => rule.test(pathname))) bad.push(`${r.locale}${r.page.route} -> redirect ${pathname}`);
        if (!known.has(strip(url))) bad.push(`${r.locale}${r.page.route} -> unknown page ${url}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("sitemap lists exactly the indexable pages", () => {
  // The rows were computed with a clean environment; so is every sitemap read here.
  const entries = () => {
    setEnv({});
    return sitemap();
  };

  it("each indexable page is listed once per locale unless named in NOT_LISTED; NOT_LISTED is not stale", () => {
    const listed = new Set(entries().map((e) => strip(e.url)));
    const missing: string[] = [];
    for (const r of rows.filter(indexable)) {
      const inMap = listed.has(strip(r.canonical));
      const excused = r.page.route in NOT_LISTED;
      if (!inMap && !excused) missing.push(`${r.locale}${r.page.route}`);
      if (inMap && excused) missing.push(`${r.locale}${r.page.route} is listed but excused in NOT_LISTED`);
    }
    expect(missing).toEqual([]);
    for (const route of Object.keys(NOT_LISTED)) {
      expect(routes(), `stale NOT_LISTED entry ${route}`).toContain(route);
      expect(indexableRoutes(), `${route} is noindex now: drop it from NOT_LISTED`).toContain(route);
    }
  });

  it("lists nothing else: every entry is an indexable page's canonical, once", () => {
    const canonicals = new Set(rows.filter(indexable).map((r) => strip(r.canonical)));
    const urls = entries().map((e) => strip(e.url));
    expect(urls.filter((u) => !canonicals.has(u))).toEqual([]);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("never lists noindex, gated, prototype, error or verification pages", () => {
    const urls = new Set(entries().map((e) => strip(e.url)));
    for (const r of rows.filter((x) => !indexable(x))) expect(urls.has(strip(expectedUrl(r.locale, r.page.route))), `${r.locale}${r.page.route}`).toBe(false);
    for (const route of Object.keys(NOT_LISTED)) for (const l of SUPPORTED_LOCALES) expect(urls.has(strip(expectedUrl(l, route)))).toBe(false);
    const paths = [...urls].map((u) => new URL(u).pathname);
    expect(paths.filter((p) => /\/(prototype|api|data-request|motion\/consent)(\/|$)/.test(p) || /\/studio$/.test(p))).toEqual([]);
    expect(tree.catchAll.length).toBeGreaterThan(0);
  });

  it("uses the same addresses as the pages: entry url = canonical, entry alternates = the page's language map", () => {
    const byUrl = new Map(rows.filter(indexable).map((r) => [strip(r.canonical), r]));
    const wrong: string[] = [];
    for (const entry of entries()) {
      const r = byUrl.get(strip(entry.url));
      if (!r) continue;
      if (entry.url !== r.canonical) wrong.push(`${entry.url}: url differs from canonical ${r.canonical}`);
      const map = Object.fromEntries(Object.entries((entry.alternates?.languages ?? {}) as Record<string, string>).map(([k, v]) => [k, strip(v)]));
      const expected = Object.fromEntries(Object.entries(r.languages).map(([k, v]) => [k, strip(v)]));
      if (JSON.stringify(Object.entries(map).sort()) !== JSON.stringify(Object.entries(expected).sort())) wrong.push(`${entry.url}: alternates differ from the page`);
    }
    expect(wrong).toEqual([]);
  });

  it("route handlers under [locale] (verification, consent) are noindex, have no page and are not listed", async () => {
    const handlers = Object.entries(ROUTE_FILES);
    expect(handlers.length).toBeGreaterThan(0);
    const pageRouteSet = new Set(routes());
    const listed = new Set(entries().map((e) => new URL(e.url).pathname));
    for (const [file, source] of handlers) {
      const route = routeOf(file);
      // YL-092: the header stands in the file the routes share with the ready pages. The route has to use it, and only it.
      const shared = /^import \{ privatePageHeaders \} from "@\/lib\/private-pages\/headers";$/m.test(source);
      if (shared) expect(source.match(/status: 200, headers: privatePageHeaders\(/g), route).toHaveLength(1);
      expect(shared ? readFileSync(join(__dirname, "../src/lib/private-pages/headers.ts"), "utf8") : source, route).toMatch(/x-robots-tag"?:\s*"noindex/i);
      const { GET } = (await import(join(__dirname, file))) as { GET: (request: Request, context: { params: Promise<{ locale: string }> }) => Promise<Response> };
      for (const locale of SUPPORTED_LOCALES) {
        const answer = await GET(new Request(expectedUrl(locale, route)), { params: Promise.resolve({ locale }) });
        expect(answer.status, `${locale}${route}`).toBe(200);
        expect(answer.headers.get("x-robots-tag"), `${locale}${route}`).toMatch(/^noindex\b/);
      }
      expect(pageRouteSet.has(route), route).toBe(false);
      for (const l of SUPPORTED_LOCALES) expect(listed.has(strip(`${l === "en" ? "" : `/${l}`}${route}`)), `${l}${route}`).toBe(false);
    }
  });
});

describe("robots.txt, sitemap and noindex agree", () => {
  const settings = {
    production: {} as Record<string, string | undefined>,
    "production on Netlify with the preview flag set by mistake": { YULA_PREVIEW_NOINDEX: "1", NETLIFY: "true" },
    preview: { YULA_PREVIEW_NOINDEX: "1", NETLIFY: undefined },
  };

  it.each(Object.entries(settings))("%s: crawlers may fetch every page; the sitemap is on robots.txt's host; noindex pages are not blocked", async (_name, env) => {
    setEnv(env as Record<string, string>);
    const result = robots();
    const rules = (Array.isArray(result.rules) ? result.rules : [result.rules]) as { userAgent: string; allow?: string; disallow?: string | string[] }[];
    const disallowed = rules.flatMap((rule) => [rule.disallow ?? []].flat());
    // A crawler that may not fetch a page never sees its noindex: no page route may sit under a Disallow.
    const pagePaths = rows.map((r) => new URL(expectedUrl(r.locale, r.page.route)).pathname);
    expect(pagePaths.filter((p) => disallowed.some((d) => p.startsWith(d)))).toEqual([]);
    expect(rules.every((rule) => rule.userAgent === "*" && rule.allow === "/")).toBe(true);
    expect(result.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    expect(result.host).toBe(ORIGIN);
    const origins = new Set(sitemap().map((e) => new URL(e.url).origin));
    expect([...origins]).toEqual([ORIGIN]);
    // The same switch drives the robots meta tag of every page and the X-Robots-Tag header.
    const config = (await import("../next.config.mjs")).default as { headers: () => Promise<{ source: string; headers: { key: string }[] }[]> };
    const headerOn = (await config.headers()).some((h) => h.headers.some((x) => x.key === "X-Robots-Tag"));
    const { generateMetadata } = (await LAYOUTS[ROOT_LAYOUT]()) as Required<PageModule>;
    const root = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const metaOn = isNoindex(root.robots);
    expect(metaOn).toBe(headerOn);
    expect(metaOn).toBe(env.YULA_PREVIEW_NOINDEX === "1" && !env.NETLIFY);
    // Every page, merged with all its layouts, is noindex under the preview switch.
    if (metaOn) for (const page of tree.pages) for (const locale of SUPPORTED_LOCALES) expect(isNoindex((await metaOf(page, locale)).effective.robots), `${locale}${page.route}`).toBe(true);
    // No page may switch indexing back on by itself.
    for (const r of rows) expect((r.own.robots as { index?: boolean } | undefined)?.index, `${r.locale}${r.page.route}`).not.toBe(true);
  });

  it("robots.txt and sitemap follow NEXT_PUBLIC_SITE_URL together", () => {
    setEnv({ NEXT_PUBLIC_SITE_URL: "https://staging.example.test/" });
    expect(robots().sitemap).toBe("https://staging.example.test/sitemap.xml");
    expect(robots().host).toBe("https://staging.example.test");
    const origins = new Set(sitemap().map((e) => new URL(e.url).origin));
    expect([...origins]).toEqual(["https://staging.example.test"]);
    for (const e of sitemap()) for (const v of Object.values(e.alternates?.languages ?? {})) expect(new URL(v as string).origin).toBe("https://staging.example.test");
  });

  it("the sitemap never lists /studio (the page is closed behind its flag)", () => {
    setEnv({});
    const closed = sitemap().map((e) => e.url);
    expect(closed.some((u) => u.endsWith("/studio"))).toBe(false);
  });
});
