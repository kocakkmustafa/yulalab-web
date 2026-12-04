// @vitest-environment jsdom
import type { AnchorHTMLAttributes } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import SupportPage from "@/app/[locale]/support/page";
import { company } from "@/data/company";
import { productShowcase } from "@/data/product-showcase";
import { SUPPORT_PRODUCT_FAQ, SUPPORT_PRODUCT_FAQ_MAX, supportProductFaq } from "@/data/support-faq";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { localized } from "@/lib/localized";
import en from "../messages/en.json";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("@/i18n/navigation", () => ({
  Link: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}));

afterEach(cleanup);

/**
 * WEB-038: /support carries a first-reply TARGET (never a commitment), product questions taken from each
 * product page's own FAQ (at most five per product), and exactly one support address.
 */
async function show(locale: Locale) {
  const page = await SupportPage({ params: Promise.resolve({ locale }) });
  return render(
    // The page reads the locale only; its copy comes from text()/localized(), not from the messages catalog.
    <NextIntlClientProvider locale={locale} messages={en} timeZone="Europe/Istanbul">
      {page}
    </NextIntlClientProvider>,
  );
}

const EXPECTED_COUNTS: Record<string, number> = { lifeos: 4, braavolabs: 5, ostinato: 3 };

describe.each(SUPPORTED_LOCALES)("%s /support (WEB-038)", (locale) => {
  it("shows the first-reply target, links to the privacy policy for personal data requests, and promises nothing", async () => {
    const { container } = await show(locale);
    const target = container.querySelector<HTMLElement>('[data-testid="support-response-target"]');
    expect(target, "target line").not.toBeNull();
    expect(target!.textContent).toMatch(/3/);
    const link = target!.querySelector<HTMLAnchorElement>('a[data-testid="support-response-privacy"]');
    expect(link?.getAttribute("href")).toBe("/privacy");
    // No second time limit is written for personal data requests: only the single target number appears.
    expect(target!.textContent!.match(/\d+/g)).toEqual(["3"]);
  });

  it("lists at most five questions per product, from the product pages' own FAQ", async () => {
    const { container } = await show(locale);
    const root = container.querySelector<HTMLElement>('[data-testid="support-product-faq"]')!;
    expect(root).not.toBeNull();
    const sections = [...root.querySelectorAll<HTMLElement>("section[data-product]")];
    expect(sections.map((s) => s.dataset.product)).toEqual(["lifeos", "braavolabs", "ostinato"]);
    for (const section of sections) {
      const slug = section.dataset.product!;
      const details = section.querySelectorAll("details");
      expect(details.length, slug).toBe(EXPECTED_COUNTS[slug]);
      expect(details.length, slug).toBeLessThanOrEqual(SUPPORT_PRODUCT_FAQ_MAX);
      const asked = [...details].map((d) => d.querySelector("summary span")?.textContent);
      const wanted = productShowcase[slug].faq
        .filter((item) => SUPPORT_PRODUCT_FAQ.find((p) => p.slug === slug)!.questions.some((q) => q === item.question.en))
        .map((item) => localized(item.question, locale));
      expect(asked).toEqual(wanted);
    }
  });

  it("uses a single support address and no other email address", async () => {
    const { container } = await show(locale);
    const addresses = new Set(container.innerHTML.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) ?? []);
    expect([...addresses]).toEqual([company.contact.email]);
  });
});

describe("support product questions: allowlist", () => {
  it("every listed question exists in the product's showcase FAQ and the result is at most five per product", () => {
    const resolved = supportProductFaq();
    expect(resolved.map((p) => p.slug)).toEqual(["lifeos", "braavolabs", "ostinato"]);
    for (const product of resolved) {
      expect(product.items.length, product.slug).toBe(EXPECTED_COUNTS[product.slug]);
      expect(product.items.length, product.slug).toBeLessThanOrEqual(SUPPORT_PRODUCT_FAQ_MAX);
    }
  });

  it("leaves out the release-bound Braavolabs question and the frozen Motion apps", () => {
    const braavolabs = supportProductFaq().find((p) => p.slug === "braavolabs")!;
    expect(braavolabs.items.some((i) => /What is new in Braavolabs/i.test(i.question.en))).toBe(false);
    expect(supportProductFaq().some((p) => ["jablab", "gravita", "lissom", "choreia"].includes(p.slug))).toBe(false);
  });

  it("selected answers make no price or legal commitment", () => {
    // Money amounts, price words, refunds, trials, warranties and service levels. The bare word "subscription" is not
    // in the list on purpose: LifeOS "Do I need an account?" says an account is only needed for subscription
    // features, a feature description already published on the product page, not a price or legal promise.
    const money = /[$€₺£]|\b(USD|TRY|EUR)\b|price|pricing|fiyat|ücret|refund|iade|trial|deneme|warranty|garanti|SLA\b/i;
    for (const product of supportProductFaq()) {
      for (const item of product.items) {
        expect(`${item.question.en} ${item.answer.en}`, `${product.slug}: ${item.question.en}`).not.toMatch(money);
        expect(`${item.question.tr} ${item.answer.tr}`, `${product.slug}: ${item.question.tr}`).not.toMatch(money);
      }
    }
  });

  it("the target sentence is a target in both source languages, not a promise", async () => {
    for (const locale of ["tr", "en"] as const) {
      const { container, unmount } = await show(locale);
      const text = container.querySelector('[data-testid="support-response-target"]')!.textContent!;
      if (locale === "en") {
        expect(text).toContain("target");
        expect(text).toMatch(/not a commitment or a service level agreement/);
        expect(text).not.toMatch(/guarantee|within 3|always/i);
      } else {
        expect(text).toContain("hedef");
        expect(text).toMatch(/taahhüt ya da hizmet seviyesi sözü değildir/);
        expect(text).not.toMatch(/garanti|içinde yanıtlarız/i);
      }
      unmount();
    }
  });

  it("keeps the page's own product page links reachable: the general FAQ is untouched", async () => {
    const { container } = await show("en");
    const general = within(container).getByText("Do these apply to the Motion apps (Choreia · Lissom · Gravita · JabLab · Ostinato)?");
    expect(general).toBeTruthy();
    expect(container.querySelectorAll("details").length).toBe(8 + 4 + 5 + 3);
  });
});
