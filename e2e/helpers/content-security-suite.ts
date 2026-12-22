import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { expectSiteRule, scrollThrough, tryForbidden, watchPolicy } from "./content-security";

// YL-102: every kind of page, used like a visitor does, without one thing stopped by the content security
// rule; and the things the rule exists for are stopped. Same suite on both builds (3D opening off and on).
// Read in a Node process of its own: Playwright loads .mjs files as CommonJS, where `import.meta` fails.
// The 3D opening needs a looser style line, so each suite asks for the rule of its own build.
const policyOf = (opening3d: boolean) => execFileSync(
  process.execPath,
  ["--input-type=module", "-e", `import { contentSecurityPolicy } from "./next.config.mjs"; process.stdout.write(contentSecurityPolicy({ dev: false, opening3d: ${opening3d} }))`],
  { encoding: "utf8" },
);

const PAGES = [
  "/", "/en", "/ar", // home
  "/projects", "/projects/lifeos", "/en/projects/braavolabs", "/projects/ostinato", // products
  "/lab", "/en/lab", // demos
  "/contact", "/consulting", "/data-request", "/delete-account/motion", "/support", // forms
  "/privacy", "/terms", "/operating-system", "/transparency", "/notes", // text
  "/en/no-such-page", // not found
];

export function defineContentSecuritySuite(mode: "3D on" | "3D off") {
  const POLICY = policyOf(mode === "3D on");
  test.describe(`content security rule, ${mode}`, () => {
    test.beforeEach(async ({ page }) => {
      // Nothing leaves the page: answers of our own API are made up here.
      await page.route("**/api/**", (route) =>
        route.request().method() === "GET" ? route.fallback() : route.fulfill({ status: 503, json: { error: "unavailable" } }),
      );
    });

    for (const path of PAGES) {
      test(`${path} loads and works without a violation`, async ({ page }) => {
        const stopped = await watchPolicy(page);
        await expectSiteRule(await page.goto(path), POLICY);
        await scrollThrough(page);
        const main = page.locator("#main-content");
        // Typing starts the invisible form check (its own script file, then a request to our API).
        for (const field of await main.locator("input:not([type=checkbox]):not([type=radio]):visible, textarea:visible").all()) {
          if (await field.isEditable()) await field.fill("ada@example.com").catch(() => {}); // number and date fields refuse text
        }
        for (const button of (await main.locator("button:visible:enabled").all()).slice(0, 12)) {
          await button.click({ timeout: 1_000 }).catch(() => {}); // a click may remove the buttons after it
        }
        expect(await stopped()).toEqual([]);
      });
    }

    test("moving between pages keeps working under the first page's rule", async ({ page }) => {
      const stopped = await watchPolicy(page);
      await page.goto("/en/projects");
      await page.locator('#main-content a[href="/en/projects/lifeos"]').first().click();
      await expect(page).toHaveURL(/\/en\/projects\/lifeos$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/en\/projects$/);
      expect(await stopped()).toEqual([]);
    });

    test("files opened on their own show without a violation", async ({ page }) => {
      const stopped = await watchPolicy(page);
      for (const file of ["/icon.svg", "/brand/yulalab-banner.png", "/version.json", "/robots.txt"]) await page.goto(file);
      expect(await stopped()).toEqual([]);
    });

    test("injected handlers, styles, workers, blob pictures and a base address are stopped", async ({ page }) => {
      const stopped = await watchPolicy(page);
      await page.goto("/en/privacy");
      expect(await tryForbidden(page)).toEqual(mode === "3D on" ? ["style element"] : []);
      const lines = (await stopped()).join("\n");
      for (const directive of ["script-src-attr", "worker-src", "img-src", "base-uri", ...(mode === "3D on" ? [] : ["style-src-elem"])]) {
        expect(lines).toContain(directive);
      }
    });
  });
}
