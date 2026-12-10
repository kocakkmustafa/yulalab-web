import { test, expect } from "@playwright/test";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { SUPPORT_PRODUCT_FAQ, SUPPORT_PRODUCT_FAQ_MAX } from "../src/data/support-faq";

// WEB-038: /support first-reply target line, per-product FAQ and a single support address,
// in all 14 locales. Turkish is the unprefixed root locale; the others sit under /<locale>.
const pathFor = (locale: string, route: string) => (locale === "tr" ? route : `/${locale}${route}`);

for (const locale of SUPPORTED_LOCALES) {
  test(`${pathFor(locale, "/support")} shows the reply target, product FAQ and one support address`, async ({ page }) => {
    const response = await page.goto(pathFor(locale, "/support"));
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Target line: visible, names 3 days, links to the privacy policy.
    const target = page.getByTestId("support-response-target");
    await expect(target).toBeVisible();
    await expect(target).toContainText("3");
    await expect(page.getByTestId("support-response-privacy")).toHaveAttribute(
      "href",
      pathFor(locale, "/privacy"),
    );

    // Product FAQ: one section per allowlisted product, at most five questions each.
    const sections = page.getByTestId("support-product-faq").locator("section[data-product]");
    await expect(sections).toHaveCount(SUPPORT_PRODUCT_FAQ.length);
    for (const { slug, questions } of SUPPORT_PRODUCT_FAQ) {
      const items = page.locator(`[data-testid="support-product-faq"] section[data-product="${slug}"] details`);
      await expect(items).toHaveCount(questions.length);
      expect(questions.length).toBeLessThanOrEqual(SUPPORT_PRODUCT_FAQ_MAX);
      // The first question opens and shows its answer.
      await items.first().locator("summary").click();
      await expect(items.first()).toHaveAttribute("open", "");
    }

    // Single support address: every mailto on the page points to the same one.
    const hrefs = await page.locator('a[href^="mailto:"]').evaluateAll((links) =>
      links.map((link) => (link.getAttribute("href") ?? "").slice("mailto:".length).split("?")[0]),
    );
    expect(hrefs.length).toBeGreaterThan(0);
    expect(new Set(hrefs)).toEqual(new Set(["support@yulalab.com"]));
  });
}
