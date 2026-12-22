import { describe, expect, it } from "vitest";
import { projects } from "@/data/projects";
import { productShowcase } from "@/data/product-showcase";
import { publicRegistry } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { PRODUCT_ORDER } from "@/lib/product-index";
import { summariseStatus } from "@/lib/product-universe";
import { STATUS_PILL_KEY } from "@/lib/status-pill-key";
import { isComingSoon, isResearch, storeLinksOf, storeSlotsOf } from "@/lib/store-slots";

// YL-024b6 (founder decision 5, 2026-12-22): Gravita, Lissom, JabLab and Choreia are
// shown as "in research" in all 14 languages: no store, trial, price, lesson count,
// date or "notify me at launch". The state is ONE value (`status: "research"`); the
// pill, the pages, the index and the counts read it. This test is red on the old text.
const RESEARCH = ["gravita", "lissom", "jablab", "choreia"] as const;
const OLD_MESSAGE_KEYS = [
  "pitchTitle", "pitch1Title", "pitch1Body", "pitch2Title", "pitch2Body", "pitch3Title", "pitch3Body",
  "s1Kicker", "a1Title", "a1Body", "a2Title", "a2Body", "s2Kicker",
  "r1k", "r1v", "r2k", "r2v", "r3k", "r3v", "r4k", "r4v", "note", "interfaceNote", "ctaPrimary",
];
/** Anything that promises a store, a trial, a price, a count or a date. Digits are banned outright. */
const PROMISE = /\d|App\s?Store|Google\s?Play|Motion\+|TestFlight|\$|₺|€/i;
const REAL_PRODUCTS = ["lifeos", "braavolabs", "ostinato", ...RESEARCH];

type Msgs = {
  status: Record<string, string>;
  projectsIndex: Record<string, string>;
  product: Record<string, Record<string, string>>;
};
const load = async (locale: string): Promise<Msgs> => (await import(`../messages/${locale}.json`)).default as Msgs;
const loadContent = async (locale: string): Promise<Record<string, string>> =>
  (await import(`../messages/content-${locale}.json`)).default as Record<string, string>;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

describe("the four research products: one state value in the data", () => {
  it.each(RESEARCH)("%s: status research, registry research, pill 'research', no store anywhere", (slug) => {
    const project = projects.find((p) => p.slug === slug)!;
    const record = publicRegistry.find((r) => r.slug === slug)!;
    expect(project.status).toBe("research");
    expect(record.lifecycle).toBe("research");
    expect(isResearch(project)).toBe(true);
    expect(isComingSoon(project)).toBe(false);
    expect(STATUS_PILL_KEY[project.status]).toBe("research");
    expect(storeLinksOf(project)).toEqual([]);
    expect(storeSlotsOf(project)).toBeUndefined();
    expect(project.features).toEqual([]);
    expect(project.stats ?? []).toEqual([]);
  });

  it.each(RESEARCH)("%s: data text (tr and en) has no store, trial, price, count or date", (slug) => {
    const project = projects.find((p) => p.slug === slug)!;
    for (const field of [project.tagline, project.short, project.description]) {
      for (const lang of ["tr", "en"] as const) {
        expect(field[lang], `${slug} ${lang}`).not.toMatch(PROMISE);
        expect(field[lang]).not.toMatch(/coming soon|yakında|once the app is published|yayımlandığında|membership|üyelik|trial|deneme/i);
      }
    }
    expect(productShowcase[slug].features).toEqual([]);
    expect(productShowcase[slug].faq).toEqual([]);
    expect(productShowcase[slug].price).toBeUndefined();
  });

  it("status research agrees with the registry lifecycle for every product", () => {
    for (const project of projects) {
      const record = publicRegistry.find((r) => r.slug === project.slug)!;
      expect(project.status === "research", project.slug).toBe(record.lifecycle === "research");
    }
  });
});

describe.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: research wording on pages, pill and index", (locale) => {
  it("pill label exists and is not 'coming soon'", async () => {
    const m = await load(locale);
    expect(m.status.research?.trim()).toBeTruthy();
    expect(m.status.research).not.toBe(m.status.comingSoon);
  });

  it("the four product pages carry only research text", async () => {
    const m = await load(locale);
    for (const slug of RESEARCH) {
      const p = m.product[slug];
      for (const key of OLD_MESSAGE_KEYS) expect(p[key], `${slug}.${key} must be gone`).toBeUndefined();
      for (const key of ["eyebrow", "lede", "ctaTitle", "ctaBody", "ctaSecondary"]) {
        expect(p[key]?.trim(), `${slug}.${key}`).toBeTruthy();
      }
      expect(p.disclaimer, `${slug}.disclaimer: a present-tense coach/tool disclaimer for a product in research`).toBeUndefined();
      expect(p.ctaTitle).toBe(m.status.research);
      for (const key of ["lede", "ctaTitle", "ctaBody", "eyebrow"]) {
        expect(p[key], `${slug}.${key}`).not.toMatch(PROMISE);
      }
      expect(p.lede).toContain(projects.find((x) => x.slug === slug)!.name);
      expect(p.eyebrow, `${slug}.eyebrow`).not.toContain(m.status.comingSoon);
      expect(p.eyebrow, `${slug}.eyebrow takes its number from the product order`).toContain("{n}");
      expect(p.ctaBody).not.toContain(m.status.comingSoon);
    }
    // every product's page number is computed (not typed) so the series has no gap
    for (const slug of REAL_PRODUCTS) expect(m.product[slug].eyebrow, `${slug} eyebrow`).toContain("{n}");
  });

  it("the data texts are translated and the old English sentences are gone", async () => {
    if (locale === "tr" || locale === "en") return;
    const content = await loadContent(locale);
    for (const slug of RESEARCH) {
      const project = projects.find((p) => p.slug === slug)!;
      for (const en of [project.short.en, project.description.en, project.tagline.en]) {
        const value = content[en];
        expect(value, `${slug}: translation of "${en.slice(0, 40)}"`).toBeTruthy();
        expect(value, `${slug} ${locale}`).not.toMatch(/\d|App\s?Store|Google\s?Play|Motion\+/i);
      }
    }
    for (const key of Object.keys(content)) {
      expect(key, "old claim key still in the catalogue").not.toMatch(
        /once the app is published|Gravita offers|Lissom offers|JabLab offers|Choreia offers|Notify me at launch/,
      );
    }
  });

  it("the index sentence takes both numbers from the data", async () => {
    const m = await load(locale);
    expect(placeholders(m.projectsIndex.intro).sort()).toEqual(["live", "research"]);
    expect(placeholders(m.projectsIndex.summary).sort()).toEqual(["beta", "live", "research"]);
    expect(m.projectsIndex.intro).not.toMatch(/\{soon\}/);
  });
});

describe("the index numbers follow the data", () => {
  it("three usable products (live + beta) and four in research, equal to the registry", () => {
    const { live, beta, research } = summariseStatus(projects);
    const registryUsable = publicRegistry.filter((r) => r.lifecycle === "live" || r.lifecycle === "beta").length;
    const registryResearch = publicRegistry.filter((r) => r.lifecycle === "research").length;
    expect(live + beta).toBe(registryUsable);
    expect(research).toBe(registryResearch);
    // Burun Farki is not on the site and not counted; if a page for it appears this number changes on purpose.
    expect(live + beta).toBe(3);
    expect(research).toBe(4);
  });

  it("page numbers are the position in the one product order: 1 to 7, no gap", () => {
    expect(PRODUCT_ORDER).toHaveLength(projects.length);
    expect(PRODUCT_ORDER.map((s, i) => [s, i + 1])).toEqual([
      ["lifeos", 1], ["braavolabs", 2], ["ostinato", 3], ["gravita", 4], ["lissom", 5], ["jablab", 6], ["choreia", 7],
    ]);
  });
});
