import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { type Lang, openScene, prepare, SCENE_MOMENTS } from "./helpers/everyone";

// YL-043: the header over the 3D scene on a tablet, in every language and with both words of the sound button: no two of
// its links and controls overlap, none leaves the window. Up to 899 px the sound button is the round one of the phone.

const WIDTHS = [768, 800, 820, 899, 900];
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

for (const locale of SUPPORTED_LOCALES) {
  test(`header over the 3D scene on a tablet: nothing overlaps, nothing outside (${locale})`, async ({ page }) => {
    test.setTimeout(180_000);
    const words = (JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as {
      experience: { navigation: { soundOn: string; soundOff: string } };
    }).experience.navigation;
    const lang = { locale, prefix: locale === "tr" ? "" : `/${locale}`, dir: locale === "ar" ? "rtl" : "ltr" } as unknown as Lang;
    await page.setViewportSize({ width: WIDTHS[0], height: 1024 });
    await prepare(page);
    await openScene(page, lang, SCENE_MOMENTS[0]);
    const sound = page.locator(SOUND);
    const bars: string[] = [];
    for (const name of [words.soundOn, words.soundOff]) {
      if (name === words.soundOff) await sound.click();
      await expect(sound).toHaveAccessibleName(name);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 1024 });
        // The two frames also let the media queries of the page settle.
        await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
        const header = await readHeader(page);
        expect(header.parts, "brand, four links, 2D, language, theme, sound").toBe(9);
        expect.soft(header.faults, `${name}, ${width} px`).toEqual([]);
        expect.soft(Math.min(header.width, header.height), `the sound button can be hit, ${width} px`).toBeGreaterThanOrEqual(44);
        if (width < 900) expect.soft(header.width, `the round button, ${width} px`).toBeLessThan(48);
        if (width === WIDTHS[0]) bars.push(header.bars);
      }
    }
    expect(bars[0], "on and off can be told apart without the word").not.toBe(bars[1]);
  });
}
