import { expect, test, type Page } from "@playwright/test";
import {
  CONTROLS, headingsRead, headingsShown, type Lang, nameless, openScene, prepare, readTree, SCENE_MOMENTS,
  stepsAgainstReading, type ThemeChoice, unseen, walk,
} from "./everyone";

export type Visit = { lang: Lang; theme: Exclude<ThemeChoice, "system">; size: { width: number; height: number }; keyboard: boolean };

/**
 * YL-043: keyboard and screen reader over the 3D scene at one moment. Opening a moment is the slow part (a software
 * renderer draws it), so everything that is asked of it is asked in one visit.
 */
export async function visitMoment(page: Page, { lang, theme, size, keyboard }: Visit, moment: (typeof SCENE_MOMENTS)[number]) {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(size);
  await prepare(page, theme);
  await openScene(page, lang, moment);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

  await expect.soft(page.locator("canvas").locator("xpath=ancestor-or-self::*[@aria-hidden='true']").first()).toBeAttached();
  const tree = await readTree(page);
  expect.soft(nameless(tree, CONTROLS), "controls without a name").toEqual([]);
  expect.soft(tree.filter((node) => /canvas/i.test(node.role)), "the scene is decoration").toEqual([]);
  const stages = await headingsShown(page, lang, "[data-experience-stage] :is(h1, h2, h3, h4)");
  const shown = stages.filter((heading) => !heading.hidden);
  expect.soft(shown.length, "the moment has a heading").toBeGreaterThan(0);
  expect.soft(stages.length - shown.length, "the other stages are in the document").toBeGreaterThan(3);
  // The whole list, in order: a heading of a stage that is not shown would be one too many. To look for its words
  // alone is not enough, the content below the scene names the same products.
  const all = (await headingsShown(page, lang)).filter((heading) => !heading.hidden).map((heading) => heading.text);
  expect.soft(headingsRead(tree, lang), "the headings on the screen, and no others").toEqual(all);

  if (keyboard) {
    const { stops, left, missed } = await walk(page, undefined, "[data-yula-experience]");
    expect.soft(left, "the focus leaves the scene").toBe(true);
    expect.soft(stops.length).toBeGreaterThan(0);
    expect.soft(missed, "controls a keyboard never reaches").toEqual([]);
    expect.soft(unseen(stops), "focused but not to be seen").toEqual([]);
    if (lang.dir === "ltr") expect.soft(stepsAgainstReading(stops, false), "steps against the reading order").toEqual([]);
  }
}
