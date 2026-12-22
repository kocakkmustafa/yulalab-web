import { expect, test } from "@playwright/test";
import { defineContentSecuritySuite } from "./helpers/content-security-suite";

// YL-102, 3D build (project `w8-regression`, matched by the `experience*` name). Twin: content-security.spec.ts.
defineContentSecuritySuite("3D on");

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the <noscript> style of the 3D home page is allowed and hides the opening card", async ({ page }) => {
    await page.goto("/en");
    await expect(page.locator('[data-yula-loader="true"]').first()).toBeHidden();
  });
});
