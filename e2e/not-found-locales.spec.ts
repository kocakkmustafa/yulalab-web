import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";

/**
 * WEB-077: an unknown address answers a real 404 and the localized "not found"
 * page in every one of the fourteen locales (not a 200, not a redirect).
 * core-routes.spec.ts covers tr and en in depth; this file adds the other
 * twelve and checks the same contract for all fourteen, with the heading and
 * home label read from the locale's own messages file so a silent fall back
 * to another language fails the test.
 *
 * The random path starts with a four-letter part ("yula-404-…") on purpose: a
 * first segment of two or three letters (optionally dashed, e.g. /sv/privacy,
 * /yok-xyz/x) with a path under it is read by src/middleware.ts as a language
 * tag it does not support and answers a bare, bodyless 404. A lone short path
 * (/faq) is an ordinary unknown address with the localized 404 (WEB-135,
 * e2e/short-path-404.spec.ts).
 */
// The locale list and the locale prefix come from src (single source, like core-routes.spec.ts):
// "tr" is unprefixed, every other locale answers under "/<locale>".

type Copy = { notFound: { title: string }; common: { home: string } };
const copyFor = (locale: string): Copy =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Copy;
const randomPath = () => `/yula-404-${Math.random().toString(36).slice(2, 10)}`;

for (const locale of SUPPORTED_LOCALES) {
  // Test titles stay fixed (Playwright reloads this file in each worker); only the path is random.
  test.describe(`unknown address (${locale})`, () => {
    test("answers 404, not 200 and not a redirect", async ({ request }) => {
      const response = await request.get(localePath(locale, randomPath()), { maxRedirects: 0 });
      expect(response.status()).toBe(404);
      expect(response.headers()["location"]).toBeUndefined();
    });

    test("renders the localized not-found page", async ({ page }) => {
      const copy = copyFor(locale);
      const missing = localePath(locale, randomPath());
      expect(copy.notFound.title.trim().length).toBeGreaterThan(0);
      const response = await page.goto(missing, { waitUntil: "load" });
      expect(response?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
      await expect(page.getByRole("heading", { level: 1, name: copy.notFound.title })).toBeVisible();
      await expect(page.getByRole("main").getByRole("link", { name: copy.common.home, exact: true })).toBeVisible();
      await expect(
        page.locator('meta[name="robots"][content*="noindex"][content*="nofollow"]'),
      ).toHaveAttribute("content", /(?=.*noindex)(?=.*nofollow)/i);
    });
  });
}

test("the explicit /tr alias is canonicalised to the unprefixed address and still ends in 404", async ({ request }) => {
  const missing = randomPath();
  const response = await request.get(`/tr${missing}`);
  expect(response.status()).toBe(404);
  expect(new URL(response.url()).pathname).toBe(missing);
});
