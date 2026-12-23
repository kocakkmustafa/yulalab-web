import { expect, test } from "@playwright/test";
import {
  ACTIVE_STAGE, at, DESKTOP, LOCALES, openScene, PHONE, prepare, SCENE_MOMENTS, settle, showWeak, THEMES, walk, weakMark,
  weakTexts,
} from "./helpers/everyone";

// YL-043: contrast over the 3D scene and on home at the phone width, and the focus marks over the product wall.
// The rules are those of experience-everyone-contrast.spec.ts. docs/operations/accessibility-3d.md.

const [TR, EN, AR] = LOCALES;
const VISITS = [
  { lang: EN, theme: "dark", name: "desktop", size: DESKTOP },
  { lang: AR, theme: "light", name: "desktop", size: DESKTOP },
  { lang: TR, theme: "dark", name: "phone", size: PHONE },
  { lang: EN, theme: "light", name: "phone", size: PHONE },
] as const;

for (const { lang, theme, name, size } of VISITS) {
  test.describe(`contrast over the 3D scene · ${lang.locale} · ${theme} · ${name}`, () => {
    for (const moment of SCENE_MOMENTS) {
      test(moment.stage, async ({ page }) => {
        test.setTimeout(180_000);
        await page.emulateMedia({ colorScheme: "light" });
        await page.setViewportSize(size);
        await prepare(page, theme);
        await openScene(page, lang, moment);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
        expect.soft(inside, "the stage's own text is measured").toBeGreaterThan(0);
        expect.soft(showWeak(weak), "text that is too weak over the scene").toEqual([]);
        if (moment.stage !== "portfolio" || name !== "desktop") return;
        const marks: string[] = [];
        await walk(page, async (stop) => {
          marks.push(...await weakMark(page, stop));
        }, "[data-yula-experience]");
        expect.soft(marks, "marks over the scene").toEqual([]);
      });
    }
  });
}

test("the theme \"system\" ends in one of the two drawn themes over the scene", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(DESKTOP);
  await prepare(page, "system");
  await openScene(page, EN, SCENE_MOMENTS[1]);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
  expect(inside).toBeGreaterThan(0);
  expect(showWeak(weak)).toEqual([]);
});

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
