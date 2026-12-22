// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { ProductPage } from "@/components/projects/ProductPage";
import { ProductUniverse, type UniverseItem } from "@/components/universe/ProductUniverse";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { groupProducts } from "@/lib/product-index";
import { CLOSED_TEST_HREF, isResearch, storeLinksOf, storeSlotsOf } from "@/lib/store-slots";
import { localePath, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { company } from "@/data/company";

vi.mock("@/i18n/navigation", () => ({
  Link: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt, src, className }: ComponentProps<"img"> & { fill?: boolean }) => <img alt={alt} src={src as string} className={className} />,
}));
vi.mock("@/components/common/Reveal", () => ({ Reveal: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/common/TrackView", () => ({ TrackView: () => null }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/components/common/ScrollMarquee", () => ({ ScrollMarquee: () => null }));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

/**
 * YL-024: in every language, every product page and card sends a person to a real store listing or to a
 * working information page of the site. A wrong target (closed-test link, store link without a live
 * registry surface, a store promise for a research product, a route that does not exist, a placeholder)
 * turns this red. The classifier is also tried on wrong examples so it cannot go blind.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const messages = (locale: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "messages", `${locale}.json`), "utf8")) as Record<string, unknown>;

/** Page routes of the app as patterns: `[locale]/projects/[slug]` becomes `/projects/*`. */
function routePatterns(): RegExp[] {
  const out: RegExp[] = [];
  const walk = (dir: string, rel: string[]) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (/^\[\.\.\..*\]$/.test(entry.name)) continue; // catch-all: it is the not-found page, not a target
        walk(path.join(dir, entry.name), [...rel, entry.name]);
      } else if (/^page\.(tsx|ts|mdx)$/.test(entry.name) || (entry.name === "route.ts" && !rel.includes("api"))) {
        const parts = rel.filter((s) => s !== "[locale]" && !/^\(.*\)$/.test(s)).map((s) => (/^\[.*\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|\\]/g, "\\$&")));
        out.push(new RegExp(`^/${parts.join("/")}/?$`.replace("//", "/")));
      }
    }
  };
  walk(path.join(ROOT, "src/app"), []);
  // Plain redirects of next.config.mjs (`source: "/delete-account/braavolabs"`) are working own-site targets too.
  const config = fs.readFileSync(path.join(ROOT, "next.config.mjs"), "utf8");
  for (const m of config.matchAll(/source:\s*"(\/[^":(]*)"/g)) out.push(new RegExp(`^${m[1].replace(/[.*+?^${}()|\\]/g, "\\$&")}/?$`));
  return out;
}
const ROUTES = routePatterns();
const STORE_HOSTS = ["apps.apple.com", "play.google.com"];
const slugs = new Set(projects.map((p) => p.slug));

const safeOrigin = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
};

type Verdict = { ok: true } | { ok: false; why: string };

/** Judges one target of a product (`slug`) as a person would reach it in `locale`. */
function judge(href: string | null | undefined, slug: string, locale: Locale): Verdict {
  if (!href || href === "#" || href.trim() !== href) return { ok: false, why: "empty or placeholder" };
  if (href.startsWith("mailto:")) {
    const mail = href.slice(7).split("?")[0];
    const allowed = [company.contact.email, projects.find((p) => p.slug === slug)?.contactEmail].filter(Boolean);
    return allowed.includes(mail) ? { ok: true } : { ok: false, why: `unknown mail ${mail}` };
  }
  if (href.startsWith("/")) {
    const [pathPart] = href.split(/[?#]/);
    // Links reach the page through the locale-aware Link, so a hand-written locale prefix would double it.
    if (SUPPORTED_LOCALES.some((l) => pathPart === `/${l}` || pathPart.startsWith(`/${l}/`))) return { ok: false, why: "hand-written locale prefix" };
    const route = localePath(locale, pathPart).replace(new RegExp(`^/${locale}(?=/|$)`), "") || "/";
    const matched = ROUTES.some((re) => re.test(route === "/" ? "/" : route));
    if (!matched) return { ok: false, why: `no page for ${route}` };
    const m = /^\/projects\/([^/]+)/.exec(route);
    if (m && !slugs.has(m[1])) return { ok: false, why: `unknown product ${m[1]}` };
    return { ok: true };
  }
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { ok: false, why: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, why: "not https" };
  if (CLOSED_TEST_HREF.test(href)) return { ok: false, why: "closed-test listing" };
  const project = projects.find((p) => p.slug === slug)!;
  const record = publicRegistry.find((r) => r.slug === slug)!;
  if (STORE_HOSTS.includes(url.hostname)) {
    if (isResearch(project)) return { ok: false, why: "store link on a research product" };
    const kind = url.hostname === "apps.apple.com" ? "ios" : "android";
    const surface = record.surfaces.find((s) => s.kind === kind && s.url === href);
    if (!surface) return { ok: false, why: `no ${kind} surface of the registry has this address` };
    if (surface.status !== "live") return { ok: false, why: `${kind} surface is ${surface.status}` };
    if (surface.verifiedAt > surface.expiresAt) return { ok: false, why: "surface dates reversed" };
    return { ok: true };
  }
  // Any other outside address must be a surface of the registry that is live (the product's own web page).
  const surface = record.surfaces.find((s) => s.url === href || safeOrigin(s.url) === url.origin);
  if (!surface || surface.status !== "live") return { ok: false, why: `outside address ${url.origin} is no live surface` };
  return { ok: true };
}

describe("the judge itself is not blind", () => {
  it.each([
    ["", "lifeos"],
    ["#", "lifeos"],
    ["http://apps.apple.com/app/id1", "lifeos"],
    ["https://testflight.apple.com/join/X", "lifeos"],
    ["https://apps.apple.com/app/id1", "lifeos"],
    ["https://play.google.com/store/apps/details?id=a.b", "ostinato"],
    ["https://apps.apple.com/app/id6794717868", "gravita"],
    ["/projects/nothing", "lifeos"],
    ["/en/projects/lifeos", "lifeos"],
    ["/no-such-page", "lifeos"],
    ["https://example.test/", "lifeos"],
    ["mailto:someone@example.test", "lifeos"],
  ])("refuses %s on %s", (href, slug) => {
    expect(judge(href, slug, "en").ok, href).toBe(false);
  });
  it("accepts the real ones", () => {
    expect(judge("/projects/lifeos", "lifeos", "ar").ok).toBe(true);
    expect(judge("/support", "lifeos", "pl").ok).toBe(true);
    expect(judge("https://apps.apple.com/app/id6794717868", "ostinato", "ja").ok).toBe(true);
  });
});

const anchors = (root: HTMLElement) => [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));

describe.each(SUPPORTED_LOCALES)("%s: every product page target works", (locale) => {
  const msgs = messages(locale);
  it.each(projects.map((p) => p.slug))("%s", (slug) => {
    const project = projects.find((p) => p.slug === slug)!;
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={msgs} timeZone="Europe/Istanbul">
        <ProductPage project={project} />
      </NextIntlClientProvider>,
    );
    const hrefs = anchors(container);
    expect(hrefs.length).toBeGreaterThan(2);
    for (const href of hrefs) {
      // Links to other products on the page are judged for the product they name.
      const other = href && /^\/projects\/([^/?#]+)/.exec(href)?.[1];
      const verdict = judge(href, other && slugs.has(other) ? other : slug, locale);
      expect(verdict.ok ? "ok" : `${slug} ${href}: ${verdict.why}`).toBe("ok");
    }
    // Research products promise no store at all.
    if (isResearch(project)) expect(hrefs.some((h) => /apps\.apple\.com|play\.google\.com/.test(h ?? ""))).toBe(false);
  });
});

const groups = groupProducts(projects);
const featured = new Set(groups.featured.map((p) => p.slug));
const items = (): UniverseItem[] =>
  [...groups.featured, ...groups.portfolio].map((p) => ({
    slug: p.slug,
    name: p.name,
    status: p.status,
    group: featured.has(p.slug) ? "featured" : "portfolio",
    category: "cat",
    tagline: "tagline",
    access: {
      primary: undefined,
      stores: storeLinksOf(p).map((l) => ({ ...l, label: l.kind })),
      contact: { href: `mailto:${p.contactEmail ?? company.contact.email}`, label: "Ask" },
    },
    storeSlots: storeSlotsOf(p),
    privacyUrl: publicRegistry.find((r) => r.slug === p.slug)?.privacyUrl,
  }));
const STRINGS = { privacy: "Privacy", support: "Support", supportUrl: "/support", statusLink: "Status", screenEmpty: "No screenshot" };

describe.each(SUPPORTED_LOCALES)("%s: every product card target works", (locale) => {
  const msgs = messages(locale);
  it("index rows", () => {
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={msgs} timeZone="Europe/Istanbul">
        <ProductUniverse items={items()} strings={STRINGS} />
      </NextIntlClientProvider>,
    );
    const rows = [...container.querySelectorAll<HTMLElement>('[data-testid="universe-row"]')];
    expect(rows.length, "a row per product").toBe(items().length);
    for (const row of rows) {
      const slug = row.dataset.slug!;
      for (const href of anchors(row)) {
        const other = href && /^\/projects\/([^/?#]+)/.exec(href)?.[1];
        const verdict = judge(href, other && slugs.has(other) ? other : slug, locale);
        expect(verdict.ok ? "ok" : `${slug} ${href}: ${verdict.why}`).toBe("ok");
      }
    }
  });
  it("home cards: the product route exists in this language and the registry names the same route", () => {
    for (const project of projects) {
      const record = publicRegistry.find((r) => r.slug === project.slug)!;
      expect(record.primaryCta.url).toBe(`/projects/${project.slug}`);
      expect(judge(record.primaryCta.url, project.slug, locale)).toEqual({ ok: true });
      for (const l of storeLinksOf(project)) expect(judge(l.href, project.slug, locale)).toEqual({ ok: true });
      for (const u of [record.privacyUrl, record.supportUrl]) expect(judge(u, project.slug, locale)).toEqual({ ok: true });
    }
  });
});

/** Rule: Ostinato is linked on iOS only; Google Play is never linked nor called available. */
describe.each(SUPPORTED_LOCALES)("%s: Ostinato is iOS only", (locale) => {
  const msgs = messages(locale);
  const soon = (msgs.status as Record<string, string>).comingSoon;
  const ostinato = projects.find((p) => p.slug === "ostinato")!;
  const record = publicRegistry.find((r) => r.slug === "ostinato")!;

  it("registry: iOS live with the App Store address, no Android surface", () => {
    expect(record.surfaces.map((s) => s.kind)).toEqual(["ios"]);
    expect(record.surfaces[0].status).toBe("live");
    expect(record.surfaces[0].url).toMatch(/^https:\/\/apps\.apple\.com\/app\/id\d+$/);
  });

  it("card and page: App Store link, Google Play never a link (absent or coming-soon word)", () => {
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={msgs} timeZone="Europe/Istanbul">
        <ProductUniverse items={items().filter((i) => i.slug === "ostinato")} strings={STRINGS} />
        <ProductPage project={ostinato} />
      </NextIntlClientProvider>,
    );
    const all = anchors(container);
    expect(all.some((h) => /apps\.apple\.com\/app\/id6794717868/.test(h ?? ""))).toBe(true);
    expect(all.some((h) => /play\.google\.com|appdistribution|testflight/i.test(h ?? ""))).toBe(false);
    const slots = [...container.querySelectorAll('[data-store-soon="true"]')];
    // Since YL-022 a store the record does not name draws no slot: Google Play is absent for Ostinato.
    // If a slot for it ever returns it must be the coming-soon word and never a link.
    for (const slot of slots) {
      expect(slot.textContent).toContain("Google Play");
      expect(slot.textContent).toContain(soon);
      expect(slot.closest("a")).toBeNull();
    }
    // The card itself names Google Play only as the coming-soon slot, never as plain text.
    const card = render(
      <NextIntlClientProvider locale={locale} messages={msgs} timeZone="Europe/Istanbul">
        <ProductUniverse items={items().filter((i) => i.slug === "ostinato")} strings={STRINGS} />
      </NextIntlClientProvider>,
    ).container;
    const soonSlots = [...card.querySelectorAll('[data-store-soon="true"]')];
    const outside = soonSlots.reduce((t, el) => t.replace(el.textContent ?? "", ""), card.textContent ?? "");
    expect(outside.includes("Google Play"), "Google Play outside a coming-soon slot on the card").toBe(false);
    // Prose may name Google Play conditionally (price note); it must never sit inside a link.
    for (const el of within(container).queryAllByText(/Google Play/)) expect(el.closest("a")).toBeNull();
  });
});
