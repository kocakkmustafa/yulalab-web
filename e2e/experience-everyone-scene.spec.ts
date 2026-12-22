import { expect, test } from "@playwright/test";
import {
  ACTIVE_STAGE, CONTROLS, DESKTOP, headingsRead, headingsShown, LOCALES, nameless, openScene, PHONE, prepare, readTree,
  SCENE_MOMENTS, showWeak, stepsAgainstReading, unseen, walk, weakMark, weakTexts,
} from "./helpers/everyone";

// YL-043: keyboard, screen reader and contrast over the 3D scene. Opening one moment is the slow part (a software
// renderer draws it), so everything that is asked of a moment is asked in one visit. Between them the four rows have each
// language in the tree, both reading directions by keyboard, and both drawn themes on both widths; every row has every
// moment. docs/operations/accessibility-3d.md.

const [TR, EN, AR] = LOCALES;
const VISITS = [
  { lang: EN, theme: "dark", name: "desktop", size: DESKTOP, readsTree: true, keyboard: true },
  { lang: AR, theme: "light", name: "desktop", size: DESKTOP, readsTree: true, keyboard: true },
  { lang: TR, theme: "dark", name: "phone", size: PHONE, readsTree: true, keyboard: false },
  { lang: EN, theme: "light", name: "phone", size: PHONE, readsTree: false, keyboard: false },
] as const;

for (const { lang, theme, name, size, readsTree, keyboard } of VISITS) {
  test.describe(`over the 3D scene · ${lang.locale} · ${theme} · ${name}`, () => {
    for (const moment of SCENE_MOMENTS) {
      const { stage } = moment;
      test(stage, async ({ page }) => {
        test.setTimeout(180_000);
        await page.emulateMedia({ colorScheme: "light" });
        await page.setViewportSize(size);
        await prepare(page, theme);
        await openScene(page, lang, moment);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

        const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
        expect.soft(inside, "the stage's own text is measured").toBeGreaterThan(0);
        expect.soft(showWeak(weak), "text that is too weak over the scene").toEqual([]);

        if (readsTree) {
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
        }

        if (keyboard) {
          const marks: string[] = [];
          const { stops, left, missed } = await walk(page, lang === EN && stage === "portfolio" ? async (stop) => {
            marks.push(...await weakMark(page, stop));
          } : undefined, "[data-yula-experience]");
          expect.soft(left, "the focus leaves the scene").toBe(true);
          expect.soft(stops.length).toBeGreaterThan(0);
          expect.soft(missed, "controls a keyboard never reaches").toEqual([]);
          expect.soft(unseen(stops), "focused but not to be seen").toEqual([]);
          expect.soft(marks, "marks over the scene").toEqual([]);
          if (lang.dir === "ltr") expect.soft(stepsAgainstReading(stops, false), "steps against the reading order").toEqual([]);
        }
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
