import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// WEB-152: W8 build flag OFF (default). Needs a build WITHOUT
// NEXT_PUBLIC_W8_EXPERIENCE=1; CI runs it in its own job (the main job builds
// with the flag on, so it excludes @flag-off).
// Markers that only exist inside src/components/experience/** bundles.
const W8_MARKERS = ["yula.linear-scroll.v1", "data-scene-host", "scene-host-canvas"];

test("@flag-off home serves the 2D showcase and requests no W8 code", async ({ page }) => {
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["localhost", "127.0.0.1"].includes(host) ? route.continue() : route.abort();
  });
  const scripts: string[] = [];
  page.on("response", (response) => {
    const url = response.url();
    if (/\/_next\/static\/.*\.js(\?|$)/.test(url)) scripts.push(url);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  // Scroll and gesture: a flag-on build would start probing/loading the renderer.
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);

  expect(scripts.length).toBeGreaterThan(0);
  const offenders: string[] = [];
  for (const url of scripts) {
    const body = await (await page.request.get(url)).text();
    if (W8_MARKERS.some((marker) => body.includes(marker))) offenders.push(url);
  }
  console.log(`W8 file requests: ${offenders.length} of ${scripts.length} script requests`);
  expect(offenders).toEqual([]);

  await expect(page.locator("[data-scene-host]")).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.locator("[data-home-scenes]")).toHaveCount(1);
  await expect(page.locator("section[data-home-scene] > h2")).toHaveCount(7);

  const h1 = page.locator("h1");
  await expect(h1).toHaveCount(1);
  await expect(h1).toBeVisible();
  const top = await h1.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  expect(top).toBeGreaterThan(64); // document offset clears the fixed header

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  console.log(`axe violations: ${results.violations.length}`);
  expect(results.violations).toEqual([]);
});
