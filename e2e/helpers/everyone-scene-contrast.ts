import { expect, test, type Page } from "@playwright/test";
import {
  ACTIVE_STAGE, type Lang, openScene, prepare, SCENE_MOMENTS, showWeak, type ThemeChoice, walk, weakMark, weakTexts,
} from "./everyone";

export type ContrastVisit = { lang: Lang; theme: Exclude<ThemeChoice, "system">; size: { width: number; height: number }; marksToo: boolean };

/** YL-043: contrast over the 3D scene at one moment; where a keyboard is used also the focus marks, over the product wall and in the white rooms. */
export async function contrastAtMoment(page: Page, { lang, theme, size, marksToo }: ContrastVisit, moment: (typeof SCENE_MOMENTS)[number]) {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(size);
  await prepare(page, theme);
  await openScene(page, lang, moment);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
  expect.soft(inside, "the stage's own text is measured").toBeGreaterThan(0);
  expect.soft(showWeak(weak), "text that is too weak over the scene").toEqual([]);
  if (!["portfolio", "mission", "vision"].includes(moment.stage) || !marksToo) return;
  const marks: string[] = [];
  await walk(page, async (stop) => {
    marks.push(...await weakMark(page, stop));
  }, "[data-yula-experience]");
  expect.soft(marks, "marks over the scene").toEqual([]);
}
