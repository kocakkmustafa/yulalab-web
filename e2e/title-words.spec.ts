import { expect, test, type Page } from "@playwright/test";

/**
 * YL-104: large titles on a phone. No name of ours and no word of up to 12 letters is broken over two lines,
 * and nothing stands out of the page. A small fixed set: the widest words of the languages that use our own
 * typeface, so the result does not depend on the fonts of the computer.
 *
 * Longer words may break, at a hyphen the browser sets. The browser of this test has no word lists, so whether
 * the hyphen stands at the right place cannot be proven here.
 */
const TITLES = [
  "/en/delete-account/lifeos",
  "/en/notes/braavolabs-primitives-and-providers",
  "/de/consulting",
  "/de/projects",
  "/de/terms",
  "/de/delete-account/lifeos",
  "/fr/privacy/braavolabs",
  "/es-419/notes/how-we-verify-claims",
  "/pt-BR/transparency",
  "/it/privacy/motion",
  "/pl/lab",
  "/pl/notes/lifeos-on-device-encryption",
  "/id/privacy",
  "/notes/lifeos-on-device-encryption",
];
const NAMES = "Braavolabs|LifeOS|Ostinato|Gravita|Lissom|JabLab|Choreia|Yula|Produktfamilie";

const read = (page: Page) =>
  page.evaluate((names) => {
    const broken: string[] = [];
    let words = 0, left = Infinity, right = -Infinity;
    for (const title of document.querySelectorAll("main h1")) {
      const step = parseFloat(getComputedStyle(title).fontSize) * 0.4;
      const texts = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const node = texts.currentNode as Text;
        for (const word of node.data.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
          words += 1;
          let top: number | undefined;
          for (let i = word.index; i < word.index + word[0].length; i += 1) {
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const box = range.getClientRects()[0];
            if (!box?.width) continue;
            left = Math.min(left, box.left);
            right = Math.max(right, box.right);
            if (top !== undefined && Math.abs(box.top - top) > step && (word[0].length <= 12 || new RegExp(names).test(word[0])))
              broken.push(`${word[0].slice(0, i - word.index)}|${word[0].slice(i - word.index)}`);
            top = box.top;
          }
        }
      }
    }
    return { words, broken, inside: left >= -0.5 && right <= innerWidth + 0.5 };
  }, NAMES);

for (const width of [320, 390]) {
  test(`titles keep their words whole at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    // Only the page, its styles and its typeface: the scripts add nothing to a title.
    await page.route("**/*", (route) => (["document", "stylesheet", "font"].includes(route.request().resourceType()) ? route.continue() : route.abort()));
    for (const url of TITLES) {
      await page.goto(url, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      const now = await read(page);
      expect(now.words, url).toBeGreaterThan(0);
      expect.soft(now.broken, url).toEqual([]);
      expect.soft(now.inside, url).toBe(true);
      // Twice the text size: a long word may break there, but nothing leaves the page.
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      expect.soft((await read(page)).inside, `${url} at 200 % text`).toBe(true);
    }
  });
}

test("from 480 px on a title has the size it always had", async ({ page }) => {
  const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("main h1")!).fontSize));
  await page.setViewportSize({ width: 480, height: 800 });
  await page.goto("/pl/lab");
  expect(await size()).toBeCloseTo(60.16, 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await size()).toBeCloseTo(80, 1);
});
