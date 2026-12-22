import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectPrimaryLink, expectTitle, FIRST_VIEW_LOCALES, PHONE_CONTEXT, PRIMARY_LINK, primaryLinkOf } from "./helpers/first-view";
import { defineFirstViewRequests, THREE_MARKERS } from "./helpers/first-view-requests";
import { defineFirstViewSuite } from "./helpers/first-view-suite";

// YL-041a slices a and b, flag-on build (project `w8-regression`, matched by the `experience*` name). Twin: first-view.spec.ts.
defineFirstViewSuite("3D on");
defineFirstViewRequests("3D on");

// YL-041d: title and main link stand on the opening card. A runner has only software WebGL, for which the site serves
// the linear document and draws no card; the renderer's name is replaced, so the card runs here as on a real phone.
const ROOT = "[data-yula-experience]";
const SCRIPT = /\/_next\/static\/.*\.js(\?|$)/;

async function onCardPhone(browser: Browser, lang: string, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ ...PHONE_CONTEXT, locale: lang });
  try {
    await context.addInitScript(() => {
      const original = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (name: number) {
        const value = original.call(this, name);
        return typeof value === "string" && /swiftshader|llvmpipe|software/i.test(value) ? "Test GPU" : value;
      };
    });
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

type Sample = { stage: string; seen: boolean; settled: boolean; titles: number; box: number[] };

for (const { locale, path, lang, dir } of FIRST_VIEW_LOCALES) {
  test.describe(`opening card on a phone, ${locale}`, () => {
    test("title and main link are visible in every frame, before and while the card runs, and do not move", async ({ browser }) => {
      test.setTimeout(120_000);
      await onCardPhone(browser, lang, async (page) => {
        // Long enough for painted frames of the server HTML with its fonts, before any script.
        await page.route(SCRIPT, (route) => { setTimeout(() => void route.continue().catch(() => {}), 2_000); });
        await page.addInitScript((selector) => {
          const samples: Sample[] = [];
          (window as unknown as { __card: Sample[] }).__card = samples;
          const sample = () => {
            const root = document.querySelector<HTMLElement>("[data-yula-experience]");
            const parts = [document.querySelector("main h1"), document.querySelector(selector)];
            if (root && document.readyState !== "loading" && document.querySelector("[data-yula-loader]")) {
              const seen = parts.every((el) => {
                if (!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
                const box = el.getBoundingClientRect();
                const top = document.elementFromPoint(box.left + box.width / 2, box.top + 12);
                return Boolean(top && el.contains(top));
              });
              samples.push({
                stage: root.dataset.firstView ?? "none", seen, settled: document.fonts.status === "loaded",
                titles: document.querySelectorAll("main h1").length,
                box: parts.flatMap((el) => { const r = el?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height] : []; }),
              });
            }
            requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        }, PRIMARY_LINK);
        await page.goto(path, { waitUntil: "domcontentloaded" });
        const root = page.locator(ROOT);
        await expect(root).toHaveAttribute("data-first-view", "card", { timeout: 45_000 });
        await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 60_000 });
        const samples = await page.evaluate(() => (window as unknown as { __card: Sample[] }).__card);
        for (const stage of ["server", "card"]) expect(samples.filter((s) => s.stage === stage).length, `frames: ${stage}`).toBeGreaterThan(3);
        expect(samples.filter((s) => !s.seen || s.titles !== 1), "frames without title or link, or with two titles").toEqual([]);
        const settled = samples.filter((s) => s.settled && (s.stage === "server" || s.stage === "card"));
        expect(new Set(settled.map((s) => s.stage)).size, "both stages measured with their fonts").toBe(2);
        for (const s of settled) s.box.forEach((v, i) => expect(Math.abs(v - settled[0]!.box[i]!), `${s.stage}, value ${i}`).toBeLessThanOrEqual(1));
        // The scene arrived (not the fallback): the title is still where it was.
        if ((await root.getAttribute("data-experience-fallback")) !== "true") {
          const box = (await page.locator("main h1").boundingBox())!;
          expect(Math.abs(box.y - settled[0]!.box[1]!)).toBeLessThanOrEqual(1);
        }
      });
    });

    test("the 3D file held back: title and main link are visible and usable while the card waits", async ({ browser }) => {
      test.setTimeout(120_000);
      await onCardPhone(browser, lang, async (page) => {
        let held = 0;
        await page.route(SCRIPT, async (route) => {
          try {
            const response = await route.fetch();
            const body = await response.text();
            if (THREE_MARKERS.some((marker) => body.includes(marker))) { held += 1; return; }
            await route.fulfill({ response, body });
          } catch { /* the page closed first */ }
        });
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect.poll(() => held, { timeout: 45_000 }).toBeGreaterThan(0);
        await expect(page.locator(ROOT)).toHaveAttribute("data-first-view", "card");
        await expectTitle(page, lang, dir);
        await expectPrimaryLink(page);
        await expect(page.locator("[data-yula-loader]"), "the card is still there").toHaveCount(1);
        // Followed on the card: the address is kept, and without the 3D file the linear document opens at the section.
        await primaryLinkOf(page).click();
        expect(await page.evaluate(() => location.hash)).toBe("#experience-portfolio");
        await expect(page.locator(ROOT)).toHaveAttribute("data-loader-visible", "false", { timeout: 60_000 });
        await expect.poll(() => page.locator("#experience-portfolio").evaluate((el) => Math.abs(el.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(120);
      });
    });
  });
}
