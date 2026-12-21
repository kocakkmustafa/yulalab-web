import { expect, test } from "@playwright/test";

// YL-016 (Next 16): the journey's mobile menu returns focus to its button on
// dismissal, and leaves it on the chosen same-page target after a fragment link.
// Next 16's router no longer focuses a hash target, so ExperienceHeader owns both.

const ROOT = '[data-yula-experience="true"]';
const HEADER = "[data-experience-static] header";

test.use({ hasTouch: true });

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort());
  await page.setViewportSize({ width: 568, height: 320 });
});

for (const locale of ["tr", "en"] as const) {
  test(`Escape closes the journey menu and returns focus to its button (${locale})`, async ({ page }) => {
    await page.goto(locale === "en" ? "/en" : "/");
    await expect(page.locator(ROOT)).toHaveAttribute("data-loader-visible", "false");
    const menu = page.locator(`${HEADER} details`);
    const summary = menu.locator("summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveAttribute("open", "");
    const link = menu.locator('a[href="#experience-manifesto"]');
    await link.focus();
    await page.keyboard.press("Escape");
    await expect(menu).not.toHaveAttribute("open", "");
    await expect(summary).toBeFocused();
    // A later frame must not move focus elsewhere.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(summary).toBeFocused();
    await expect(page).not.toHaveURL(/#experience-manifesto$/);
  });

  test(`a keyboard-chosen fragment keeps focus on its target (${locale})`, async ({ page }) => {
    await page.goto(locale === "en" ? "/en" : "/");
    await expect(page.locator(ROOT)).toHaveAttribute("data-loader-visible", "false");
    const menu = page.locator(`${HEADER} details`);
    await menu.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveAttribute("open", "");
    await menu.locator('a[href="#experience-manifesto"]').focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#experience-manifesto$/);
    await expect(menu).not.toHaveAttribute("open", "");
    const target = page.locator("[data-experience-static] #experience-manifesto");
    await expect(target).toBeFocused();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(target).toBeFocused();
  });
}
