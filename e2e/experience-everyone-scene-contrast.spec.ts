import { expect, test } from "@playwright/test";
import { ACTIVE_STAGE, DESKTOP, LOCALES, openScene, prepare, SCENE_MOMENTS, showWeak, weakTexts } from "./helpers/everyone";
import { contrastAtMoment } from "./helpers/everyone-scene-contrast";

// YL-043: contrast over the 3D scene at the desktop width, and the focus marks over the product wall.
// The rules are those of experience-everyone-contrast.spec.ts. docs/operations/accessibility-3d.md.

const [, EN, AR] = LOCALES;

for (const { lang, theme } of [{ lang: EN, theme: "dark" }, { lang: AR, theme: "light" }] as const) {
  test.describe(`contrast over the 3D scene · ${lang.locale} · ${theme} · desktop`, () => {
    for (const moment of SCENE_MOMENTS) {
      test(moment.stage, async ({ page }) => contrastAtMoment(page, { lang, theme, size: DESKTOP, marksToo: true }, moment));
    }
  });
}

// YL-085: the ground of the opening moves; at this second of its cycle one of its lightest tiles lies behind the small line.
test("the hero's text is readable where the moving ground is light", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(DESKTOP);
  await prepare(page, "dark");
  await openScene(page, EN, SCENE_MOMENTS[0], 44.78);
  const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
  expect(inside).toBeGreaterThan(0);
  expect(showWeak(weak)).toEqual([]);
});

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
