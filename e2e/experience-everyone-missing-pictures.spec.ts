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

/** A piece of the ground beside the card, clear of card, emblem and text: there the picture shows most. In CSS pixels. */
const BESIDE = { x: 880, y: 300, width: 80, height: 200 };
type Lights = { __lights: number[] };

/**
 * Notes the light of that piece (0 to 255) after every picture the scene draws. The page's time runs by its frames, 1/30 s
 * each, so a slow machine sees the same steps as a quick one.
 */
async function noteLights(page: Page) {
  await page.addInitScript((piece) => {
    const lights: number[] = [];
    (window as unknown as Lights).__lights = lights;
    const next = window.requestAnimationFrame.bind(window);
    const start = performance.now();
    let frame = 0;
    let last = -1;
    const now = () => start + frame * (1000 / 30);
    performance.now = now;
    const small = document.createElement("canvas");
    small.width = piece.width;
    small.height = piece.height;
    const context = small.getContext("2d", { willReadFrequently: true })!;
    const read = () => {
      const canvas = document.querySelector<HTMLCanvasElement>("canvas");
      if (!canvas?.clientWidth) return;
      const scale = canvas.width / canvas.clientWidth;
      context.drawImage(canvas, piece.x * scale, piece.y * scale, piece.width * scale, piece.height * scale, 0, 0, piece.width, piece.height);
      const { data } = context.getImageData(0, 0, piece.width, piece.height);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
      const light = sum / (data.length / 4) / 3;
      // A frame in which the scene draws nothing leaves the canvas empty: that is no picture of it.
      if (light > 0) lights.push(light);
    };
    window.requestAnimationFrame = (callback) => next((time) => {
      if (time !== last) {
        last = time;
        frame += 1;
      }
      callback(now());
      if ((window as unknown as { __note?: boolean }).__note) read();
    });
  }, BESIDE);
}

test("the picture that hung comes out of the dark, without a flash and without a jump", async ({ page }) => {
  test.setTimeout(420_000);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(DESKTOP);
  await prepare(page, "light");
  await hang(page);
  await noteLights(page);
  const lightsFrom = async (from: number, more: number) => {
    await expect.poll(() => page.evaluate(() => (window as unknown as Lights).__lights.length), { timeout: 180_000 }).toBeGreaterThanOrEqual(from + more);
    return page.evaluate((begin) => (window as unknown as Lights).__lights.slice(begin), from);
  };
  await openScene(page, EN, WALL, undefined, async () => {
    await page.evaluate(() => { (window as unknown as { __note: boolean }).__note = true; });
    const dark = await lightsFrom(0, 5);
    const came = dark.length;
    await page.evaluate(() => (window as unknown as Hanging).__hanging.splice(0).forEach((ask) => ask()));
    // The blend lasts 2 s of the scene's time, 60 pictures; the picture itself needs some frames to come.
    await expect.poll(async () => Math.max(...await lightsFrom(came, 1)), { message: "the picture comes", timeout: 180_000 }).toBeGreaterThan(dark.at(-1)! + 20);
    const seen = await page.evaluate(() => (window as unknown as Lights).__lights.length);
    const lights = [...dark, ...await lightsFrom(came, seen - came + 65)];
    const end = lights.at(-1)!;
    const steps = lights.slice(1).map((light, i) => light - lights[i]!);
    console.log(`ground beside the card: ${dark.at(-1)!.toFixed(1)} to ${end.toFixed(1)}, largest step ${Math.max(...steps).toFixed(1)}, largest fall ${Math.min(...steps).toFixed(1)}, ${lights.length} pictures`);
    expect(Math.max(...lights), "no flash: never lighter than in the end").toBeLessThan(end + 2);
    expect(Math.min(...steps), "never back").toBeGreaterThan(-2);
    expect(Math.max(...steps), "no jump: never half of the way in one picture").toBeLessThan((end - dark.at(-1)!) / 2);
  });
  const { inside, weak } = await weakTexts(page, ACTIVE_STAGE);
  expect(inside, "the stage's own text is measured").toBeGreaterThan(0);
  expect(showWeak(weak), "with the picture in").toEqual([]);
});

// Only the light theme can turn red without the repair: in the dark one the room itself is nearly black.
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
