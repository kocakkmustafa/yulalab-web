import { expect, test, type Page } from "@playwright/test";

// A wheel makes the page glide on a desktop (src/lib/smooth-scroll.ts). A link to a section, or Back, used while it
// still glides, leads where it says, and the page stays there.
test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: "no-preference" } });

const RAIL = '[data-home-scene-link="7"]';
const scrollTop = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
/** Where the section starts, measured from where a jump puts it: under the header. */
const offset = (page: Page, id: string) => page.evaluate((id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top - parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)), id);

async function open(page: Page) {
  await page.goto("/");
  // Smooth scrolling is fetched once the first view is done or the visitor acts.
  await page.mouse.move(700, 500);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator("html")).toHaveClass(/\blenis\b/);
}

/** Turns the wheel and comes back while the page is still on its way. */
async function glide(page: Page, by: number) {
  const from = await scrollTop(page);
  await page.mouse.wheel(0, by);
  await page.waitForFunction((from) => window.scrollY !== from, from, { polling: "raf" });
}

test("opening off: a section link pressed while the page glides leads to its section, and the page stays there", async ({ page }) => {
  await open(page);
  await glide(page, 120);
  const { x, y, width, height } = (await page.locator(RAIL).boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(page).toHaveURL(/#scene-7-start$/);
  // Longer than any glide lasts.
  await page.waitForTimeout(2_000);
  expect(Math.abs(await offset(page, "scene-7-start"))).toBeLessThanOrEqual(2);
});

test("opening off: Enter on a section link while the page glides leads to its section", async ({ page }) => {
  await open(page);
  await glide(page, 250);
  await page.locator('[data-scene1-cta="how"]').evaluate((link: HTMLElement) => link.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#scene-4-engineering$/);
  await page.waitForTimeout(2_000);
  expect(Math.abs(await offset(page, "scene-4-engineering"))).toBeLessThanOrEqual(2);
});

test("opening off: Back while the page glides returns to the old place", async ({ page }) => {
  await open(page);
  const old = await scrollTop(page);
  await page.locator(RAIL).click();
  await expect.poll(() => offset(page, "scene-7-start").then(Math.abs)).toBeLessThanOrEqual(2);
  await glide(page, -250);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(2_000);
  expect(Math.abs((await scrollTop(page)) - old)).toBeLessThanOrEqual(2);
});
