import { expect, test, type Page } from "@playwright/test";
import { localePath, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { brokenWords, doubleEveryLetter, textOutside, titlesOutside } from "./helpers/large-letters";

/** Pages in Arabic with a date behind Arabic letters: the year stands left of the day, as everywhere else. */
const DATED = ["/ar/transparency", "/ar/lab", "/ar/accessibility", "/ar/notes/how-we-verify-claims", "/ar/notes/lifeos-on-device-encryption", "/ar/notes/braavolabs-primitives-and-providers", "/ar/privacy"];

/** Every date in the text of the page: how many are drawn, and which of them stand turned round. */
const datesOf = (page: Page) =>
  page.evaluate(() => {
    // A date in a closed part has no place on the screen: open every one.
    for (const closed of document.querySelectorAll("details")) closed.open = true;
    const turned: string[] = [];
    let dates = 0;
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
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

test("a date keeps its order in Arabic", async ({ page }) => {
  for (const url of DATED) {
    await page.goto(url);
    const seen = await datesOf(page);
    expect(seen.dates, url).toBeGreaterThan(0);
    expect.soft(seen.turned, url).toEqual([]);
  }
});

/** The pages come from the site's own sitemap, so a new page is looked at without a line here. */
test("no page in Arabic shows a date turned round", async ({ page, request }) => {
  test.setTimeout(240_000);
  const xml = await (await request.get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1].trim()).pathname);
  const urls = new Set(paths.filter((p) => p === "/ar" || p.startsWith("/ar/")));
  expect(urls.size).toBeGreaterThan(10);
  for (const url of DATED) expect([...urls], "the sitemap holds the pages with a date").toContain(url);
  for (const url of urls) {
    const answer = await page.goto(url, { waitUntil: "domcontentloaded" });
    expect(answer?.status(), url).toBe(200);
    expect.soft((await datesOf(page)).turned, url).toEqual([]);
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

test("on a phone with every letter twice as large the home page stays inside the window, in every language", async ({ page }) => {
  test.setTimeout(180_000);
  await page.route("**/*", (route) => (["document", "stylesheet", "font"].includes(route.request().resourceType()) ? route.continue() : route.abort()));
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const locale of SUPPORTED_LOCALES) {
      await page.goto(localePath(locale, "/"));
      await expect(page.locator("footer .footer-links a").first()).toBeAttached();
      await doubleEveryLetter(page);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${locale} at ${width} px`).toBe(0);
      expect.soft(await titlesOutside(page), `${locale} at ${width} px`).toEqual([]);
    }
  }
});

/** Pages looked at on a narrow phone. /studio redirects unless the build has it on. */
const NARROW = ["/consulting", "/transparency", "/operating-system", "/start", "/studio", "/projects/lifeos", "/projects/ostinato", "/projects/braavolabs"];

for (const path of NARROW) {
  test(`${path} stays inside a 320 px window at normal and doubled text size, in every language`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.route("**/*", (route) => (["document", "stylesheet", "font"].includes(route.request().resourceType()) ? route.continue() : route.abort()));
    for (const locale of SUPPORTED_LOCALES) {
      await page.setViewportSize({ width: 320, height: 800 });
      const answer = await page.goto(localePath(locale, path));
      // A build with the studio off (STUDIO_ENABLED, read while building) sends /studio to /contact: that is asserted, and the
      // contact page a visitor gets there is the one measured. The studio page itself is measured only with the studio on.
      const sent = path === "/studio" && process.env.STUDIO_ENABLED !== "true";
      expect(new URL(page.url()).pathname, `${locale} ${path}`).toBe(localePath(locale, sent ? "/contact" : path));
      if (sent) expect(new URL(answer?.request().redirectedFrom()?.url() ?? page.url()).pathname, `${locale} ${path}: redirected`).toBe(localePath(locale, path));
      await page.evaluate(() => document.fonts.ready);
      for (const [width, size] of [[320, ""], [390, ""], [768, ""], [1280, ""], [320, "200%"], [390, "200%"], ...(path === "/consulting" ? [[768, "200%"] as const] : [])] as const) {
        await page.setViewportSize({ width, height: 800 });
        const wider = await page.evaluate((now) => {
          document.documentElement.style.fontSize = now;
          return document.documentElement.scrollWidth - document.documentElement.clientWidth;
        }, size);
        const at = `${locale} at ${width} px, letters ${size || "100%"}`;
        expect.soft(wider, at).toBe(0);
        expect.soft(await textOutside(page), at).toEqual([]);
        // With large text a word can be wider than its column and take two lines; more is a column squeezed to single letters.
        expect.soft(await brokenWords(page, size ? 2 : 1), `${at}: a short word cut apart`).toEqual([]);
      }
    }
  });
}
