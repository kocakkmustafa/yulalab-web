import { fillOstinatoCounts, OSTINATO_COUNTS } from "@/data/ostinato-counts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { projects } from "@/data/projects";

const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const MOTION = ["gravita", "lissom", "jablab", "ostinato", "choreia"];

// The first release sells subscriptions (user decision 2026-10-23); camera
// coaching stays closed. These were the "sales closed" phrasings per locale.
const RETIRED = /paid sales|ücretli satış|kostenpflichtiger Verkauf|ventes payantes|ventas (?:de pago|pagadas)|vendas pagas|有料販売|البيع المدفوع|المبيعات المدفوعة|vendite a pagamento|유료 판매|penjualan berbayar|płatna sprzedaż|भुगतान वाली बिक्री|付费销售|If subscriptions are enabled|Abonelikler açılırsa|cannot start subscription purchases|satın alma başlatılamaz/i;

describe("Motion sales-open copy", () => {
  it.each(SUPPORTED_LOCALES)("%s messages carry no retired sales-closed claim", (locale) => {
    expect(read(`messages/${locale}.json`)).not.toMatch(RETIRED);
    if (locale !== "tr" && locale !== "en") {
      expect(read(`messages/content-${locale}.json`)).not.toMatch(RETIRED);
    }
  });

  it.each([
    "src/app/[locale]/support/page.tsx",
    "src/app/[locale]/privacy/motion/page.tsx",
    ...MOTION.map((slug) => `src/data/projects/${slug}.ts`),
  ])("%s carries no retired sales-closed claim", (rel) => {
    expect(read(rel)).not.toMatch(RETIRED);
  });

  // YL-024b6 (founder decision 5, 2026-12-22): the four apps are "in research". Their texts no
  // longer state a free-lesson count or a store subscription; tests/research-products.test.ts
  // guards that in all 14 languages. Here only the data stays pinned.
  it.each(["jablab", "gravita", "lissom", "choreia"])("%s is a research product with no count or store text in TR and EN", (slug) => {
    const project = projects.find((p) => p.slug === slug)!;
    expect(project.status).toBe("research");
    for (const text of [project.short.en, project.description.en, project.short.tr, project.description.tr]) {
      expect(text).not.toMatch(/\d/);
    }
  });

  // Ostinato counts follow ADR-002 (WEB-P0-10c, 2026-11-13): guitar and ear-training lesson counts come
  // from the copied source file (lessons only; tests are not mentioned). 690 is a
  // file count and 676 is not on main: neither is written on the site. Voice
  // and piano are not in the shipped pack (WEB-011). Guitar level 1 (39 lessons) and ear
  // training level 1 (24 lessons) are free, and paid lessons open with an
  // Ostinato membership only: Motion+ is not in its store submission
  // (founder-approved ear-training copy, 2026-11-03).
  it("states Ostinato's open guitar and ear training courses, v1 size and store membership in TR and EN", () => {
    const project = projects.find((p) => p.slug === "ostinato")!;
    for (const text of [project.short.en, project.description.en].map(fillOstinatoCounts)) {
      expect(text).toMatch(new RegExp(`[Gg]uitar .*${OSTINATO_COUNTS.gtrLessons} lessons`));
      expect(text).toMatch(new RegExp(`ear training with ${OSTINATO_COUNTS.earLessons}(?: lessons)?`));
      expect(text).toMatch(new RegExp(`${OSTINATO_COUNTS.totalLessons} lessons in total`));
      expect(text).not.toMatch(/test lessons|\+\s?[257]\b/);
      expect(text).not.toMatch(/\b(690|676|240)\b|grows to/);
      expect(text).toMatch(/Guitar level 1 \(39 lessons\) and ear training level 1 \(24 lessons\) are free/);
      // WEB-011: voice and piano are not in the shipped pack; Google Play has no listing.
      expect(text).not.toMatch(/[Vv]oice and piano|coming soon|Google Play/i);
      expect(text).not.toMatch(/four courses/i);
      expect(text).toMatch(/Ostinato membership through the App Store\./);
      expect(text).not.toMatch(/Motion\+|155|not recorded/);
    }
    for (const text of [project.short.tr, project.description.tr].map(fillOstinatoCounts)) {
      expect(text).toMatch(new RegExp(`Gitar.*${OSTINATO_COUNTS.gtrLessons} dersle`));
      expect(text).toMatch(new RegExp(`kulak eğitimi.*${OSTINATO_COUNTS.earLessons} dersle gelir`));
      expect(text).toMatch(new RegExp(`toplam ${OSTINATO_COUNTS.totalLessons} ders`));
      expect(text).not.toMatch(/test dersi|\+\s?[257]\b/);
      expect(text).not.toMatch(/\b(690|676|240)\b|büyüyor/);
      expect(text).toMatch(/kulak eğitiminin ilk seviyesi \(24 ders\)/);
      expect(text).not.toMatch(/dört kurs/i);
      expect(text).not.toMatch(/[Şş]an ve piyano|yakında|Google Play/i);
      expect(text).toMatch(/Ostinato üyeliğiyle App Store üzerinden/);
      expect(text).not.toMatch(/Motion\+|155|kaydedilmez/);
    }
  });
});
