import { test } from "@playwright/test";
import { PHONE, LOCALES, openScene, prepare, SCENE_MOMENTS } from "./helpers/everyone";
import { cueBesideTheCopy, visitMoment } from "./helpers/everyone-scene";

// YL-043: keyboard and screen reader over the 3D scene, at the phone width (no walk with Tab there).
// The desktop width is in experience-everyone-scene.spec.ts.
// docs/operations/accessibility-3d.md.

const [TR, , AR] = LOCALES;

test.describe("over the 3D scene · tr · dark · phone", () => {
  for (const moment of SCENE_MOMENTS) {
    test(moment.stage, async ({ page }) => visitMoment(page, { lang: TR, theme: "dark", size: PHONE, keyboard: false }, moment));
  }
});

test("the scroll cue changes its edge in Arabic · phone", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await prepare(page);
  await openScene(page, AR, SCENE_MOMENTS[0]);
  await cueBesideTheCopy(page, AR);
});
