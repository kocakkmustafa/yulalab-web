import { test } from "@playwright/test";
import { DESKTOP, LOCALES, SCENE_MOMENTS } from "./helpers/everyone";
import { visitMoment } from "./helpers/everyone-scene";

// YL-043: keyboard and screen reader over the 3D scene, at the desktop width: both drawn themes, both reading directions.
// The phone width is in experience-everyone-scene-phone.spec.ts: its visits take a third of the time, and the CI job is
// cut by measured time per file.
// docs/operations/accessibility-3d.md.

const [, EN, AR] = LOCALES;
const VISITS = [
  { lang: EN, theme: "dark", size: DESKTOP, keyboard: true },
  { lang: AR, theme: "light", size: DESKTOP, keyboard: true },
] as const;

for (const visit of VISITS) {
  test.describe(`over the 3D scene · ${visit.lang.locale} · ${visit.theme} · desktop`, () => {
    for (const moment of SCENE_MOMENTS) {
      test(moment.stage, async ({ page }) => visitMoment(page, visit, moment));
    }
  });
}
