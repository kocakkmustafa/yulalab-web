import { expect, test, type Page } from "@playwright/test";
import {
  at, DESKTOP, LOCALES, openScene, PAGES, PHONE, prepare, readTree, SCENE_MOMENTS, settle, type Lang, type Spoken,
} from "./helpers/everyone";

// YL-043: what a screen reader is given, read from the browser's own accessibility tree. How it sounds is a person's
// part: docs/operations/accessibility-3d.md.

const CONTROLS = ["link", "button", "combobox", "textbox", "checkbox", "slider", "DisclosureTriangle"];
const LANDMARKS = ["banner", "main", "contentinfo", "navigation"];

const names = (tree: Spoken[], role: string) => tree.filter((node) => node.role === role).map((node) => node.name);

/** The rules every page of the site keeps, whatever is on it. */
async function expectReadable(page: Page, lang: Lang) {
  await expect(page.locator("html")).toHaveAttribute("lang", lang.locale);
  await expect(page.locator("html")).toHaveAttribute("dir", lang.dir);
  await expect(page).toHaveTitle(/\S/);
  const tree = await readTree(page);

  expect(tree.filter((node) => CONTROLS.includes(node.role) && !node.name).map((node) => `${node.role} in ${node.parents.slice(-3)}`), "controls without a name").toEqual([]);
  expect(tree.filter((node) => /^(image|img)$/i.test(node.role) && !node.name).length, "pictures without a text").toBe(0);
  // A canvas or a drawing that is not marked as decoration would be read as an empty object.
  expect(tree.filter((node) => /canvas/i.test(node.role)).map((node) => node.name), "the scene is decoration").toEqual([]);

  expect(names(tree, "main")).toHaveLength(1);
  expect(names(tree, "banner")).toHaveLength(1);
  expect(names(tree, "contentinfo")).toHaveLength(1);
  const order = tree.filter((node) => ["banner", "main", "contentinfo"].includes(node.role)).map((node) => node.role);
  expect(order.at(-1), "the footer comes last").toBe("contentinfo");
  expect(names(tree, "navigation").filter((name) => !name), "navigations without a name").toEqual([]);

  const headings = tree.filter((node) => node.role === "heading");
  expect(headings.filter((node) => !node.name)).toEqual([]);
  expect(headings.filter((node) => node.level === 1), "one main heading").toHaveLength(1);
  const jumps = headings.flatMap((node, i) => (i > 0 && node.level! > headings[i - 1]!.level! + 1 ? [`h${headings[i - 1]!.level} -> h${node.level} "${node.name}"`] : []));
  expect(jumps, "a level is left out").toEqual([]);
  expect(tree.filter((node) => node.focusable && node.role !== "RootWebArea" && !node.parents.some((role) => LANDMARKS.includes(role) || role === "dialog"))
    .filter((node) => CONTROLS.includes(node.role)).map((node) => node.name).length, "only the skip link stands outside the landmarks").toBeLessThanOrEqual(1);
  return tree;
}

for (const lang of LOCALES) {
  test.describe(`accessibility tree · ${lang.locale}`, () => {
    for (const route of [{ name: "home", path: "/" }, ...PAGES]) {
      for (const [name, size] of [["phone", PHONE], ["desktop", DESKTOP]] as const) {
        test(`${route.name} · ${name}`, async ({ page }) => {
          test.setTimeout(120_000);
          await page.setViewportSize(size);
          await prepare(page);
          await page.goto(at(lang, route.path));
          await settle(page);
          const tree = await expectReadable(page, lang);
          // The page says in the tree what it says on the screen: every shown heading, in the same order.
          const shown = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("h1, h2, h3, h4")]
            .filter((el) => el.checkVisibility({ visibilityProperty: true }))
            .map((el) => el.textContent!.replace(/\s+/g, "")));
          expect(names(tree, "heading").map((text) => text.replace(/\s+/g, ""))).toEqual(shown);
        });
      }
    }

    test("the 3D scene: every moment says its text, the picture is decoration", async ({ page }) => {
      test.setTimeout(400_000);
      await page.setViewportSize(DESKTOP);
      await prepare(page);
      for (const { stage, progress } of SCENE_MOMENTS) {
        await test.step(stage, async () => {
          await openScene(page, lang, progress);
          await expect(page.locator("canvas").locator("xpath=ancestor-or-self::*[@aria-hidden='true']").first()).toBeAttached();
          const tree = await readTree(page);
          expect(tree.filter((node) => CONTROLS.includes(node.role) && !node.name), "controls without a name").toEqual([]);
          expect(tree.filter((node) => /canvas/i.test(node.role))).toEqual([]);
          // What the stage shows as its heading is what the tree gives, and nothing of the stages that are not shown.
          const shown = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-yula-experience] :is(h1, h2, h3)")]
            .filter((el) => !el.closest("[aria-hidden='true'], [inert]") && el.checkVisibility({ visibilityProperty: true }))
            .map((el) => el.textContent!.replace(/\s+/g, "")));
          expect(shown.length, "the moment has a heading").toBeGreaterThan(0);
          const read = names(tree, "heading").map((text) => text.replace(/\s+/g, ""));
          expect(read.filter((text) => shown.includes(text))).toEqual(shown);
        });
      }
    });

    if (process.env.LEADS_ENABLED === "1") {
      test("contact form: names, required fields, the answer is spoken", async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(PHONE);
        await prepare(page);
        await page.route("**/api/leads", (route) => route.fulfill({ status: 400, json: { error: "message" } }));
        await page.goto(at(lang, "/contact"));
        await settle(page);
        const fields = (tree: Spoken[]) => tree.filter((node) => ["textbox", "combobox", "checkbox"].includes(node.role) && node.parents.includes("main"));
        const before = fields(await readTree(page));
        expect(before.length).toBeGreaterThanOrEqual(7);
        expect(before.filter((node) => !node.name)).toEqual([]);
        const form = page.locator("main form");
        await form.locator('[name="consent"]').check();
        await form.locator('button[type="submit"]').click();
        await expect(form.locator('[name="message"]')).toBeFocused();
        const tree = await readTree(page);
        const wrong = fields(tree).filter((node) => node.invalid === "true");
        expect(wrong).toHaveLength(1);
        expect(wrong[0]!.description).not.toBe("");
        const status = tree.findIndex((node) => node.role === "status" && node.live === "polite" && node.parents.includes("main"));
        expect(status, "a polite live message").toBeGreaterThan(-1);
        expect(tree.slice(status + 1).some((node) => node.name === wrong[0]!.description), "it says the same sentence").toBe(true);
      });
    }
  });
}
