import { describe, expect, it } from "vitest";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { CLOSED_TEST_HREF, firstPublicLink, isComingSoon, storeLinksOf } from "@/lib/store-slots";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { STATUS_PILL_KEY } from "@/lib/status-pill-key";

// YL-024b audit as a test: for every product and all 14 languages the status
// shown, the button target and the product text must agree with the registry
// (the single source) and with each other. The expectation table is written by
// hand on purpose (registry as of 2026-12-22): live x2, beta x1, research x4.
const EXPECTED = {
  braavolabs: { lifecycle: "beta", pill: "beta", store: "apps.apple.com", primary: "web" },
  lifeos: { lifecycle: "live", pill: "live", store: "apps.apple.com", primary: "appstore" },
  ostinato: { lifecycle: "live", pill: "live", store: "apps.apple.com", primary: "appstore" },
  gravita: { lifecycle: "research", pill: "comingSoon", store: null, primary: "none" },
  lissom: { lifecycle: "research", pill: "comingSoon", store: null, primary: "none" },
  jablab: { lifecycle: "research", pill: "comingSoon", store: null, primary: "none" },
  choreia: { lifecycle: "research", pill: "comingSoon", store: null, primary: "none" },
} as const;

type Msgs = {
  status: Record<string, string>;
  product: Record<string, Record<string, string>>;
};

async function load(locale: string): Promise<Msgs> {
  return (await import(`../messages/${locale}.json`)).default as Msgs;
}

describe("product cards and pages: status, buttons and text in all 14 languages", () => {
  it("covers every product and every supported language", () => {
    expect(SUPPORTED_LOCALES).toHaveLength(14);
    expect(projects.map((p) => p.slug).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))("%s: status, registry and store target agree", (slug, exp) => {
    const project = projects.find((p) => p.slug === slug)!;
    const record = publicRegistry.find((r) => r.slug === slug)!;
    expect(record.lifecycle).toBe(exp.lifecycle);
    expect(STATUS_PILL_KEY[project.status]).toBe(exp.pill);
    expect(isComingSoon(project)).toBe(exp.pill === "comingSoon");

    // every real link: https, no closed-test listing, no placeholder
    const real = project.links.filter((l) => l.href);
    for (const l of real) {
      expect(l.href, `${slug} ${l.kind}`).toMatch(/^https:\/\/[^\s/]+\.[^\s/]+/);
      expect(CLOSED_TEST_HREF.test(l.href as string), `${slug} ${l.kind} closed-test`).toBe(false);
    }

    const stores = storeLinksOf(project);
    if (exp.store) {
      expect(stores.length, `${slug} needs a real store page`).toBeGreaterThan(0);
      for (const s of stores) expect(new URL(s.href).host).toBe(exp.store);
      // the store page must be the one the registry has verified, as a live surface
      for (const s of stores) {
        const surface = record.surfaces.find((x) => x.url === s.href);
        expect(surface, `${slug}: ${s.href} not in registry`).toBeTruthy();
        expect(surface!.status).toBe("live");
      }
    } else {
      // no fake store button: research products carry no store link anywhere
      expect(stores).toEqual([]);
      expect(real.filter((l) => l.kind === "appstore" || l.kind === "playstore")).toEqual([]);
      expect(record.surfaces).toEqual([]);
    }

    // primary button
    const primary = firstPublicLink(project, project.primaryCtaKind ?? "web");
    if (exp.primary === "none") expect(primary).toBeUndefined();
    else {
      expect(primary, `${slug} primary button`).toBeTruthy();
      const host = new URL(primary as string).host;
      expect(host, `${slug} primary host`).toBe(exp.primary === "web" ? "braavolabs.com" : "apps.apple.com");
    }

    // card button leads to the product's own information page, which exists
    expect(record.primaryCta.url).toBe(`/projects/${slug}`);
  });

  it.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: product text matches the status shown", async (locale) => {
    const m = await load(locale);
    const soonLabel = m.status.comingSoon;
    expect(soonLabel).toBeTruthy();
    for (const [slug, exp] of Object.entries(EXPECTED)) {
      const p = m.product[slug];
      for (const key of ["eyebrow", "lede", "ctaTitle", "ctaBody", "ctaPrimary", "ctaSecondary", "r4v"]) {
        expect(p?.[key]?.trim(), `${locale}.product.${slug}.${key}`).toBeTruthy();
      }
      if (exp.pill === "comingSoon") {
        // research: the page says "coming soon" where it states status, and its
        // button is not a store button
        expect(p.eyebrow, `${locale} ${slug} eyebrow`).toContain(soonLabel);
        expect(p.r4v, `${locale} ${slug} r4v`).toContain(soonLabel);
        expect(p.ctaPrimary).toBe(soonLabel);
      } else {
        // live or beta: never "coming soon" in the status places
        expect(p.eyebrow, `${locale} ${slug} eyebrow`).not.toContain(soonLabel);
        expect(p.r4v, `${locale} ${slug} r4v`).not.toContain(soonLabel);
        expect(p.ctaPrimary).not.toBe(soonLabel);
      }
    }
    // YL-024b: the coding agent and the Company are roadmap items in the showcase,
    // so the hero line must not present them as available
    if (locale === "en") expect(m.product.braavolabs.lede).toMatch(/on the roadmap/);
    expect(m.product.braavolabs.lede).not.toMatch(/^Chat, a coding agent|^Sohbet, kodlama ajanı/);
    // the in-store products promise a store button; their wording names it
    expect(m.product.lifeos.ctaPrimary).toContain("App Store");
    expect(m.product.ostinato.ctaPrimary).toContain("App Store");
  });
});
