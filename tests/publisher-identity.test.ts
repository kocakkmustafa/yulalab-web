import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { company, CONTROLLER_LINE, providerLine } from "@/data/company";
import { LEGAL_PLACES } from "@/data/legal-places";
import { PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";

const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const LOCALES = ["de", "fr", "es-419", "pt-BR", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"];

describe("published publisher / data-controller record (REL-03, founder decision 2026-10-29)", () => {
  it("company carries the confirmed record: sole proprietorship, email only", () => {
    expect(company.legalName).toBe("Yula Lab");
    expect(company.publisher).toEqual({
      controller: "Mustafa Kaan Koçak (Yula Lab)",
      businessType: { tr: "şahıs işletmesi", en: "sole proprietorship" },
      country: "Türkiye",
    });
    expect(company.contact.email).toBe("support@yulalab.com");
  });

  it("renders the controller without repeating the legal name, followed by the business type", () => {
    expect(CONTROLLER_LINE).toBe(
      company.publisher.controller.includes(company.legalName)
        ? company.publisher.controller
        : `${company.legalName} — ${company.publisher.controller}`,
    );
    expect(CONTROLLER_LINE).not.toContain(`${company.legalName} — ${company.legalName}`);
    // With the next texts on, the line of `legal-places.ts` follows; with made-up places: release-day.test.tsx.
    const more = (locale: "tr" | "en") => (PRIVACY_NOTICE_LIVE ? `. ${LEGAL_PLACES.line1![locale]}` : "");
    expect(providerLine("tr")).toBe(`Mustafa Kaan Koçak (Yula Lab) — şahıs işletmesi${more("tr")}`);
    expect(providerLine("en")).toBe(`Mustafa Kaan Koçak (Yula Lab) — sole proprietorship${more("en")}`);
  });

  it.each(["braavolabs", "burunfarki", "lifeos", "motion"])("%s privacy names the provider line and no postal address", (slug) => {
    const page = read(`src/app/[locale]/privacy/${slug}/page.tsx`);
    expect(page).toContain("{providerLine(locale)}");
    expect(page).not.toMatch(/publisher\.address|"Adres"|Kayseri|Melikgazi/);
  });

  it("main privacy, terms and structured data show no postal address", () => {
    for (const rel of ["src/app/[locale]/privacy/page.tsx", "src/app/[locale]/terms/page.tsx"]) {
      const page = read(rel);
      // The terms also show the line as it stood until a day (`before`), for the earlier terms.
      expect(page).toMatch(/\bproviderLine\(locale(?:, before)?\)/);
      expect(page).not.toMatch(/publisher\.address|"Adres"|Kayseri|Melikgazi/);
    }
    // WEB-026: the legal name (founder decision 2026-12-02, "Yula Lab") is now published; the postal address still is not.
    expect(read("src/components/common/JsonLd.tsx")).not.toMatch(/publisher\.address/);
  });

  it.each(LOCALES)("%s catalogue translates the business type and drops the Address label", (locale) => {
    const catalogue = JSON.parse(read(`messages/content-${locale}.json`)) as Record<string, string>;
    expect(catalogue["sole proprietorship"]?.trim()).toBeTruthy();
    expect(catalogue).not.toHaveProperty(["Address"]);
    expect(JSON.stringify(catalogue)).not.toMatch(/Kayseri|Melikgazi|Bülbül/);
  });
});
