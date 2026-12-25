import { expect, test } from "@playwright/test";
import { defineLanguageEarlySuite, holdScripts } from "./helpers/language-early-suite";

defineLanguageEarlySuite({ name: "header", address: "/tr/projects", scope: "header", still: true });

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the menu with its list stays closed before the scripts are there; afterwards one choice in it works", async ({ page }) => {
    const scripts = await holdScripts(page);
    await page.goto("/tr/projects", { waitUntil: "commit" });
    const button = page.locator("[aria-controls=site-mobile-navigation]");
    const list = page.locator("#site-mobile-navigation select:has(option[value=hi])");
    await expect(button).toBeVisible();
    await button.tap();
    await expect(list).toBeDisabled();
    await expect(list).not.toBeVisible(); // so the browser's own fading of an unusable list is never seen

    scripts.release();
    await expect(list).toBeEnabled();
    await button.tap();
    await expect(list).toBeVisible();
    await list.selectOption("de");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
  });
});
