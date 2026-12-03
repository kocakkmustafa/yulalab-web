import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import AccessibilityPage, { generateMetadata } from "@/app/[locale]/accessibility/page";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { company } from "@/data/company";

// Same boundaries as locale-pages.test.tsx: no Next request/navigation I/O reaches the page.
vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));

const messagesDir = path.resolve(import.meta.dirname, "../messages");
const load = (file: string) => JSON.parse(readFileSync(path.join(messagesDir, file), "utf8"));
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const render = (element: ReactElement, locale: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={load(`${locale}.json`)} now={new Date("2026-12-03T09:00:00Z")}>
      {element}
    </NextIntlClientProvider>,
  );
const page = async (locale: string) => render(await AccessibilityPage({ params: Promise.resolve({ locale }) }), locale);

/** English source sentences the page asks the twelve content catalogues to translate. */
const CATALOGUE_KEYS = [
  "Accessibility Statement",
  "How accessible yulalab.com aims to be: the target standard, what we measured, known limits and how to reach us.",
  "Accessibility",
  "Last measured",
  "Yula Lab wants yulalab.com to be usable by as many people as possible, including people who rely on assistive technology. This page says plainly what we aim for, what we have measured and what we have not tested yet.",
  "1. Target standard",
  "We aim for WCAG 2.2 level AA. This is a target, not a statement that every page already meets it.",
  "2. Scope",
  "This statement covers the yulalab.com website, which is offered in 14 languages. It does not cover the mobile apps.",
  "3. What we measured",
  "In the automated audit dated 2026-12-01, 31 pages were scanned in three languages (Turkish, English, Arabic) at desktop width, and no serious or critical findings came up. The 3D scene was left out of that scan. No automated scan was run in the other languages or at mobile width.",
  "An automated audit catches only part of the problems. These results do not replace testing by people who use assistive technology.",
  "4. Known limits",
  "A manual review and a screen reader walkthrough have not been done yet, and the 3D scene has not been tried with a screen reader. The 3D scene on the home page has a button that switches to a 2D linear view.",
  "5. Feedback and contact",
  "If you meet a barrier on the site, please write to us and tell us the page, your language and the assistive technology you use.",
] as const;

const OTHER_TWELVE = SUPPORTED_LOCALES.filter((locale) => locale !== "tr" && locale !== "en");

describe.each(SUPPORTED_LOCALES)("accessibility statement SSR in %s", (locale) => {
  it("renders one h1, the single contact address and the WCAG 2.2 target", async () => {
    const html = await page(locale);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain(`href="mailto:${company.contact.email}"`);
    expect(html).toContain("WCAG 2.2");
  });

  it("states the measurement date and update date, and none of the retired claims", async () => {
    const html = await page(locale);
    expect(html).toContain("2026-12-01");
    expect(html).toContain("2026-12-03");
    // The old draft misread the audit: 186 is 31 routes x 3 languages x 2 builds, not 14 languages.
    expect(html).not.toContain("186");
    // Lighthouse mode is unknown in the source, so no Lighthouse score is stated.
    expect(html).not.toMatch(/lighthouse/i);
    // No response-time promise.
    expect(html).not.toMatch(/24 ?(hours|saat)|48 ?(hours|saat)|business days|iş günü/i);
  });

  it("sets a locale-aware canonical address", async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ locale }) });
    expect(metadata.alternates?.canonical).toBe(locale === "tr" ? "/accessibility" : `/${locale}/accessibility`);
    expect(String(metadata.title).length).toBeGreaterThan(0);
  });
});

describe("accessibility statement wording", () => {
  it("makes no conformance, certificate, law or standard-compliance claim (TR and EN source)", async () => {
    const en = await page("en");
    const tr = await page("tr");
    expect(en).toContain("We aim for WCAG 2.2 level AA.");
    expect(tr).toContain("WCAG 2.2 AA düzeyini hedefliyoruz.");
    expect(en).not.toMatch(/\b(fully|conforms?|conformant|compliant|certified|certificate|guarantee[sd]?)\b/i);
    expect(tr).not.toMatch(/uyumludur|sertifika|garanti|tam uyum/i);
  });

  it("says the manual review and screen reader walkthrough have not been done", async () => {
    expect(await page("en")).toContain("A manual review and a screen reader walkthrough have not been done yet");
    expect(await page("tr")).toContain("Elle denetim ve ekran okuyucu turu henüz yapılmadı");
  });

  it("scopes the automated audit to three languages at desktop width, with the 3D scene left out", async () => {
    const en = await page("en");
    expect(en).toContain("31 pages were scanned in three languages (Turkish, English, Arabic) at desktop width");
    expect(en).toContain("The 3D scene was left out of that scan.");
    const tr = await page("tr");
    expect(tr).toContain("31 sayfa, üç dilde (Türkçe, İngilizce, Arapça), masaüstü genişliğinde");
    expect(tr).toContain("3B sahne bu taramanın dışında kaldı.");
  });
});

describe.each(OTHER_TWELVE)("accessibility statement catalogue in %s", (locale) => {
  const catalogue = load(`content-${locale}.json`) as Record<string, string>;

  it.each(CATALOGUE_KEYS)("translates %s", (key) => {
    expect(typeof catalogue[key]).toBe("string");
    expect(catalogue[key].trim().length).toBeGreaterThan(0);
    // A translation equal to the English key would be a silent English fallback.
    expect(catalogue[key]).not.toBe(key);
  });

  it("renders the translated title and body, not the English fallback", async () => {
    const html = await page(locale);
    expect(html).toContain(escaped(catalogue["Accessibility Statement"]));
    expect(html).toContain(escaped(catalogue["We aim for WCAG 2.2 level AA. This is a target, not a statement that every page already meets it."]));
    expect(html).not.toContain("A manual review and a screen reader walkthrough");
    expect(html).not.toContain("Accessibility Statement");
  });
});
