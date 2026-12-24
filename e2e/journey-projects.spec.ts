import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SUPPORTED_LOCALES, localePath } from "../src/i18n/locales";
import { settled } from "./helpers/settled";

/** YL-104 (W4): the projects list in the new look, on a build with NEXT_PUBLIC_JOURNEY_PAGES=1 (project `journey-on`). */
const rows = (page: Page) => page.locator("[data-journey-row]");
const slugs = (page: Page) => rows(page).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.journeyRow));
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Texts of the list that stick out of the window. */
const cut = (page: Page) => page.locator("[data-journey] :is(h1, h2, h3, p, a, span)").evaluateAll((els) =>
  els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -0.5 || r.right > innerWidth + 0.5); }).map((el) => el.textContent));

test("what works stands first, and every product page can be reached", async ({ page, request }) => {
  await page.goto("/en/projects");
  expect(await slugs(page)).toEqual(["lifeos", "ostinato", "braavolabs", "gravita", "lissom", "jablab", "choreia"]);
  expect(await page.locator("[data-journey] [data-state]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.state))).toEqual(["live", "beta", "research"]);
  for (const slug of await slugs(page)) expect((await request.get(`/en/projects/${slug}`)).status(), slug).toBe(200);
});

for (const locale of SUPPORTED_LOCALES) {
  test(`${locale}: nothing is cut off at 320 px, at 200 % zoom and with text twice as large`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(localePath(locale, "/projects"));
    await expect(rows(page)).toHaveCount(7);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await cut(page)).toEqual([]);
    await page.setViewportSize({ width: 640, height: 400 }); // 1280 x 800 at 200 %.
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await cut(page)).toEqual([]);
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await cut(page)).toEqual([]);
  });
}

for (const [locale, width] of [["en", 1280], ["ar", 1280], ["tr", 390]] as const) {
  test(`${locale} ${width}: every row by keyboard, in reading order, seen when reached`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(localePath(locale, "/projects"));
    // The question about counting lies over the lower part of the page: the worst case, so it stays open here.
    await expect(page.locator("[data-measurement-panel]")).toBeVisible();
    const links = page.locator("[data-journey] a");
    const count = await links.count();
    await links.first().focus();
    await page.keyboard.press("Shift+Tab");
    for (let i = 0; i < count; i++) {
      await page.keyboard.press("Tab");
      await expect(links.nth(i)).toBeFocused();
      await settled(page);
      const seen = await links.nth(i).evaluate((el) => {
        const r = el.getBoundingClientRect();
        const ring = [getComputedStyle(el), getComputedStyle(el, "::after")].some((s) => s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2);
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { ring, uncovered: !!top && (el === top || el.contains(top)) };
      });
      expect(seen, `link ${i}`).toEqual({ ring: true, uncovered: true });
    }
    await links.first().focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/projects\/lifeos$/);
  });
}

test("the whole row opens the product, the store link in it stays its own", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/en/projects");
  const store = page.locator("#lifeos [data-store=appstore] a");
  await store.scrollIntoViewIfNeeded();
  expect(await store.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })).toBe(true);
  await page.locator("#ostinato img").click({ force: true });
  await expect(page).toHaveURL(/\/en\/projects\/ostinato$/);
});

test("the address of the older panel leads to the row; an unknown one stays at the top", async ({ page }) => {
  await page.goto("/en/projects?katman=braavolabs");
  await expect(page.locator("#braavolabs h3 a")).toBeFocused();
  await expect(page.locator("#braavolabs h3")).toBeInViewport();
  await page.goto("/en/projects?katman=does-not-exist");
  await expect(rows(page)).toHaveCount(7);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

// The status filter and the side panel are gone. The filter never stood in the address on the site; a draft wrote `durum`.
test("an older address with a filter leads to the whole list, in every language, and nothing breaks", async ({ page }) => {
  const faults: string[] = [];
  page.on("pageerror", (error) => faults.push(error.message));
  for (const locale of SUPPORTED_LOCALES) {
    for (const search of ["?durum=beta", "?katman=", "?filter=live&katman=lifeos&katman=x", "?katman=%E0%A4%A"]) {
      expect((await page.goto(`${localePath(locale, "/projects")}${search}`))!.status(), `${locale} ${search}`).toBe(200);
      await expect(rows(page)).toHaveCount(7);
      for (const row of await rows(page).all()) await expect(row).toBeVisible();
    }
  }
  expect(faults).toEqual([]);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the list is whole and its links work", async ({ page }) => {
    await page.goto("/en/projects");
    await expect(rows(page)).toHaveCount(7);
    for (const row of await rows(page).all()) await expect(row.locator("h3")).toBeVisible();
    await page.locator("#gravita h3 a").click();
    await expect(page).toHaveURL(/\/en\/projects\/gravita$/);
  });
});

test("with less movement nothing in the list moves", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/en/projects");
  expect(await page.locator("[data-journey]").evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length)).toBe(0);
});

test("no picture is asked for ahead of the page, and what comes later is small", async ({ page, request }) => {
  const sizes: number[] = [];
  page.on("response", async (r) => { if (r.url().includes("icon-512")) sizes.push((await r.body()).length); });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/en/projects");
  for (const row of await rows(page).all()) {
    await row.scrollIntoViewIfNeeded();
    await expect.poll(() => row.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  }
  await expect.poll(() => sizes.length).toBe(7);
  expect(Math.max(...sizes)).toBeLessThan(60_000);
  const html = await (await request.get("/en/projects")).text();
  expect(html).toContain("icon-512");
  expect(html).not.toMatch(/<link[^>]+rel="preload"[^>]+as="image"/);
});

for (const theme of ["dark", "light"] as const) for (const locale of ["en", "ar"] as const) {
  test(`${locale} ${theme}: no accessibility fault`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("yula.appearance.v1", value), theme);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(localePath(locale, "/projects"));
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const { violations } = await new AxeBuilder({ page }).include("[data-journey]").analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes.map((n) => n.target)])).toEqual([]);
  });
}
