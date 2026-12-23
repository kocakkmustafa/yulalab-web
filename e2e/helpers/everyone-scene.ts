import { expect, test, type Page } from "@playwright/test";
import {
  CONTROLS, currentStop, headingsRead, headingsShown, type Lang, nameless, namesOf, openScene, prepare, readTree, SCENE_MOMENTS,
  stepsAgainstReading, textsOf, type ThemeChoice, unseen, walk,
} from "./everyone";

export type Visit = { lang: Lang; theme: Exclude<ThemeChoice, "system">; size: { width: number; height: number }; keyboard: boolean };

/** The scroll cue: at the side where the reading starts, and clear of the copy (a phone has it upright at the other edge). */
export async function cueBesideTheCopy(page: Page, lang: Lang) {
  const seen = await page.evaluate(() => {
    const hero = document.querySelector('[data-experience-stage="hero"]')!;
    const cue = hero.querySelector('a[href="#experience-portfolio"]')!;
    const c = cue.getBoundingClientRect();
    const touched: string[] = [];
    const words = document.createTreeWalker(hero, NodeFilter.SHOW_TEXT);
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      if (!node.textContent?.trim() || cue.contains(node)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width > 1 && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top) touched.push(node.textContent.trim().slice(0, 40));
      }
    }
    return { left: c.x + c.width / 2 < innerWidth / 2, phone: innerWidth < 768, inside: c.left >= 0 && c.right <= innerWidth, touched,
      // The box of the copy can lie over the cue where no word does; a tap then goes to the copy.
      onTop: cue.contains(document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2)) };
  });
  expect.soft(seen.left, "the side of the scroll cue").toBe((lang.dir === "rtl") === seen.phone);
  expect.soft(seen.inside, "the scroll cue is in the window").toBe(true);
  expect.soft(seen.onTop, "a tap on the scroll cue reaches it").toBe(true);
  expect.soft(seen.touched, "words under the scroll cue").toEqual([]);
}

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
  const out = textsOf(lang).experience.plainPage;
  expect.soft(namesOf(tree, "button").filter((name) => name.includes(out)), "the way out of the movement").toEqual([`2D — ${out}`, out]);
  const stages = await headingsShown(page, lang, "[data-experience-stage] :is(h1, h2, h3, h4)");
  const shown = stages.filter((heading) => !heading.hidden);
  expect.soft(shown.length, "the moment has a heading").toBeGreaterThan(0);
  expect.soft(stages.length - shown.length, "the other stages are in the document").toBeGreaterThan(3);
  // The whole list, in order: a heading of a stage that is not shown would be one too many. To look for its words
  // alone is not enough, the content below the scene names the same products.
  const all = (await headingsShown(page, lang)).filter((heading) => !heading.hidden).map((heading) => heading.text);
  expect.soft(headingsRead(tree, lang), "the headings on the screen, and no others").toEqual(all);

  if (moment.stage === "hero") await cueBesideTheCopy(page, lang);

  if (keyboard) {
    const { stops, left, missed } = await walk(page, undefined, "[data-yula-experience]");
    expect.soft(left, "the focus leaves the scene").toBe(true);
    expect.soft(stops.length).toBeGreaterThan(0);
    expect.soft(missed, "controls a keyboard never reaches").toEqual([]);
    expect.soft(unseen(stops), "focused but not to be seen").toEqual([]);
    expect.soft(stepsAgainstReading(stops, lang.dir === "rtl"), "steps against the reading order").toEqual([]);
    if (moment.stage === "closing") {
      // The way back: the page below covers the scene by then.
      await page.evaluate(() => document.querySelector("[data-home-scenes]")!.scrollIntoView({ block: "start", behavior: "instant" }));
      await page.locator("[data-home-scene-link]").first().focus();
      const back = [];
      for (let step = 0; step < 2; step += 1) {
        await page.keyboard.press("Shift+Tab");
        back.push(await currentStop(page));
      }
      expect.soft(back.map((stop) => stop?.label), "back into the scene, from its end").toEqual(stops.slice(-2).reverse().map((stop) => stop.label));
      expect.soft(back.map((stop) => stop?.hidden), "focused but not to be seen on the way back").toEqual(["", ""]);
    }
  }
}
