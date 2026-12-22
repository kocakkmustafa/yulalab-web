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
