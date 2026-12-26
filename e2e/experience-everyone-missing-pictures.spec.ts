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

// YL-085 (question 58): a picture that hangs, neither here nor failed. The ground is dark from the start, and the picture is
// put in when it comes. Only the scene's own request for the ground is held; the picture on the card has its own.
type Hanging = { __hanging: (() => void)[] };
async function hang(page: Page) {
  await page.addInitScript((product) => {
    const hanging: (() => void)[] = [];
    (window as unknown as Hanging).__hanging = hanging;
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
    window.Image = class extends window.Image {
      get src() { return src.get!.call(this) as string; }
      set src(value: string) {
        const ask = () => src.set!.call(this, value);
        if (decodeURIComponent(value).includes(`/projects/${product}/`)) hanging.push(ask); else ask();
      }
    };
  }, FRONT);
}

/** The light of the ground: the mean of the window's pixels, 0 to 255, with everything of the page above the canvas hidden. */
const groundLight = async (page: Page) => {
  const picture = (await page.screenshot({ scale: "css" })).toString("base64");
  return page.evaluate(async (data) => {
    const image = document.createElement("img");
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 4) sum += (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3;
    return sum / (pixels.length / 4);
  }, picture);
};

for (const { lang, theme } of [{ lang: EN, theme: "light" }, { lang: TR, theme: "dark" }] as const) {
  test(`the product wall is readable while the picture in front hangs · ${lang.locale} · ${theme}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize(DESKTOP);
    await prepare(page, theme);
    await hang(page);
    await openScene(page, lang, WALL);
    expect(await page.evaluate(() => (window as unknown as Hanging).__hanging.length), "the scene's request that hangs").toBeGreaterThan(0);
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-active-product", FRONT);
    const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
    expect(inside, "the stage's own text is measured").toBeGreaterThan(0);
    expect(showWeak(weak)).toEqual([]);
  });
}
