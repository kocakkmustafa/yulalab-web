// @vitest-environment jsdom
import { fillOstinatoCounts, OSTINATO_COUNTS } from "@/data/ostinato-counts";
import type { ReactNode } from "react";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ProductFeatures } from "@/components/projects/ProductShowcase";
import { productShowcase, SHOWCASE_LABELS } from "@/data/product-showcase";
import { ostinato } from "@/data/projects/ostinato";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

vi.mock("@/components/common/Reveal", () => ({
  Reveal: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div>,
}));

afterEach(cleanup);

const catalogue = (locale: string) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as {
    product: Record<string, Record<string, string>>;
    status: Record<string, string>;
  };

// Stale-claim fixes of 2026-11-02, checked against each product's main
// branch: Braavolabs CLI 1.1.0 is published; a desktop download is not shown to be open.
// Ostinato (founder-approved ear-training copy, 2026-11-03): guitar (240
// lessons) and ear training (50 lessons) are open, voice and piano are not
// bundled yet; guitar level 1 (39 lessons) and ear training level 1 (24
// lessons) are free (lesson counts exclude the section test, WEB-011); paid lessons open with an Ostinato membership, without
// Motion+.
describe("product claims follow the main branches", () => {
  it("never offers Ostinato courses the app does not carry yet", () => {
    const en = catalogue("en").product.ostinato;
    const copy = [en.lede, en.a1Title, en.a1Body, en.a2Title, en.a2Body, en.r1v, ostinato.short.en, ostinato.description.en].map(fillOstinatoCounts).join(" ");
    expect(copy).not.toMatch(/four courses|every course opens with free lessons|voice level 1|piano level 1/i);
    expect(copy).toMatch(new RegExp(`${OSTINATO_COUNTS.gtrLessons} lessons`));
    expect(copy).toMatch(new RegExp(`${OSTINATO_COUNTS.earLessons} lessons`));
    expect(copy).not.toMatch(/\b(690|676|240)\b/);
    expect(copy).toMatch(/ear training level 1 \(24 lessons\)/);
    // WEB-011: voice and piano are not in the shipped pack, so no "coming soon" promise either.
    expect(copy).not.toMatch(/[Vv]oice and piano|coming soon|google play/i);
    const tr = catalogue("tr").product.ostinato;
    expect([tr.a1Title, tr.a2Title, tr.r1v].join(" ")).not.toMatch(/Dört kurs|[Şş]an|[Pp]iyano/);
  });

  it.each(SUPPORTED_LOCALES)("states the 39 free guitar and 24 free ear training lessons (section test excluded) in %s", (locale) => {
    const { r1v } = catalogue(locale).product.ostinato;
    expect(r1v).toMatch(/39/);
    expect(r1v).toMatch(/24/);
    expect(r1v).not.toMatch(/(?<![\d%])(40|25)(?![\d%])/);
  });

  it.each(SUPPORTED_LOCALES)("keeps Motion+ out of Ostinato's own copy in %s", (locale) => {
    expect(JSON.stringify(catalogue(locale).product.ostinato)).not.toMatch(/Motion\+/);
  });

  it("labels the Braavolabs desktop app as coming soon and the terminal as shipped", () => {
    const [desktop, terminal] = ["Desktop.", "Terminal."].map((title) => productShowcase.braavolabs.features.find((candidate) => candidate.title.en === title));
    expect(desktop?.soon).toBe(true);
    expect(desktop?.roadmap).toBeUndefined();
    expect(terminal).toBeDefined();
    expect(terminal?.soon).toBeUndefined();
    expect(terminal?.roadmap).toBeUndefined();
    expect(terminal?.body.en).toContain("on a Mac");
  });

  it.each(["tr", "en", "de", "ja"] as const)("renders the coming-soon chip in %s", (locale) => {
    const { container } = render(<ProductFeatures slug="braavolabs" locale={locale} />);
    const soon = container.querySelectorAll('li[data-soon="true"]');
    expect(soon).toHaveLength(1);
    const chip = soon[0].querySelector("p")?.textContent?.trim();
    expect(chip).toBeTruthy();
    if (locale === "tr") expect(chip).toBe(SHOWCASE_LABELS.soon.tr);
    if (locale === "en") expect(chip).toBe(SHOWCASE_LABELS.soon.en);
    // The chip reads the same as the site's own "Coming soon" status pill.
    expect(chip).toBe(catalogue(locale).status.comingSoon);
  });
});
