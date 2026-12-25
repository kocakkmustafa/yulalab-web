import { test, expect } from "@playwright/test";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { SUPPORT_PRODUCT_FAQ } from "../src/data/support-faq";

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

    // Product FAQ: one section per product with every question of src/data/support-faq.ts.
    const sections = page.getByTestId("support-product-faq").locator("section[data-product]");
    await expect(sections).toHaveCount(SUPPORT_PRODUCT_FAQ.length);
    for (const { slug, items: wanted } of SUPPORT_PRODUCT_FAQ) {
      const items = page.locator(`[data-testid="support-product-faq"] section[data-product="${slug}"] details`);
      await expect(items).toHaveCount(wanted.length);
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

// YL-028: a link to one question, the copyable address, the keyboard, a narrow screen and right to left.
for (const locale of ["en", "ar"]) {
  test(`${pathFor(locale, "/support")} opens a linked question on a narrow screen`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${pathFor(locale, "/support")}#ostinato-audio`);
    const question = page.locator('[id="ostinato-audio"]');
    await expect(question).toHaveAttribute("open", "");
    await expect(question.locator("summary")).toBeInViewport();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByTestId("support-copy").locator("span[dir=ltr]")).toHaveText("support@yulalab.com");
  });
}

test("the address is copied with the keyboard and the page says so", async ({ page }) => {
  // Clipboard permission differs per browser engine; the call the page makes and the words it shows are the subject.
  await page.addInitScript(() => {
    const written: string[] = [];
    Object.assign(window, { written });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void written.push(value) },
    });
  });
  await page.goto("/en/support");
  const block = page.getByTestId("support-copy");
  await block.getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(block.getByRole("status")).toHaveText("Address copied.");
  expect(await page.evaluate(() => (window as unknown as { written: string[] }).written)).toEqual(["support@yulalab.com"]);
});

test("a product page leads to that product's questions", async ({ page }) => {
  await page.goto("/en/projects/ostinato");
  await expect(page.getByTestId("access-support")).toHaveAttribute("href", "/en/support#ostinato");
  await page.getByTestId("access-support").click();
  await expect(page).toHaveURL(/\/en\/support#ostinato$/);
  const section = page.locator('[id="ostinato"]');
  await expect(section.getByRole("heading", { level: 2 })).toBeInViewport();
  await expect(section).toBeFocused();
});

test("Back works after a link on the page itself", async ({ page }) => {
  await page.goto("/en/support");
  await page.getByTestId("support-product-nav").getByRole("link", { name: "Ostinato" }).click();
  await expect(page).toHaveURL(/#ostinato$/);
  await expect(page.locator('[id="ostinato"]')).toBeFocused();
  await page.getByTestId("support-response-privacy").click();
  await expect(page).toHaveURL(/\/en\/privacy$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/en\/support#ostinato$/);
  await expect(page.getByTestId("support-product-nav")).toBeAttached();
});

// YL-085: a section is chosen again, the last time after a plain anchor (the skip link) has changed the address.
test("a product chosen again is shown again, and the next page begins at its top", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/support");
  const link = page.getByTestId("support-product-nav").getByRole("link", { name: "Ostinato" });
  const distance = () => page.locator('[id="ostinato"]').evaluate((element) => Math.abs(element.getBoundingClientRect().top));
  for (const time of ["first", "second", "after the skip link"]) {
    if (time === "after the skip link") await page.locator('a[href="#main-content"]').evaluate((element: HTMLElement) => element.click());
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await expect.poll(distance).toBeGreaterThan(400);
    await link.click();
    await expect.poll(distance, { message: `choice: ${time}` }).toBeLessThan(200);
    await expect(page).toHaveURL(/\/en\/support#ostinato$/);
  }
  await page.getByTestId("support-response-privacy").click();
  await expect(page).toHaveURL(/\/en\/privacy$/);
  await expect(page.locator("main h1")).toBeInViewport();
  await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(0);
});
