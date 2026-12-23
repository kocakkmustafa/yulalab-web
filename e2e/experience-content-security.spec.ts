import { expect, test } from "@playwright/test";
import { watchPolicy } from "./helpers/content-security";
import { defineContentSecuritySuite } from "./helpers/content-security-suite";

// YL-102, 3D build (project `w8-regression`, matched by the `experience*` name). Twin: content-security.spec.ts.
defineContentSecuritySuite("3D on");

// FIRST_VIEW_CSS in YulaExperience.tsx reserves the scrollbar's place on <html>; nothing else on the site does.
const gutter = () => getComputedStyle(document.documentElement).scrollbarGutter;

test.describe("start style of the 3D home page", () => {
  test("the start style works when the server sends the page, and when the browser adds it after a move", async ({ page }) => {
    // With only software WebGL the linear page takes over at once and the style is gone before anybody can see it;
    // the renderer's name is replaced, so the opening card stays as on a real computer (experience-first-view.spec.ts).
    await page.addInitScript(() => {
      const original = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (name: number) {
        const value = original.call(this, name);
        return typeof value === "string" && /swiftshader|llvmpipe|software/i.test(value) ? "Test GPU" : value;
      };
    });
    const stopped = await watchPolicy(page);
    // The scripts wait, so the page stays as the server sent it.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/\/_next\/static\/.*\.js/, async (route) => { await held; await route.continue().catch(() => {}); });
    await page.goto("/en", { waitUntil: "commit" });
    await expect(page.locator('[data-first-view="server"]')).toBeAttached();
    await expect.poll(() => page.evaluate(gutter)).toBe("stable");
    release();
    await page.unroute(/\/_next\/static\/.*\.js/);

    await page.goto("/en/privacy");
    expect(await page.evaluate(gutter)).toBe("auto");
    // The style lives only while the opening card is up: note what the browser made of it as soon as it is there.
    await page.evaluate(() => {
      new MutationObserver(() => {
        const style = document.querySelector<HTMLStyleElement>("[data-yula-experience] > style");
        if (style) (window as unknown as { __rules: number }).__rules = style.sheet?.cssRules.length ?? 0;
      }).observe(document.documentElement, { childList: true, subtree: true });
    });
    await page.locator('header a[href="/en"]').first().click();
    await expect(page.locator('[data-yula-experience="true"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __rules?: number }).__rules ?? 0)).toBeGreaterThan(5);
    expect(await stopped()).toEqual([]);
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the <noscript> style of the 3D home page is allowed and hides the opening card", async ({ page }) => {
    await page.goto("/en");
    await expect(page.locator('[data-yula-loader="true"]').first()).toBeHidden();
  });
});
