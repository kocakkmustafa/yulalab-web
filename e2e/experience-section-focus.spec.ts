import { expect, test } from "@playwright/test";

// YL-018d: with the keyboard only, a choice in the journey's phone menu puts the
// focus on the chosen section and it stays there; in the 3D journey (normal
// motion, needs a GPU) and in the linear document (reduced motion).

const ROOT = '[data-yula-experience="true"]';
// Menu order, with the journey stage each choice leads to.
const SECTIONS = [["experience-portfolio", "portfolio"], ["experience-manifesto", "mission"], ["experience-proof", "proof"]];

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
});

for (const locale of ["tr", "ar"] as const) {
  for (const motion of ["no-preference", "reduce"] as const) {
    const linear = motion === "reduce";
    test(`a menu choice moves the keyboard focus to its section (${locale}, motion ${motion})`, { tag: linear ? [] : "@hardware-webgl" }, async ({ page }) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ reducedMotion: motion });
      await page.goto(locale === "tr" ? "/" : "/ar");
      const root = page.locator(ROOT);
      await expect(root).toHaveAttribute("data-experience-mounted", "true");
      await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });
      test.skip(!linear && await root.getAttribute("data-experience-fallback") === "true", "The 3D journey requires a hardware renderer.");
      await expect(root).toHaveAttribute("data-experience-ready", "true", { timeout: 45_000 });
      await expect(root.locator("[data-experience-static]")).toHaveCount(linear ? 1 : 0);

      const menu = root.locator("header details");
      for (const [index, [id, stage]] of SECTIONS.entries()) {
        await menu.locator("summary").focus();
        await page.keyboard.press("Enter");
        await expect(menu).toHaveAttribute("open", "");
        // The first link is the consulting page; the sections follow in this order.
        for (let step = 0; step < index + 2; step += 1) await page.keyboard.press("Tab");
        await expect(menu.locator(`a[href="#${id}"]`)).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`#${id}$`));
        await expect(menu).not.toHaveAttribute("open", "");
        const target = page.locator(`#${id}`);
        await expect(target).toBeFocused();
        if (!linear) await expect(target).toHaveAccessibleName(/\S/);
        await expect.poll(() => target.evaluate((element) => Math.abs(element.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(200);
        if (!linear) await expect(root).toHaveAttribute("data-stage", stage);
        await expect(target).toBeFocused(); // the scroll and the stage change must not take it away
      }
    });
  }
}

// YL-085: a section is chosen again after the visitor has gone back up. The address does not change then; the choice
// counts all the same, and the page opened next begins at its own top.
// On a computer the running opening goes there by its own eased scroll; a phone and the linear document do not have it.
for (const [motion, width] of [["no-preference", 1280], ["no-preference", 390], ["reduce", 390]] as const) {
  const linear = motion === "reduce";
  test(`the same menu choice works a second time, and the next page begins at its top (motion ${motion}, ${width} px)`, { tag: linear ? [] : "@hardware-webgl" }, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/en");
    const root = page.locator(ROOT);
    await expect(root).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });
    test.skip(!linear && await root.getAttribute("data-experience-fallback") === "true", "The 3D journey requires a hardware renderer.");
    await expect(root).toHaveAttribute("data-experience-ready", "true", { timeout: 45_000 });
    const phone = width === 390;
    const menu = root.locator(phone ? "header details" : "header > nav");
    const distance = () => page.locator("#experience-portfolio").evaluate((element) => Math.abs(element.getBoundingClientRect().top));
    for (const time of ["first", "second"]) {
      // Asked again until it holds: an eased scroll that is still running would go on to its end.
      await expect.poll(async () => {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        return distance();
      }, { intervals: [500] }).toBeGreaterThan(400);
      if (phone) await menu.locator("summary").click();
      await menu.locator('a[href="#experience-portfolio"]').click();
      await expect.poll(distance, { message: `${time} choice`, timeout: 15_000 }).toBeLessThan(200);
    }
    if (phone) await menu.locator("summary").click();
    await menu.locator('a[href$="/consulting"]').click();
    await expect(page).toHaveURL(/\/en\/consulting$/);
    await expect(page.locator("main h1")).toBeInViewport();
    await expect.poll(() => page.evaluate(() => Math.round(scrollY))).toBe(0);
  });
}
