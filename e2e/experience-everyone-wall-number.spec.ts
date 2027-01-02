import { expect, test, type Page } from "@playwright/test";
import { ACTIVE_STAGE, at, DESKTOP, LOCALES, prepare, SCENE_MOMENTS, settle, showWeak, weakTexts } from "./helpers/everyone";

// YL-085 (question 59): on the product wall in Arabic the caption stands on the right, where the coloured edge of the
// turning emblem passes behind the small "03 / 07". It stands on the same plate as the category beside it.
// The emblem is followed over the piece of its turn in which the edge passes there, and the check proves that it did:
// with the plate taken away the same number is too weak in at least one of the same pictures.

const AR = LOCALES[2];
const WALL = SCENE_MOMENTS[1];
/** The turn of the emblem, in radians since the wall came in, at which the picture is held and read: seen over a whole turn, the edge lies behind the number there. */
const TURNS = [2.3, 3.9, 5.1];
const NUMBER = `${ACTIVE_STAGE} article[data-active="true"] > div:first-child > span:first-child`;
/** The small label under the product's name that says where the product stands. */
const LABEL = `${ACTIVE_STAGE} article[data-active="true"] span[data-lifecycle]`;
/** The turns at which the edge lies behind that label. */
const LABEL_TURNS = [2.4, 5.2, 5.6];

type Held = { held: boolean; next: typeof requestAnimationFrame; waiting: FrameRequestCallback[] };
type Watched = { __frames: Held; __yulaRigLog: number[][] };

/** Frames asked for while the page is held are kept and drawn afterwards, so the scene can be stopped more than once. */
async function prepareStops(page: Page) {
  await page.addInitScript(() => {
    const frames: Held = { held: false, next: window.requestAnimationFrame.bind(window), waiting: [] };
    const watched = window as unknown as Watched;
    watched.__frames = frames;
    watched.__yulaRigLog = []; // the scene writes the turn of its emblem here, if the list is there (YulaGlyph.tsx)
    window.requestAnimationFrame = (callback) => frames.next((time) => {
      if (frames.held) frames.waiting.push(callback);
      else callback(time);
    });
  });
}

/** Lets the scene run on until the emblem has turned this far, then holds the picture. */
async function holdAt(page: Page, turn: number) {
  await page.evaluate(async (wanted) => {
    const { __frames: frames, __yulaRigLog: log } = window as unknown as Watched;
    const turned = () => {
      let sum = 0;
      for (let i = 1; i < log.length; i += 1) {
        const step = log[i]![6]! - log[i - 1]![6]!;
        sum += Math.abs(Math.atan2(Math.sin(step), Math.cos(step)));
      }
      return sum;
    };
    frames.held = false;
    for (const callback of frames.waiting.splice(0)) window.requestAnimationFrame(callback);
    while (turned() < wanted) await new Promise((resolve) => frames.next(resolve));
    frames.held = true;
  }, turn);
}

for (const theme of ["light", "dark"] as const) {
  test(`the small number of the product wall is readable while the emblem passes behind it · ar · ${theme}`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize(DESKTOP);
    await prepare(page, theme);
    await prepareStops(page);
    await page.goto(`${at(AR, "/")}?capture=1&progress=${WALL.progress}&tier=low`, { waitUntil: "domcontentloaded" });
    await settle(page);
    await expect(page.locator("canvas"), "the 3D scene is drawn, not its fallback").toHaveCount(1);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-active-product", "gravita");
    await expect(page.locator(NUMBER)).toHaveText("03 / 07");

    const weakNumber: string[] = [];
    const withoutPlate: string[] = [];
    for (const turn of TURNS) {
      await holdAt(page, turn);
      const own = async () => showWeak((await weakTexts(page, NUMBER)).weak.filter(({ text }) => ["03", "/", "07"].includes(text)));
      weakNumber.push(...(await own()).map((line) => `turn ${turn}: ${line}`));
      await page.locator(NUMBER).evaluate((el) => { el.style.cssText = "background: none; color: inherit"; });
      withoutPlate.push(...(await own()).map((line) => `turn ${turn}: ${line}`));
      await page.locator(NUMBER).evaluate((el) => { el.style.cssText = ""; });
    }
    expect(withoutPlate, "the emblem's edge did pass behind the number").not.toEqual([]);
    expect(weakNumber).toEqual([]);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`the small label under the product name is readable while the emblem passes behind it · ar · ${theme}`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize(DESKTOP);
    await prepare(page, theme);
    await prepareStops(page);
    await page.goto(`${at(AR, "/")}?capture=1&progress=${WALL.progress}&tier=low`, { waitUntil: "domcontentloaded" });
    await settle(page);
    await expect(page.locator("canvas"), "the 3D scene is drawn, not its fallback").toHaveCount(1);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-active-product", "gravita");
    const label = page.locator(LABEL);
    await expect(label).toHaveCount(1);
    const words = (await label.innerText()).trim();

    const weakLabel: string[] = [];
    const withoutGround: string[] = [];
    for (const turn of LABEL_TURNS) {
      await holdAt(page, turn);
      const own = async () => showWeak((await weakTexts(page, LABEL)).weak.filter(({ text }) => text === words));
      weakLabel.push(...(await own()).map((line) => `turn ${turn}: ${line}`));
      await label.evaluate((el) => { el.style.cssText = "background: none"; });
      withoutGround.push(...(await own()).map((line) => `turn ${turn}: ${line}`));
      await label.evaluate((el) => { el.style.cssText = ""; });
    }
    expect(withoutGround, "the emblem's edge did pass behind the label").not.toEqual([]);
    expect(weakLabel).toEqual([]);
  });
}
