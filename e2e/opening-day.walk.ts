import { expect, test, type Page } from "@playwright/test";
import pages from "../scripts/opening-pages.json";
import { localePath, SUPPORTED_LOCALES as LOCALES } from "../src/i18n/locales";

/**
 * The browser walk of the full opening (YL-088, YL-050): every page of the sitemap and every form, in every language.
 * It only reads: any request that is not GET or HEAD is cut off, and no form is sent. So it may be run again and again.
 * How to run it: e2e/opening-day.playwright.config.ts.
 */
const base = new URL(process.env.OPENING_URL!);

test.beforeEach(({ page }) =>
  page.route("**/*", (route) => (["GET", "HEAD"].includes(route.request().method()) ? route.continue() : route.abort())));

/** The paths of the sitemap, by language. The sitemap names the published origin; only the path is taken from it. */
async function pathsOf(page: Page, locale: string): Promise<string[]> {
  const xml = await (await page.request.get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]).pathname);
  const prefix = (path: string) => LOCALES.find((one) => path === `/${one}` || path.startsWith(`/${one}/`)) ?? "en";
  return [...new Set(paths.filter((path) => prefix(path) === locale))];
}

for (const locale of LOCALES) {
  test(`${locale}: every page of the sitemap opens in its language`, async ({ page }) => {
    const paths = await pathsOf(page, locale);
    expect(paths.length, "pages in the sitemap").toBeGreaterThan(10);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(`${new URL(page.url()).pathname}: ${error.message}`));
    for (const path of paths) {
      const answer = await page.goto(path);
      expect.soft(answer?.status(), path).toBe(200);
      await expect.soft(page.locator("html"), path).toHaveAttribute("lang", locale);
      await expect.soft(page.locator("h1").first(), path).toBeAttached();
      expect.soft(await page.evaluate(() => document.documentElement.id), path).not.toBe("__next_error__");
    }
    expect(errors).toEqual([]);
  });

  test(`${locale}: every form is there and can be used`, async ({ page }) => {
    for (const form of pages.forms) {
      const path = localePath(locale, form.path);
      const answer = await page.goto(path);
      expect.soft(answer?.status(), path).toBe(200);
      const found = page.locator("main form").first();
      // A form that is there is in the page as it comes; a page without one is said at once, without a wait.
      const count = await found.count();
      expect.soft(count, `${path}: no form`).toBe(1);
      if (!count) continue;
      await expect.soft(found, `${path}: the form is hidden`).toBeVisible({ timeout: 15_000 });
      for (const name of form.fields) await expect.soft(found.locator(`[name="${name}"]`), `${path}: field ${name}`).toBeEditable();
      await expect.soft(found.locator("button[type=submit]"), `${path}: send button`).toBeEnabled({ timeout: 15_000 });
    }
  });
}
