import { expect, test, type Page } from "@playwright/test";
import {
  at, CONTROLS, DESKTOP, headingsRead, headingsShown, LOCALES, nameless, namesOf, PAGES, PHONE, prepare, readTree, settle, textsOf,
  type Lang, type Spoken,
} from "./helpers/everyone";

// YL-043: what a screen reader is given, read from the browser's own accessibility tree. How it sounds is a person's
// part: docs/operations/accessibility-3d.md. The scene is in experience-everyone-scene.spec.ts. `soft`: one run names
// everything it finds.

const LANDMARKS = ["banner", "main", "contentinfo", "navigation"];

/** The rules every page of the site keeps, whatever is on it. */
async function expectReadable(page: Page, lang: Lang, ownHeader: boolean) {
  await expect(page.locator("html")).toHaveAttribute("lang", lang.locale);
  await expect(page.locator("html")).toHaveAttribute("dir", lang.dir);
  await expect(page).toHaveTitle(/\S/);
  const tree = await readTree(page);

  expect.soft(nameless(tree, CONTROLS), "controls without a name").toEqual([]);
  expect.soft(nameless(tree, ["image", "img", "Image"]), "pictures without a text").toEqual([]);
  // A canvas or a drawing that is not marked as decoration would be read as an empty object.
  expect.soft(tree.filter((node) => /canvas/i.test(node.role)).map((node) => node.name), "the scene is decoration").toEqual([]);

  expect.soft(namesOf(tree, "main")).toHaveLength(1);
  // The opening page brings its header inside its own content, and a banner may not stand inside <main>.
  expect.soft(namesOf(tree, "banner")).toHaveLength(ownHeader ? 0 : 1);
  expect.soft(namesOf(tree, "contentinfo")).toHaveLength(1);
  const order = tree.filter((node) => ["banner", "main", "contentinfo"].includes(node.role)).map((node) => node.role);
  expect.soft(order.at(-1), "the footer comes last").toBe("contentinfo");
  expect.soft(namesOf(tree, "navigation").filter((name) => !name), "navigations without a name").toEqual([]);

  const headings = tree.filter((node) => node.role === "heading");
  expect.soft(headings.filter((node) => !node.name)).toEqual([]);
  expect.soft(headings.filter((node) => node.level === 1), "one main heading").toHaveLength(1);
  const jumps = headings.flatMap((node, i) => (i > 0 && node.level! > headings[i - 1]!.level! + 1 ? [`h${headings[i - 1]!.level} -> h${node.level} "${node.name}"`] : []));
  expect.soft(jumps, "a level is left out").toEqual([]);
  expect.soft(tree.filter((node) => node.focusable && node.role !== "RootWebArea" && !node.parents.some((role) => LANDMARKS.includes(role) || role === "dialog"))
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
          const tree = await expectReadable(page, lang, route.path === "/");
          const { mainNavigation, menuOpen } = textsOf(lang).header;
          if (name === "desktop") expect(namesOf(tree, "navigation")).toContain(mainNavigation);
          if (route.path === "/" && name === "phone") expect(namesOf(tree, "DisclosureTriangle")).toEqual([menuOpen]);
          // The page says in the tree what it says on the screen: every shown heading, in the same order.
          const shown = (await headingsShown(page, lang)).filter((heading) => !heading.hidden);
          expect(headingsRead(tree, lang)).toEqual(shown.map((heading) => heading.text));
        });
      }
    }

    if (process.env.LEADS_ENABLED === "1") {
      test("contact form: names, required fields, the answer is spoken", async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(PHONE);
        await prepare(page);
        await page.route("**/api/leads", (route) => route.fulfill({ status: 400, json: { error: "message" } }));
        await page.goto(at(lang, "/contact"));
        await settle(page);
        // Which subject comes first depends on the build; the product field belongs to this one.
        await page.locator('main form [name="intent"]').selectOption("product");
        const fields = (tree: Spoken[]) => tree.filter((node) => ["textbox", "combobox", "checkbox"].includes(node.role) && node.parents.includes("main"));
        const before = fields(await readTree(page));
        expect(before.length).toBeGreaterThanOrEqual(7);
        expect(before.filter((node) => !node.name)).toEqual([]);
        const form = page.locator("main form");
        // All filled in: an empty field is named before anything is sent (YL-104), and this is about the server's answer.
        await form.locator('[name="name"]').fill("Ada");
        await form.locator('[name="email"]').fill("ada@example.test");
        await form.locator('[name="message"]').fill("Hello");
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
