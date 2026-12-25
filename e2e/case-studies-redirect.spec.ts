import { test, expect } from "@playwright/test";

/**
 * WEB-034 (Orchestration decision 2026-12-03): the case-study pages are removed
 * while no case is publishable. /case-studies and every path below it answer a
 * TEMPORARY redirect (307, not 308: the pages may come back) to the same
 * locale's /lab, and the sitemap no longer lists them.
 */
const LOCALES = [
  ["tr", "/tr"],
  ["en", ""],
  ["es-419", "/es-419"],
  ["pt-BR", "/pt-BR"],
  ["de", "/de"],
  ["fr", "/fr"],
  ["ja", "/ja"],
  ["ar", "/ar"],
  ["it", "/it"],
  ["ko", "/ko"],
  ["id", "/id"],
  ["pl", "/pl"],
  ["hi", "/hi"],
  ["zh-Hans", "/zh-Hans"],
] as const;

for (const [locale, prefix] of LOCALES) {
  test.describe(`case studies removed (${locale})`, () => {
    for (const path of ["/case-studies", "/case-studies/__missing_case__"]) {
      test(`${prefix}${path} answers 307 to ${prefix}/lab`, async ({ request }) => {
        const response = await request.get(`${prefix}${path}`, { maxRedirects: 0 });
        expect(response.status()).toBe(307);
        expect(new URL(response.headers()["location"], "https://yulalab.com").pathname).toBe(`${prefix}/lab`);
      });
    }
  });
}

test("following the redirect lands on the Lab page", async ({ page }) => {
  await page.goto("/case-studies");
  await expect(page).toHaveURL(/\/lab$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goto("/en/case-studies/anything");
  await expect(page).toHaveURL(/:\d+\/lab$/);
  await page.goto("/tr/case-studies/anything");
  await expect(page).toHaveURL(/\/tr\/lab$/);
});

test("the sitemap lists no case-study URL", async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  expect(await response.text()).not.toContain("case-studies");
});
