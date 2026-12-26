import { expect, test } from "@playwright/test";

/** Pages in Arabic with a date behind Arabic letters: the year stands left of the day, as everywhere else. */
const DATED = ["/ar/transparency", "/ar/lab", "/ar/accessibility", "/ar/notes/how-we-verify-claims", "/ar/notes/lifeos-on-device-encryption", "/ar/notes/braavolabs-primitives-and-providers"];

test("a date keeps its order in Arabic", async ({ page }) => {
  for (const url of DATED) {
    await page.goto(url);
    const seen = await page.evaluate(() => {
      const turned: string[] = [];
      let dates = 0;
      const texts = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const node = texts.currentNode as Text;
        for (const date of node.data.matchAll(/(?<![\w.-])\d{4}-\d{2}-\d{2}(?![\w-])/g)) {
          const box = (from: number, to: number) => {
            const range = document.createRange();
            range.setStart(node, date.index + from);
            range.setEnd(node, date.index + to);
            return range.getClientRects()[0];
          };
          const year = box(0, 4), day = box(8, 10);
          if (!year?.width || !day?.width) continue;
          dates += 1;
          // Over two lines the sides say nothing.
          if (Math.abs(year.top - day.top) < 3 && year.left > day.left) turned.push(node.data.trim().slice(0, 60));
        }
      }
      return { dates, turned };
    });
    expect(seen.dates, url).toBeGreaterThan(0);
    expect.soft(seen.turned, url).toEqual([]);
  }
});

test("German with letters twice as large: the home page does not slide sideways", async ({ page }) => {
  // Only the page, its styles and its typeface: the scripts add nothing to the width.
  await page.route("**/*", (route) => (["document", "stylesheet", "font"].includes(route.request().resourceType()) ? route.continue() : route.abort()));
  await page.goto("/de");
  await expect(page.locator("footer .footer-links a").first()).toBeAttached();
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const size of ["", "200%"]) {
      const wider = await page.evaluate((now) => {
        document.documentElement.style.fontSize = now;
        return document.documentElement.scrollWidth - document.documentElement.clientWidth;
      }, size);
      expect.soft(wider, `${width} px, letters ${size || "100%"}`).toBe(0);
    }
  }
});
