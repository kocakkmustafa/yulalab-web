import { expect, test, type Page } from "@playwright/test";
import { at, LOCALES, PAGES, PHONE, prepare, settle } from "./helpers/everyone";

// YL-043: the build with the 3D opening at 320 px, at 200 % zoom, and with reduced motion.

const ROUTES = [{ name: "home", path: "/" }, ...PAGES];

/** 200 % zoom on a 1280 px window: 640 CSS pixels, two device pixels each. 320 px is 400 % of the same window. */
const SIZES = [
  { name: "320 px", viewport: { width: 320, height: 640 }, deviceScaleFactor: 1 },
  { name: "200 % zoom", viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 },
] as const;

/** Text cut off by its own box, or standing outside the window. */
const cutOff = (page: Page) => page.evaluate(() => {
  const found = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    const el = node.parentElement;
    if (!text || !el || el.closest("script, style, noscript, select, [aria-hidden='true'], [inert], .sr-only, .skip-link")) continue;
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) continue;
    let left = 0;
    let right = innerWidth;
    let scrolls = false;
    for (let up: HTMLElement | null = el; up && up !== document.body; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (["auto", "scroll"].includes(style.overflowX)) scrolls = true; // a table or code box with its own scroll bar
      if (["hidden", "clip"].includes(style.overflowX) && !scrolls) {
        const r = up.getBoundingClientRect();
        left = Math.max(left, r.left);
        right = Math.min(right, r.right);
      }
    }
    if (!scrolls && (box.left < left - 2 || box.right > right + 2)) found.add(text.slice(0, 60));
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

  test("the phone drawer is there at once", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await prepare(page);
    await page.goto("/en/privacy");
    await settle(page);
    const during = await page.evaluate(async () => {
      document.querySelector<HTMLElement>('[aria-controls="site-mobile-navigation"]')!.click();
      const moved: string[] = [];
      for (let frame = 0; frame < 12; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        for (const animation of document.getAnimations()) {
          const property = (animation as CSSTransition).transitionProperty;
          if (property && ["transform", "translate", "padding-inline-start"].includes(property)) moved.push(property);
        }
      }
      return moved;
    });
    await expect(page.locator("#site-mobile-navigation")).toHaveAttribute("open", "");
    expect(during).toEqual([]);
  });
});
