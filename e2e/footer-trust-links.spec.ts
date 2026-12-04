import { test, expect } from "@playwright/test";

/**
 * WEB-071: the footer carries a security-contact link to /.well-known/security.txt.
 * The address is a static file, so it must be the SAME unprefixed path on every
 * language's pages (the i18n Link would have produced /en/.well-known/…), and it
 * must answer 200 as plain text. Checked on a Turkish (unprefixed), an English and
 * an Arabic (right-to-left) page.
 */
const PAGES = ["/", "/en", "/ar"] as const;

for (const page of PAGES) {
  test(`footer security link on ${page} points at the unprefixed security.txt`, async ({ page: browserPage }) => {
    await browserPage.goto(page, { waitUntil: "domcontentloaded" });
    const link = browserPage.locator('footer[data-site-footer="true"] a[href="/.well-known/security.txt"]');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", "/.well-known/security.txt");
    await expect(link).not.toHaveText("");
  });
}

test("the security.txt file answers 200 as plain text", async ({ request }) => {
  const response = await request.get("/.well-known/security.txt", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/plain");
  expect(await response.text()).toContain("Contact:");
});
