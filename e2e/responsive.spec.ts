import { test, expect } from "@playwright/test";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";

/**
 * Roadmap Y-P1-001 expects zero horizontal overflow from 320 to 1920.
 *
 * This was not hypothetical: every page scrolled sideways at 320px because
 * the footer's contact address (19 unbreakable characters) needed 152px
 * inside a 116px grid column, which widened the document by 12px. It was
 * site-wide and had shipped. One narrow-viewport assertion would have
 * caught it at any point.
 */
const ROUTES = [
  "/tr",
  "/",
  "/tr/projects",
  "/tr/projects/lifeos",
  "/tr/privacy",
  "/tr/transparency",
  "/tr/contact",
];
const WIDTHS = [320, 375, 768, 1440];

for (const width of WIDTHS) {
  for (const route of ROUTES) {
    test(`no horizontal overflow at ${width}px on ${route}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(route);
      const { client, scroll } = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      expect(scroll, `${route} at ${width}px scrolls sideways`).toBeLessThanOrEqual(client);
    });
  }
}

// YL-043h: on a tablet the first cards of the home page are at their narrowest, and the longest words decide. German stood
// 37 px out of the window at 768 px, Italian 9 px, Spanish, French and Portuguese 2 px; the list above reads Turkish and
// English only. YL-043k: on the smallest phone German stood 16 px out, by the same cards.
for (const locale of SUPPORTED_LOCALES) {
  test(`no horizontal overflow of the home page on the smallest phone and a tablet: ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(localePath(locale));
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const width of [320, 359, 768, 800, 820, 1023]) {
      await page.setViewportSize({ width, height: 1024 });
      const { client, scroll } = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      // Against the width that was set too: a phone can lay a page that is too wide out wider.
      expect.soft(scroll, `${locale} at ${width}px scrolls sideways`).toBeLessThanOrEqual(Math.min(client, width));
    }
  });
}
