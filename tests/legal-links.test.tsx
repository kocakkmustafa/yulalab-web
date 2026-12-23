import { registerHooks } from "node:module";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import type { LegalDocKey } from "@/data/legal-versions";
import { lastUpdated } from "@/lib/legal-text";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { LEGAL_LINKS, storeFieldLinks, type LegalLink, type LinkKind, type LinkedProduct } from "./fixtures/legal-links";
import ProjectPage, { generateMetadata as projectMeta } from "@/app/[locale]/projects/[slug]/page";
import LifeosPrivacy, { generateMetadata as lifeosPrivacyMeta } from "@/app/[locale]/privacy/lifeos/page";
import BraavolabsPrivacy, { generateMetadata as braavolabsPrivacyMeta } from "@/app/[locale]/privacy/braavolabs/page";
import MotionPrivacy, { generateMetadata as motionPrivacyMeta } from "@/app/[locale]/privacy/motion/page";
import Terms, { generateMetadata as termsMeta } from "@/app/[locale]/terms/page";
import Support, { generateMetadata as supportMeta } from "@/app/[locale]/support/page";
import LifeosDelete, { generateMetadata as lifeosDeleteMeta } from "@/app/[locale]/delete-account/lifeos/page";
import MotionDelete, { generateMetadata as motionDeleteMeta } from "@/app/[locale]/delete-account/motion/page";

/**
 * YL-027: every link of tests/fixtures/legal-links.ts is opened as its visitor would open it (redirects of
 * next.config.mjs, then the real middleware with the visitor's browser language) and must end on the right kind of
 * page, for the right product, in the right language. The pages themselves are rendered below: product name, language
 * of the text, date and support address. Two limits: of links to Braavolabs' own site only host and page are checked
 * (its language is chosen there), and the parental-consent page is rendered in tests/motion-consent-page.test.ts.
 */
vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
registerHooks({
  resolve: (specifier, context, next) => next(specifier === "next/server" ? "next/server.js" : specifier, context),
});
const { default: middleware } = await import("@/middleware");

const ORIGIN = "https://yulalab.com";
const ALL: readonly LinkedProduct[] = ["lifeos", "braavolabs", "ostinato"];
type Props = { params: Promise<{ locale: string }> };
type Page = {
  kind: LinkKind;
  products: readonly LinkedProduct[];
  /** Pages with a text of their own: rendered below. `name` must stand in the title in every language. */
  text?: { page: (p: Props) => Promise<React.ReactElement>; meta: (p: Props) => Promise<{ title?: unknown }>; doc?: LegalDocKey; name?: string; support?: string };
};
/** A product page is rendered with its slug; it links to its own section of `/support` instead of naming the mail address. */
const product = (slug: LinkedProduct, name: string): Page => ({
  kind: "product", products: [slug],
  text: {
    page: async ({ params }) => ProjectPage({ params: Promise.resolve({ ...(await params), slug }) }),
    meta: async ({ params }) => projectMeta({ params: Promise.resolve({ ...(await params), slug }) }),
    name, support: `/support#${slug}`,
  },
});
/** The pages a link may end on. A page of a product that is not released is not in the list, so a link to it is red. */
const PAGES: Record<string, Page> = {
  "/": { kind: "home", products: ALL },
  "/projects/lifeos": product("lifeos", "LifeOS"),
  "/projects/braavolabs": product("braavolabs", "Braavolabs"),
  "/projects/ostinato": product("ostinato", "Ostinato"),
  "/motion/consent": { kind: "consent", products: ["ostinato"] },
  "/support": { kind: "support", products: ALL, text: { page: Support, meta: supportMeta } },
  "/terms": { kind: "terms", products: ALL, text: { page: Terms, meta: termsMeta, doc: "terms" } },
  "/privacy/lifeos": { kind: "privacy", products: ["lifeos"], text: { page: LifeosPrivacy, meta: lifeosPrivacyMeta, doc: "privacy-lifeos", name: "LifeOS" } },
  "/privacy/braavolabs": { kind: "privacy", products: ["braavolabs"], text: { page: BraavolabsPrivacy, meta: braavolabsPrivacyMeta, doc: "privacy-braavolabs", name: "Braavolabs" } },
  "/privacy/motion": { kind: "privacy", products: ["ostinato"], text: { page: MotionPrivacy, meta: motionPrivacyMeta, doc: "privacy-motion", name: "Motion" } },
  "/delete-account/lifeos": { kind: "deletion", products: ["lifeos"], text: { page: LifeosDelete, meta: lifeosDeleteMeta, doc: "delete-lifeos", name: "LifeOS" } },
  "/delete-account/motion": { kind: "deletion", products: ["ostinato"], text: { page: MotionDelete, meta: motionDeleteMeta, doc: "delete-motion", name: "Motion" } },
};
/** Braavolabs' own site chooses the language itself; only the exact addresses are known here. */
const BRAAVOLABS_SITE: Record<string, LinkKind> = {
  "/": "product", "/support": "support", "/privacy": "privacy", "/terms": "terms", "/legal/account-deletion": "deletion",
};

type Redirect = { source: string; destination: string };
let redirects: Redirect[];
beforeAll(async () => {
  redirects = (await (await import("../next.config.mjs")).default.redirects!()) as Redirect[];
});

function configRedirect(path: string): string | null {
  for (const rule of redirects) {
    const params = getPathMatch(rule.source, { removeUnnamedParams: true, strict: false })(path);
    if (params) return Object.entries(params as Record<string, string>).reduce((to, [k, v]) => to.replaceAll(`:${k}`, v), rule.destination);
  }
  return null;
}

/** Follows our own redirects with the visitor's browser language and cookie; ends on a page or on another site. */
function open(url: string, language: string): URL {
  let at = new URL(url);
  let cookie = "";
  for (let hop = 0; hop < 6; hop++) {
    if (at.origin !== ORIGIN) return at;
    const moved = configRedirect(at.pathname);
    if (moved) {
      at = new URL(moved, at);
      continue;
    }
    const res = middleware(new NextRequest(at, { headers: { "accept-language": language, ...(cookie ? { cookie } : {}) } }));
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    const location = res.headers.get("location");
    if (!location) return at;
    at = new URL(location, at);
  }
  throw new Error(`redirect loop: ${url}`);
}

const split = (path: string): { locale: Locale; page: string } => {
  const first = path.split("/")[1];
  const locale = SUPPORTED_LOCALES.find((l) => l !== "tr" && l === first);
  return locale ? { locale, page: path.slice(first.length + 1) || "/" } : { locale: "tr", page: path };
};

function problems(link: LegalLink): string[] {
  const end = open(link.url, link.language);
  const out: string[] = [];
  if (end.origin !== ORIGIN) {
    const own = /^(?:www\.)?braavolabs\.com$/.test(end.host) && end.protocol === "https:";
    if (!own || link.product !== "braavolabs") out.push(`another site: ${end.host}`);
    else if (BRAAVOLABS_SITE[end.pathname] !== link.kind) out.push(`wrong page: ${end.pathname}`);
    return out;
  }
  const { locale, page } = split(end.pathname);
  const known = Object.hasOwn(PAGES, page) ? PAGES[page] : undefined;
  if (!known) return [`no known page: ${end.pathname}`];
  if (known.kind !== link.kind) out.push(`wrong page: ${known.kind} instead of ${link.kind}`);
  if (!known.products.includes(link.product)) out.push(`wrong product: ${page}`);
  if (locale !== link.opensIn) out.push(`wrong language: ${locale} instead of ${link.opensIn}`);
  return out;
}

describe("legal, support, deletion and product links", () => {
  it("the list covers the three released products, every kind and all 14 languages", () => {
    for (const product of ALL) {
      const own = LEGAL_LINKS.filter((l) => l.product === product);
      expect(new Set(own.map((l) => l.language)), product).toEqual(new Set(SUPPORTED_LOCALES));
      for (const kind of ["privacy", "support", "deletion", "terms", product === "ostinato" ? "home" : "product"] as const) expect(own.some((l) => l.kind === kind), `${product} ${kind}`).toBe(true);
    }
    expect(new Set(LEGAL_LINKS.map((l) => l.product))).toEqual(new Set(ALL));
  });

  it("every link opens the right page and product, and on our site the right language", () => {
    const wrong = LEGAL_LINKS.flatMap((l) => problems(l).map((p) => `${l.from} [${l.product}, ${l.language}] ${l.url}: ${p}`));
    expect(wrong).toEqual([]);
  });

  it("a link without a language opens in English for a browser that asks for none of ours", () => {
    // The home page is not a legal, support or product page of one app: it keeps the site's default.
    const unnamed = LEGAL_LINKS.filter((l) => l.url.startsWith(`${ORIGIN}/`) && split(new URL(l.url).pathname).locale === "tr")
      .map((l) => new URL(l.url).pathname).filter((p) => p !== "/" && !p.startsWith("/tr/"));
    const paths = [...new Set(unnamed)];
    expect(paths.length).toBeGreaterThan(6);
    for (const path of paths) {
      const end = open(`${ORIGIN}${path}`, "nl-NL");
      if (end.origin === ORIGIN) expect(split(end.pathname).locale, path).toBe("en");
    }
  });

  it("the check can fail: wrong language, product, page, host, unknown and unreleased page", () => {
    const base: LegalLink = { from: "test", product: "lifeos", kind: "privacy", language: "de", opensIn: "de", url: `${ORIGIN}/de/privacy/lifeos` };
    expect(problems(base)).toEqual([]);
    const cases: [Partial<LegalLink>, RegExp][] = [
      [{ url: `${ORIGIN}/tr/privacy/lifeos` }, /wrong language: tr instead of de/],
      [{ url: `${ORIGIN}/fr/privacy/lifeos` }, /wrong language: fr instead of de/],
      [{ url: `${ORIGIN}/en/privacy/lifeos` }, /wrong language: en instead of de/],
      [{ url: ORIGIN, kind: "product" }, /wrong page: home instead of product/],
      [{ url: `${ORIGIN}/en/privacy/lifeos`, language: "tr", opensIn: "tr" }, /wrong language: en instead of tr/],
      [{ url: `${ORIGIN}/de/privacy/motion` }, /wrong product/],
      [{ url: `${ORIGIN}/de/terms` }, /wrong page/],
      [{ url: `${ORIGIN}/de/privacy/lifeoss` }, /no known page/],
      [{ url: `${ORIGIN}/de/projects/gravita`, kind: "product" }, /no known page/],
      [{ url: "https://braavolabs.com/privacy" }, /another site/],
      [{ url: "https://braavolabs.com/privacy", product: "braavolabs", kind: "terms" }, /wrong page/],
      [{ url: "https://braavolabs.com.example/privacy", product: "braavolabs" }, /another site/],
    ];
    for (const [change, expected] of cases) expect(problems({ ...base, ...change }).join("|"), JSON.stringify(change)).toMatch(expected);
    // A changed store record reaches the check.
    const [read] = storeFieldLinks([
      { product: "lifeos", store: "apple", liveVersion: "1.6.1", countriesRead: ["tr"], source: "test", verifiedAt: "2026-12-22", expiresAt: "2026-12-23",
        languages: { "en-US": { privacyPolicy: { state: "set", url: "/tr/privacy/lifeos" }, privacyChoices: { state: "empty" }, support: { state: "empty" }, marketing: { state: "empty" } } } },
    ]);
    expect(problems(read)).toEqual(["wrong language: tr instead of en"]);
  });
});

/** Frequent small words (or the script) of each language: a page counts as the language it holds most of. */
const MARKS: Record<Locale, RegExp> = {
  tr: /(?<!\p{L})(?:ve|bir|için|ile)(?!\p{L})/giu, en: /(?<!\p{L})(?:the|and|of|your)(?!\p{L})/giu,
  "es-419": /(?<!\p{L})(?:y|los|las|el|tu|su)(?!\p{L})/giu, "pt-BR": /(?<!\p{L})(?:não|os|uma|você|seu|sua|ou|do|da)(?!\p{L})/giu,
  de: /(?<!\p{L})(?:und|der|die|das)(?!\p{L})/giu, fr: /(?<!\p{L})(?:et|les|des|vous|votre)(?!\p{L})/giu,
  it: /(?<!\p{L})(?:il|di|della|che|per|gli)(?!\p{L})/giu, id: /(?<!\p{L})(?:dan|yang|untuk|anda|di)(?!\p{L})/giu,
  pl: /(?<!\p{L})(?:się|w|na|oraz|nie|z)(?!\p{L})/giu,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu, ko: /\p{Script=Hangul}/gu, ar: /\p{Script=Arabic}/gu,
  hi: /\p{Script=Devanagari}/gu, "zh-Hans": /\p{Script=Han}/gu,
};
function languageOf(html: string): Locale {
  // Earlier versions of a legal text are kept in English by design.
  const plain = html.replace(/<details\b.*?<\/details>/gs, " ").replace(/<[^>]+>/g, " ");
  const count = (locale: Locale) => plain.match(MARKS[locale])?.length ?? 0;
  if (count("ja") > 20) return "ja"; // Japanese also holds Han signs.
  return SUPPORTED_LOCALES.reduce((best, locale) => (count(locale) > count(best) ? locale : best));
}

describe("the pages behind the links", () => {
  const withText = Object.entries(PAGES).flatMap(([path, page]) => (page.text ? [[path, page.text] as const] : []));

  it.each(withText)("%s: product name, language, date and support in 14 languages", async (path, { page, meta, doc, name, support }) => {
    for (const locale of SUPPORTED_LOCALES) {
      const props = { params: Promise.resolve({ locale }) };
      const messages = (await import(`../messages/${locale}.json`)).default;
      if (name) expect(String((await meta(props)).title), `${locale} title`).toContain(name);
      const html = renderToStaticMarkup(
        <NextIntlClientProvider locale={locale} messages={messages} timeZone="Europe/Istanbul">{await page(props)}</NextIntlClientProvider>,
      );
      if (name) expect(/<h1\b[^>]*>(.*?)<\/h1>/s.exec(html)?.[1], `${locale} heading`).toContain(name);
      expect(languageOf(html), `${path} language`).toBe(locale);
      // The date under the heading, not the one in the "what changed" box below it.
      if (doc) expect(html.split("<aside")[0], `${locale} date`).toContain(lastUpdated(doc));
      expect(html, `${locale} support`).toContain(support ? `href="${support}"` : "mailto:support@yulalab.com");
    }
  }, 60_000);
});
