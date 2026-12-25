import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { localePath } from "../src/i18n/locales";

/**
 * WEB-070: the accessibility statement page loads in all 14 languages, has one
 * h1, the single contact address, and no serious or critical axe violation.
 * Same blocking rule as accessibility.spec.ts: contrast is sampled after the
 * 500ms page-enter fade has settled, otherwise axe blends with the parent
 * opacity and reports a transient false positive.
 */
const LOCALES = ["tr", "en", "ar", "de", "es-419", "fr", "hi", "id", "it", "ja", "ko", "pl", "pt-BR", "zh-Hans"] as const;

async function expectNoBlockingViolations(page: Page, label: string) {
  const pageEntrance = page.locator(".page-enter").first();
  if ((await pageEntrance.count()) > 0) {
    await pageEntrance.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
    });
  }
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const blocking = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  const summary = blocking
    .map((violation) => `${violation.impact}: ${violation.id} — ${violation.help} (${violation.nodes.length} node(s))`)
    .join("\n");
  expect(summary, `${label}\n${summary}`).toBe("");
}

for (const locale of LOCALES) {
  const path = localePath(locale, "/accessibility");

  test(`accessibility statement loads with one h1 and the contact address (${locale})`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    if (locale === "ar") await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Scoped to <main>: the footer carries the same mailto link.
    await expect(page.locator('main a[href="mailto:support@yulalab.com"]')).toHaveCount(1);
    await expect(page.locator('main a[href="mailto:support@yulalab.com"]')).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/186|lighthouse/i);
  });

  test(`no serious or critical accessibility violations on the statement (${locale})`, async ({ page }) => {
    await page.goto(path);
    await expectNoBlockingViolations(page, path);
  });
}

test("/accessibility is in the sitemap for the default, an LTR and the RTL locale", async ({ request }) => {
  const xml = await (await request.get("/sitemap.xml")).text();
  expect(xml).toContain("https://yulalab.com/accessibility");
  expect(xml).toContain("https://yulalab.com/tr/accessibility");
  expect(xml).toContain("https://yulalab.com/ar/accessibility");
});
