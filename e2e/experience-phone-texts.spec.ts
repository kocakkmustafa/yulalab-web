import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { localePath, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { THREE_MARKERS } from "./helpers/first-view-requests";

// The home page with the 3D opening on a phone, in every language: the emblem's label lies on no text, and no word of
// a proof card's label is broken. Where the texts stand does not depend on the drawing, so the 3D file is held back.
// Few tests with many looks in each: the CI job is cut by the number of tests.

const SIZES = [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 390, height: 844 }, { width: 430, height: 932 }];
const SCRIPT = /\/_next\/static\/.*\.js(\?|$)/;
const LABEL = "[data-yula-glyph-control] > span:first-child";

async function withoutDrawing(page: Page) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort();
    if (!SCRIPT.test(url.href)) return route.continue();
    try {
      const response = await route.fetch();
      const body = await response.text();
      if (THREE_MARKERS.some((marker) => body.includes(marker))) return; // held back
      await route.fulfill({ response, body });
    } catch { /* the page went on to the next language first */ }
  });
}

/** Every pair of texts of different elements that lie on each other in the window. */
const crossings = (page: Page) => page.evaluate(async () => {
  // `document.fonts.ready` can stay unsettled in WebKit, so the status is polled, for a bounded time.
  const deadline = performance.now() + 10_000;
  while (document.fonts.status !== "loaded") {
    if (performance.now() > deadline) throw new Error(`fonts still "${document.fonts.status}" after 10 s`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  for (let frame = 0; frame < 3; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  const found: { element: Element; text: string; box: DOMRect }[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const element = node.parentElement!;
    if (!node.data.trim() || element.closest("script, style, template, noscript, option")) continue;
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      // Out of the window, or the one pixel of a text for screen readers.
      if (box.width < 2 || box.height < 2 || box.bottom <= 0 || box.top >= innerHeight) continue;
      let shown = true;
      for (let at: Element | null = element; at; at = at.parentElement) {
        const { width, height } = at.getBoundingClientRect();
        if (getComputedStyle(at).overflow === "hidden" && width <= 1 && height <= 1) shown = false;
      }
      if (shown) found.push({ element, text: node.data.trim().slice(0, 30), box });
    }
  }
  const faults: string[] = [];
  found.forEach((a, i) => found.slice(i + 1).forEach((b) => {
    if (a.element === b.element) return;
    const wide = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
    const high = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
    if (wide > 1 && high > 1) faults.push(`"${a.text}" on "${b.text}": ${Math.round(wide)} x ${Math.round(high)}`);
  }));
  return { texts: found.length, faults };
});

const half = Math.ceil(SUPPORTED_LOCALES.length / 2);
for (const locales of [SUPPORTED_LOCALES.slice(0, half), SUPPORTED_LOCALES.slice(half)]) {
  test(`opening on a phone: no two texts cross, both themes (${locales.join(", ")})`, async ({ page }) => {
    test.setTimeout(300_000);
    await withoutDrawing(page);
    for (const locale of locales) {
      const name = locale === "tr" ? "Amblemi döndür" : locale === "en" ? "Rotate the emblem"
        : (JSON.parse(readFileSync(`messages/content-${locale}.json`, "utf8")) as Record<string, string>)["Rotate the emblem"];
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await page.goto(`${localePath(locale)}?capture=1&progress=0&tier=low`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-experience-mounted", "true", { timeout: 45_000 });
        // A small phone has the plain page instead of the scene (compact window): no emblem, no label.
        const scene = size.height > 600;
        const control = page.locator("[data-yula-glyph-control]");
        await expect(control).toHaveCount(scene ? 1 : 0);
        if (scene) await expect(control).toHaveAccessibleName(name);
        // The small line under the consulting button has its own line: how far it begins below the button.
        const gap = await page.evaluate(() => {
          const button = [...document.querySelectorAll('[data-yula-experience] a[href$="/consulting"]')]
            .find((link) => link.getBoundingClientRect().height > 0 && link.nextElementSibling?.tagName === "P")!;
          return button.nextElementSibling!.getBoundingClientRect().top - button.getBoundingClientRect().bottom;
        });
        expect.soft(gap, `${locale}, ${size.width}x${size.height}: the notice begins below the button`).toBeGreaterThanOrEqual(0);
        for (const colorScheme of ["dark", "light"] as const) {
          // The page starts dark; the light theme is the attribute the appearance control sets.
          await page.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), colorScheme);
          const place = `${locale}, ${size.width}x${size.height}, ${colorScheme}`;
          const seen = await crossings(page);
          expect(seen.texts, place).toBeGreaterThan(3);
          expect.soft(seen.faults, place).toEqual([]);
        }
        // Where there is room the label stays: hiding it everywhere would pass the look above.
        if (size.height >= 844) await expect.soft(page.locator(LABEL), `${locale}, ${size.width}x${size.height}: the label is shown`).toBeVisible();
      }
    }
  });
}

test("opening on a phone: Arabic and Hindi letters are not spaced apart", async ({ page }) => {
  await withoutDrawing(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const locale of ["ar", "hi"] as const) {
    await page.goto(`${localePath(locale)}?capture=1&progress=0&tier=low`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-yula-glyph-control]")).toHaveCount(1, { timeout: 45_000 });
    const seen = await page.evaluate(() => {
      const joined = /(?=\p{L})[\p{Script=Arabic}\p{Script=Devanagari}]/u;
      const spaced: string[] = [];
      let texts = 0;
      const walker = document.createTreeWalker(document.querySelector("[data-yula-experience]")!, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const element = node.parentElement!;
        if (element.closest("script, style, template") || !joined.test(node.data)) continue;
        texts += 1;
        const spacing = getComputedStyle(element).letterSpacing;
        if (spacing !== "normal" && parseFloat(spacing) !== 0) spaced.push(`${element.tagName} ${spacing} ${node.data.trim().slice(0, 40)}`);
      }
      return { texts, spaced };
    });
    expect(seen.texts, locale).toBeGreaterThan(5);
    expect.soft(seen.spaced, locale).toEqual([]);
  }
});

test("proof cards on a phone: no word of a label is broken, in any language", async ({ page }) => {
  test.setTimeout(240_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const locale of SUPPORTED_LOCALES) {
    for (const width of [320, 430]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(localePath(locale), { waitUntil: "domcontentloaded" });
      const labels = page.locator("[data-experience-static] dl dt");
      await expect(labels.first()).toBeAttached({ timeout: 45_000 });
      const seen = await page.evaluate(async () => {
        // As in `crossings`: the status is polled, for a bounded time.
        const deadline = performance.now() + 10_000;
        while (document.fonts.status !== "loaded") {
          if (performance.now() > deadline) throw new Error(`fonts still "${document.fonts.status}" after 10 s`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        const faults: string[] = [];
        let count = 0;
        for (const list of document.querySelectorAll("[data-experience-static] dl")) {
          const columns = new Set<number>();
          for (const label of list.querySelectorAll("dt")) {
            label.scrollIntoView({ block: "center" });
            const node = label.firstChild as Text;
            if (!label.getClientRects().length) continue;
            count += 1;
            for (const word of node.data.matchAll(/[^\s/／]+/g)) {
              const range = document.createRange();
              range.setStart(node, word.index);
              range.setEnd(node, word.index + word[0].length);
              if (new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size > 1) faults.push(`broken: ${word[0]}`);
            }
            const value = label.nextElementSibling!.getBoundingClientRect();
            const box = label.getBoundingClientRect();
            if (label.scrollWidth > label.clientWidth + 1) faults.push(`wider than its column: ${node.data}`);
            if (value.width < 60) faults.push(`value squeezed: ${node.data} ${Math.round(value.width)}`);
            columns.add(Math.round(box.width));
          }
          if (columns.size > 1) faults.push(`columns of one card differ: ${[...columns].join(", ")}`);
        }
        if (document.documentElement.scrollWidth > innerWidth) faults.push("the page scrolls sideways");
        return { count, faults: [...new Set(faults)] };
      });
      expect(seen.count, `${locale}, ${width}`).toBeGreaterThan(0);
      expect.soft(seen.faults, `${locale}, ${width} px`).toEqual([]);
    }
  }
});
