import { expect, test } from "@playwright/test";
import { watchPolicy } from "./helpers/content-security";
import { defineContentSecuritySuite } from "./helpers/content-security-suite";

// YL-102, flag-off build (project `production`). Twin for the 3D build: experience-content-security.spec.ts.
defineContentSecuritySuite("3D off");

test("the two private pages keep their own, single rule and run without a violation", async ({ page }) => {
  const stopped = await watchPolicy(page);
  await page.route("**/functions/v1/**", (route) => route.fulfill({ status: 503, json: {} }));
  for (const path of ["/data-request/verify", "/tr/motion/consent"]) {
    const response = await page.goto(`${path}#token=${"a".repeat(104)}`);
    const rules = (await response!.headersArray()).filter((h) => /^content-security-policy/i.test(h.name));
    expect(rules, path).toHaveLength(1);
    expect(rules[0].value, path).toMatch(/^default-src 'none'/);
    expect(rules[0].value, path).toMatch(/script-src 'nonce-/);
    expect(rules[0].value, path).not.toContain("unsafe-inline");
    // The tab icon: without this line Firefox refuses it and writes an error.
    expect(rules[0].value.match(/img-src[^;]*/g), path).toEqual(["img-src 'self'"]);
  }
  expect(await stopped()).toEqual([]);
});
