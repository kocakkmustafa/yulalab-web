import { expect, test, type Page } from "@playwright/test";
import { localePath, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { doubleEveryLetter, titlesOutside } from "./helpers/large-letters";
import { at, LOCALES, PAGES, PHONE, prepare, settle } from "./helpers/everyone";

// YL-043: the build with the 3D opening at 320 px, at 200 % zoom, and with reduced motion.

const ROUTES = [{ name: "home", path: "/" }, ...PAGES];

/** 200 % zoom on a 1280 px window: 640 CSS pixels, two device pixels each. 320 px is 400 % of the same window. */
const SIZES = [
  { name: "320 px", viewport: { width: 320, height: 640 }, deviceScaleFactor: 1 },
  { name: "200 % zoom", viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 },
] as const;

/**
 * Text cut off by its own box, or standing outside the window. A box of one pixel that hides what stands out is text for
 * screen readers only (`.sr-only` and the same rule under other names): nobody sees it, so nothing of it is missing.
 */
const cutOff = (page: Page) => page.evaluate(() => {
  const found = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    const el = node.parentElement;
    if (!text || !el || el.closest("script, style, noscript, select, [aria-hidden='true'], [inert], .skip-link")) continue;
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) continue;
    let left = 0;
    let right = innerWidth;
    let [top, bottom] = [-Infinity, Infinity];
    let scrolls = false;
    let spokenOnly = false;
    for (let up: HTMLElement | null = el; up && up !== document.body; up = up.parentElement) {
      const style = getComputedStyle(up);
      const own = up.getBoundingClientRect();
      if (own.width <= 1 && own.height <= 1 && style.overflowX !== "visible") spokenOnly = true;
      if (["auto", "scroll"].some((value) => value === style.overflowX || value === style.overflowY)) scrolls = true; // a table or code box with its own scroll bar
      if (["hidden", "clip"].includes(style.overflowX) && !scrolls) {
        const r = up.getBoundingClientRect();
        left = Math.max(left, r.left);
        right = Math.min(right, r.right);
      }
      if (["hidden", "clip"].includes(style.overflowY) && !scrolls) {
        const r = up.getBoundingClientRect();
        top = Math.max(top, r.top);
        bottom = Math.min(bottom, r.bottom);
      }
    }
    if (spokenOnly) continue;
    // Up and down a line may stand out by its own leading: a quarter of the font size.
    const lead = parseFloat(getComputedStyle(el).fontSize) / 4 + 2;
    if (!scrolls && (box.left < left - 2 || box.right > right + 2 || box.top < top - lead || box.bottom > bottom + lead)) found.add(text.slice(0, 60));
  }
  return [...found];
});

for (const { name, viewport, deviceScaleFactor } of SIZES) {
  test.describe(`${name}: one column, nothing sideways, nothing cut off`, () => {
    test.use({ viewport, deviceScaleFactor });
    for (const lang of LOCALES) {
      for (const route of ROUTES) {
        test(`${route.name} · ${lang.locale}`, async ({ page }) => {
          test.setTimeout(120_000);
          await page.emulateMedia({ reducedMotion: "reduce" });
          await prepare(page);
          await page.goto(at(lang, route.path));
          await settle(page);
          const sideways = await page.evaluate(() => {
            // Both ways: a right-to-left page grows to the left.
            scrollTo({ left: 10_000, behavior: "instant" });
            const right = scrollX;
            scrollTo({ left: -10_000, behavior: "instant" });
            const left = scrollX;
            scrollTo({ left: 0, behavior: "instant" });
            return Math.max(Math.abs(right), Math.abs(left));
          });
          expect(sideways).toBe(0);
          expect(await cutOff(page)).toEqual([]);
        });
      }
    }
  });
}

test("linear home page on a phone with every letter twice as large: titles inside the window, nothing cut off, in every language", async ({ page }) => {
  test.setTimeout(300_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await prepare(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    for (const locale of SUPPORTED_LOCALES) {
      await page.goto(localePath(locale, "/"));
      await settle(page);
      await expect(page.locator("[data-experience-static]")).toBeVisible();
      await doubleEveryLetter(page);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${locale} at ${width} px`).toBe(0);
      expect.soft(await titlesOutside(page), `${locale} at ${width} px`).toEqual([]);
      expect.soft(await cutOff(page), `${locale} at ${width} px`).toEqual([]);
    }
  }
});

test("linear home page just above the phone width: the product text of the full-screen part stays in its frame", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await prepare(page);
  await page.setViewportSize({ width: 767, height: 900 });
  await page.goto(localePath("en", "/"));
  await settle(page);
  const text = page.locator("[data-experience-static] #experience-stella > div:has(> h2)");
  await expect(text).toHaveCSS("position", "absolute");
  // 11.5 % of the window from the left, as at every width above the phone styles (they end at 760 px).
  expect(await text.evaluate((el) => parseFloat(getComputedStyle(el).left))).toBeCloseTo(767 * 0.115, 0);
});

test("a low, wide window (a phone held sideways) gets the plain page, also where the scene could be drawn", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await prepare(page);
  await page.goto(`${at(LOCALES[1], "/")}?capture=1&progress=0.5225&tier=low`);
  await settle(page);
  await expect(page.locator("[data-experience-static]")).toBeVisible();
  await expect(page.locator("[data-experience-stage]")).toHaveCount(0);
  await expect(page.locator("[data-yula-loader]")).toHaveCount(0);
  expect(await cutOff(page)).toEqual([]);
});

test.describe("reduced motion: nothing moves by itself, nothing is missing", () => {
  test.use({ viewport: PHONE });

  /** Headings and controls that can be seen or reached, whatever their entrance is. */
  const content = (page: Page) => page.evaluate(() => {
    const names = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
      .filter((el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest("[inert]"))
      .map((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " "));
    return { headings: names("h1, h2, h3, h4"), links: names("main a[href]") };
  });

  for (const route of ROUTES) {
    test(`${route.name}`, async ({ page }) => {
      test.setTimeout(180_000);
      await prepare(page);
      await page.goto(at(LOCALES[1], route.path));
      await settle(page);
      const withMotion = await content(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.reload();
      await settle(page);
      expect(withMotion.headings.length).toBeGreaterThan(0);
      expect(await content(page)).toEqual(withMotion);

      // Half a second after the page is ready, at the top and further down.
      const moving = () => page.evaluate(async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return document.getAnimations()
          .filter((animation) => animation.playState === "running" && Number(animation.effect?.getComputedTiming().duration ?? 0) > 1)
          .map((animation) => {
            const target = (animation.effect as KeyframeEffect | null)?.target;
            return `${target?.tagName.toLowerCase()}.${String(target?.getAttribute("class")).slice(0, 60)}`;
          });
      });
      expect(await moving()).toEqual([]);
      const hidden = await page.evaluate(async () => {
        scrollTo({ top: document.documentElement.scrollHeight / 2, behavior: "instant" });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return [...document.querySelectorAll<HTMLElement>("main h1, main h2, main h3, main p, main a[href]")]
          .filter((el) => el.checkVisibility() && !el.closest("[inert], [aria-hidden='true']"))
          .filter((el) => {
            let opacity = 1;
            for (let up: HTMLElement | null = el; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
            return opacity < 0.5;
          })
          .map((el) => el.textContent?.trim().slice(0, 40));
      });
      expect(hidden, "text that waits for an entrance").toEqual([]);
      expect(await moving()).toEqual([]);
    });
  }
});
