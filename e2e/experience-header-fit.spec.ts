import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { localePath, SUPPORTED_LOCALES, type Locale } from "../src/i18n/locales";
import { THREE_MARKERS } from "./helpers/first-view-requests";

// YL-043: the header over the 3D scene on a tablet, in every language and with both words of the sound button: no two of
// its links and controls overlap, none leaves the window. Up to 899 px the sound button is the round one of the phone.
// The place of the header does not depend on the drawing, so the 3D file is held back: a runner draws it in software, and
// fourteen drawn scenes would take minutes. Two tests, not fourteen: the CI job is cut by the number of tests.

const WIDTHS = [768, 800, 820, 899, 900];
const SCRIPT = /\/_next\/static\/.*\.js(\?|$)/;
const SOUND = "[data-yula-experience] header [data-sound-control]";

const readHeader = (page: Page) => page.evaluate((selector) => {
  const sound = document.querySelector(selector)!;
  const header = sound.closest("header")!;
  const parts = [...header.querySelectorAll(":scope > a, :scope > nav a"), ...sound.parentElement!.children]
    .map((element) => ({ name: (element.getAttribute("aria-label") || element.textContent || element.tagName).trim(), box: element.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && box.height > 0);
  const faults = parts.filter(({ box }) => box.left < -0.5 || box.right > innerWidth + 0.5).map(({ name }) => `${name}: out of the window`);
  parts.forEach((a, i) => parts.slice(i + 1).forEach((b) => {
    const wide = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
    const high = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
    if (wide > 0.5 && high > 0.5) faults.push(`${a.name} and ${b.name}: ${Math.round(wide)} px`);
  }));
  const { width, height } = sound.getBoundingClientRect();
  return { parts: parts.length, faults, width, height, bars: [...sound.querySelectorAll("i")].map((bar) => getComputedStyle(bar).height).join(" ") };
}, SOUND);

async function headerFits(page: Page, locale: Locale) {
  const words = (JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as {
    experience: { navigation: { soundOn: string; soundOff: string } };
  }).experience.navigation;
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(`${localePath(locale)}?capture=1&progress=0&tier=low`, { waitUntil: "domcontentloaded" });
  const sound = page.locator(SOUND);
  const linear = page.locator('[data-yula-experience] header button[aria-label^="2D"]');
  await expect(linear, `${locale}: the header over the scene, not the one of the linear page`).toBeVisible({ timeout: 45_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const bars: string[] = [];
  for (const name of [words.soundOn, words.soundOff]) {
    if (name === words.soundOff) await sound.click();
    await expect(sound).toHaveAccessibleName(name);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 1024 });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const header = await readHeader(page);
      const place = `${locale}, "${name}", ${width} px`;
      expect(header.parts, `${place}: brand, four links, 2D, language, theme, sound`).toBe(9);
      expect.soft(header.faults, place).toEqual([]);
      expect.soft(Math.min(header.width, header.height), `${place}: the sound button can be hit`).toBeGreaterThanOrEqual(44);
      if (width < 900) expect.soft(header.width, `${place}: the round button`).toBeLessThan(48);
      if (width === WIDTHS[0]) bars.push(header.bars);
    }
  }
  expect.soft(bars[0], `${locale}: on and off can be told apart without the word`).not.toBe(bars[1]);
}

const half = Math.ceil(SUPPORTED_LOCALES.length / 2);
for (const locales of [SUPPORTED_LOCALES.slice(0, half), SUPPORTED_LOCALES.slice(half)]) {
  test(`header over the 3D scene on a tablet: nothing overlaps, nothing outside (${locales.join(", ")})`, async ({ page }) => {
    test.setTimeout(240_000);
    // The button changes its word when the audio has started. Whether this machine has a sound device is not the question.
    await page.addInitScript(() => { AudioContext.prototype.resume = () => Promise.resolve(); });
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
    for (const locale of locales) await headerFits(page, locale);
  });
}
