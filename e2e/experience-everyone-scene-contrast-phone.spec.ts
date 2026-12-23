import { expect, test } from "@playwright/test";
import { at, LOCALES, PHONE, prepare, SCENE_MOMENTS, settle, showWeak, THEMES, weakTexts } from "./helpers/everyone";
import { contrastAtMoment } from "./helpers/everyone-scene-contrast";

// YL-043: contrast over the 3D scene and on home at the phone width.
// The rules are those of experience-everyone-contrast.spec.ts. docs/operations/accessibility-3d.md.

const [TR, EN] = LOCALES;

for (const { lang, theme } of [{ lang: TR, theme: "dark" }, { lang: EN, theme: "light" }] as const) {
  test.describe(`contrast over the 3D scene · ${lang.locale} · ${theme} · phone`, () => {
    for (const moment of SCENE_MOMENTS) {
      test(moment.stage, async ({ page }) => contrastAtMoment(page, { lang, theme, size: PHONE, marksToo: false }, moment));
    }
  });
}

for (const theme of THEMES) {
  test(`home from top to bottom · ${theme} · phone`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.setViewportSize(PHONE);
    await prepare(page, theme);
    await page.goto(at(EN, "/"));
    await settle(page);
    const found = new Set<string>();
    let measured = 0;
    for (let screen = 0; screen < 60; screen += 1) {
      const result = await weakTexts(page);
      measured += result.measured;
      for (const line of showWeak(result.weak)) found.add(line);
      const more = await page.evaluate(async () => {
        const before = scrollY;
        scrollBy({ top: innerHeight * 0.8, behavior: "instant" });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return scrollY > before + 1;
      });
      if (!more) break;
    }
    expect(measured).toBeGreaterThan(20);
    expect([...found], "text that is too weak").toEqual([]);
  });
}
