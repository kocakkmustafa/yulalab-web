import { expect, test, type Page } from "@playwright/test";
import { ACTIVE_STAGE, DESKTOP, LOCALES, openScene, prepare, SCENE_MOMENTS, showWeak, weakTexts } from "./helpers/everyone";

// YL-085 (question 57): a product picture that does not load leaves a plain dark ground behind the text of the product wall.
// Without it the light theme showed white text on a near-white room. The rules of contrast are those of experience-everyone-contrast.spec.ts.

// In Arabic the turning emblem passes behind the panel, and its coloured edge is not the ground this file is about; the
// ground is the same picture in every language. Arabic over the scene is read by experience-everyone-scene-contrast.spec.ts.
const [TR, EN] = LOCALES;
const WALL = SCENE_MOMENTS[1];
/** The product in front at this moment, the third of the seven on the wall. */
const FRONT = "gravita";
const PRODUCTS = 7;

async function block(page: Page, pictures: RegExp) {
  await page.route((url) => pictures.test(decodeURIComponent(url.href)), (route) => route.abort());
  // The scene asks for its pictures with `new Image()`; the page's own <img> elements are not among these.
  await page.addInitScript(() => {
    const asked: HTMLImageElement[] = [];
    (window as unknown as { __asked: HTMLImageElement[] }).__asked = asked;
    window.Image = class extends window.Image {
      constructor(width?: number, height?: number) {
        super(width, height);
        asked.push(this);
      }
    };
  });
}

/** The product pictures the scene itself asked for: how many are decided, and which of them did not come. */
const scenePictures = (page: Page) => page.evaluate(() => {
  const pictures = (window as unknown as { __asked: HTMLImageElement[] }).__asked
    .map((image) => ({ product: /\/projects\/([a-z]+)\//.exec(decodeURIComponent(image.src))?.[1], image }))
    .filter(({ product }) => product);
  return {
    decided: pictures.filter(({ image }) => image.complete).length,
    missing: pictures.filter(({ image }) => image.complete && image.naturalWidth === 0).map(({ product }) => product),
  };
});

const ALL = /\/projects\/[a-z]+\/[^?]*\.(?:png|webp|avif|jpe?g)/;
for (const { name, lang, theme, pictures } of [
  { name: "every picture missing", lang: EN, theme: "light", pictures: ALL },
  { name: "every picture missing", lang: TR, theme: "dark", pictures: ALL },
  { name: "only the picture in front missing", lang: TR, theme: "light", pictures: new RegExp(`/projects/${FRONT}/`) },
] as const) {
  test(`the product wall is readable, ${name} · ${lang.locale} · ${theme}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize(DESKTOP);
    await prepare(page, theme);
    await block(page, pictures);
    await openScene(page, lang, WALL, undefined, () =>
      expect.poll(async () => (await scenePictures(page)).decided, { message: "the scene's pictures are decided", timeout: 60_000 }).toBe(PRODUCTS));
    const { missing } = await scenePictures(page);
    expect(missing, "the scene's own pictures that did not come").toHaveLength(pictures === ALL ? PRODUCTS : 1);
    expect(missing).toContain(FRONT);
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-active-product", FRONT);
    const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
    expect(inside, "the stage's own text is measured").toBeGreaterThan(0);
    expect(showWeak(weak)).toEqual([]);
  });
}
