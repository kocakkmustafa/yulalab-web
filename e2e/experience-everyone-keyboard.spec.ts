import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  at, currentStop, DESKTOP, focusMark, LOCALES, openScene, PAGES, PHONE, prepare, regionsOf, SCENE_MOMENTS, settle,
  stepsAgainstReading, THEMES, walk, weakTexts, type Stop,
} from "./helpers/everyone";

// YL-043: everything by keyboard alone in the build with the 3D opening. What each check proves and what it leaves to a
// person: docs/operations/accessibility-3d.md.

const VIEWPORTS = [{ name: "phone", size: PHONE }, { name: "desktop", size: DESKTOP }] as const;
/** "/" is the linear page here: a software renderer gets it instead of the scene. The scene has its own test below. */
const ROUTES = [{ name: "home", path: "/" }, ...PAGES];
const [TR, EN, AR] = LOCALES;
const skipLabel = (locale: string) =>
  (JSON.parse(readFileSync(path.resolve(process.cwd(), `messages/${locale}.json`), "utf8")) as { header: { skipToContent: string } }).header.skipToContent;
/** Empty when the mark of the focused control is at least one pixel wide, on every side that can be judged. */
const weakMark = async (page: Page, stop: Stop) => {
  const { all, side } = await focusMark(page);
  return all < 0.9 || side < 0.6 ? [`${stop.region} ${stop.label}: ${all.toFixed(2)}, weakest side ${side.toFixed(2)}`] : [];
};
const unseen = (stops: Stop[]) => stops.filter((stop) => stop.hidden).map((stop) => `${stop.label}: ${stop.hidden}`);

test.describe("keyboard: every control, in the order that is seen, and out again", () => {
  for (const lang of [TR, AR]) {
    for (const { name, size } of VIEWPORTS) {
      for (const route of ROUTES) {
        test(`${route.name} · ${lang.locale} · ${name}`, async ({ page }) => {
          test.setTimeout(180_000);
          await page.setViewportSize(size);
          await prepare(page);
          await page.goto(at(lang, route.path));
          await settle(page);
          await expect(page.locator("html")).toHaveAttribute("dir", lang.dir);
          const { stops, left, missed } = await walk(page);
          expect(left, "the focus leaves the page at the end: nothing holds it").toBe(true);
          expect(missed, "controls a keyboard never reaches").toEqual([]);
          expect(unseen(stops), "focused but not to be seen").toEqual([]);
          // Content and footer, and the site's own header; the opening page brings a header of its own.
          const judged = route.path === "/" ? stops.filter((stop) => stop.region !== "header") : stops;
          expect(stepsAgainstReading(judged, lang.dir === "rtl"), "steps against the reading order").toEqual([]);
          const regions = regionsOf(stops);
          expect(regions).toContain("main");
          expect(regions.indexOf("main"), "the content comes before the footer").toBeLessThan(regions.indexOf("footer"));
          expect(regions.filter((region) => region === "footer")).toHaveLength(1);
        });
      }
    }
  }
});

test.describe("keyboard: the focused control is marked, 3:1 against the same place without focus", () => {
  for (const theme of THEMES) {
    for (const { name, size } of VIEWPORTS) {
      for (const route of ROUTES) {
        // "system" ends in one of the two drawn themes: one page shows that it does.
        if (theme === "system" && route.name !== "legal") continue;
        test(`${route.name} · ${theme} · ${name}`, async ({ page }) => {
          test.setTimeout(240_000);
          await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
          await page.setViewportSize(size);
          await prepare(page, theme);
          await page.goto(at(EN, route.path));
          await settle(page);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "dark" ? "dark" : "light");
          const weak: string[] = [];
          const { stops } = await walk(page, async (stop) => {
            weak.push(...await weakMark(page, stop));
          });
          expect(stops.length).toBeGreaterThan(5);
          expect(weak, "controls whose focus is hard to see").toEqual([]);
        });
      }
    }
  }
});

test.describe("keyboard: the skip link", () => {
  for (const lang of LOCALES) {
    for (const route of ROUTES.filter(({ name }) => name === "home" || name === "legal")) {
      test(`${route.name} · ${lang.locale}`, async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(PHONE);
        await prepare(page);
        await page.goto(at(lang, route.path));
        await settle(page);
        await page.keyboard.press("Tab");
        const skip = await currentStop(page);
        expect(skip?.label).toBe(`a "${skipLabel(lang.locale)}"`);
        expect(skip?.hidden).toBe("");
        await page.keyboard.press("Enter");
        await expect(page.locator("main#main-content")).toBeFocused();
        await page.keyboard.press("Tab");
        const next = await currentStop(page);
        expect(next?.inMain, "the next stop is in the content").toBe(true);
        expect(next?.hidden).toBe("");
      });
    }
  }
});

test.describe("keyboard: open, use and leave the menus", () => {
  // One theme each: what opens is marked and readable in both.
  for (const [lang, theme] of [[EN, "dark"], [AR, "light"]] as const) {
    const rtl = lang.dir === "rtl";

    test(`phone drawer · ${lang.locale}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(PHONE);
      await prepare(page, theme);
      await page.goto(at(lang, "/privacy"));
      await settle(page);
      const trigger = page.locator('[aria-controls="site-mobile-navigation"]');
      const drawer = page.locator("#site-mobile-navigation");
      const panel = page.locator('[data-site-mobile-panel="true"]');
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(drawer).toHaveAttribute("open", "");
      // On the side of the button that opened it: the end of the line, left in Arabic.
      const weak: string[] = [];
      await expect.poll(async () => {
        const [button, box] = [(await trigger.boundingBox())!, (await panel.boundingBox())!];
        const atEdge = rtl ? box.x === 0 : box.x + box.width === PHONE.width;
        return atEdge && button.x >= box.x && button.x + button.width <= box.x + box.width;
      }, { message: "the panel stands at the edge where its button is" }).toBe(true);

      const seen: Stop[] = [];
      for (;;) {
        const stop = await currentStop(page);
        expect(stop?.region, "the focus stays in the open drawer").toBe("dialog");
        if (seen.some((other) => JSON.stringify(other.box) === JSON.stringify(stop!.box) && other.label === stop!.label)) break;
        seen.push(stop!);
        weak.push(...await weakMark(page, stop!));
        expect(seen.length).toBeLessThan(60);
        await page.keyboard.press("Tab");
      }
      expect(seen).toHaveLength(await drawer.locator("a, button, select").count());
      expect(unseen(seen)).toEqual([]);
      expect(weak).toEqual([]);
      expect((await weakTexts(page)).weak, "text in the open drawer").toEqual([]);
      await page.keyboard.press("Escape");
      await expect(drawer).not.toHaveAttribute("open", "");
      await expect(trigger).toBeFocused();
    });

    test(`doors panel · ${lang.locale}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(DESKTOP);
      await prepare(page, theme);
      await page.goto(at(lang, "/privacy"));
      await settle(page);
      const trigger = page.locator("[data-site-doors-trigger]");
      const panel = page.locator("[data-site-doors-panel]");
      await trigger.focus();
      await page.keyboard.press("Enter");
      const [button, box] = [(await trigger.boundingBox())!, (await panel.boundingBox())!];
      const ends = rtl ? [button.x, box.x] : [button.x + button.width, box.x + box.width];
      expect(Math.abs(ends[0]! - ends[1]!), "the panel ends where its button ends").toBeLessThanOrEqual(1);
      await page.keyboard.press("Tab");
      await expect(panel.locator("a").first()).toBeFocused();
      expect(await weakMark(page, (await currentStop(page))!)).toEqual([]);
      const texts = await weakTexts(page, "[data-site-doors-panel]");
      expect(texts.inside).toBeGreaterThan(2);
      expect(texts.weak).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test(`menu of the opening page · ${lang.locale}`, async ({ page }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(PHONE);
      await prepare(page, theme);
      await page.goto(at(lang, "/"));
      await settle(page);
      const menu = page.locator("[data-yula-experience] header details");
      const button = menu.locator("summary");
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(menu).toHaveAttribute("open", "");
      for (const link of await menu.locator("a").all()) {
        await page.keyboard.press("Tab");
        await expect(link).toBeFocused();
        const stop = (await currentStop(page))!;
        expect(stop.hidden).toBe("");
        expect(await weakMark(page, stop)).toEqual([]);
      }
      const texts = await weakTexts(page, "[data-yula-experience] header details");
      expect(texts.inside).toBeGreaterThan(2);
      expect(texts.weak).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(menu).not.toHaveAttribute("open", "");
      await expect(button).toBeFocused();
    });
  }

  for (const lang of [EN, AR]) {
    test(`the menu line of the opening page leads into its sections · ${lang.locale}`, async ({ page }) => {
      test.setTimeout(150_000);
      await page.setViewportSize(DESKTOP);
      await prepare(page);
      await page.goto(at(lang, "/"));
      await settle(page);
      const links = page.locator("[data-yula-experience] header > nav a[href^='#']");
      await expect(links).toHaveCount(3);
      for (const link of await links.all()) {
        const id = (await link.getAttribute("href"))!.slice(1);
        await link.focus();
        await page.keyboard.press("Enter");
        const section = page.locator(`#${id}`);
        await expect(section).toBeFocused();
        await expect(section).toHaveAccessibleName(/\S/);
        await expect.poll(() => section.evaluate((el) => Math.abs(el.getBoundingClientRect().top)), { timeout: 15_000 }).toBeLessThan(200);
      }
    });
  }

  test("arrow keys in the language list do not leave the page, Enter does", async ({ page }) => {
    // A Mac opens the list with the arrow keys instead of changing it.
    const steps = process.platform !== "darwin";
    await page.setViewportSize(DESKTOP);
    await prepare(page);
    await page.goto("/en/privacy");
    await settle(page);
    const select = page.locator("header select").first();
    await select.focus();
    if (steps) {
      await page.keyboard.press("ArrowDown");
      await expect(select).not.toHaveValue("en");
      const chosen = await select.inputValue();
      await page.keyboard.press("ArrowUp");
      await expect(select).toHaveValue("en");
      await page.keyboard.press("ArrowDown");
      expect(new URL(page.url()).pathname, "only looking").toBe("/en/privacy");
      await page.keyboard.press("Enter");
      await expect(page.locator("html")).toHaveAttribute("lang", chosen);
    } else {
      await select.selectOption("ar");
      await expect(page.locator("html")).toHaveAttribute("lang", "ar");
    }
  });
});

test.describe("keyboard: over the 3D scene", () => {
  for (const lang of [EN, AR]) {
    for (const moment of SCENE_MOMENTS) {
      const { stage } = moment;
      test(`${stage} · ${lang.locale}`, async ({ page }) => {
        test.setTimeout(180_000);
        await page.setViewportSize(DESKTOP);
        await prepare(page);
        await openScene(page, lang, moment);
        const weak: string[] = [];
        const { stops, left, missed } = await walk(page, lang === EN && stage === "portfolio" ? async (stop) => {
          weak.push(...await weakMark(page, stop));
        } : undefined);
        expect(left).toBe(true);
        expect(missed).toEqual([]);
        expect(unseen(stops)).toEqual([]);
        expect(weak, "marks over the scene").toEqual([]);
        if (lang.dir === "ltr") expect(stepsAgainstReading(stops, false)).toEqual([]);
      });
    }
  }
});

if (process.env.LEADS_ENABLED === "1") {
  test.describe("keyboard: the contact form", () => {
    for (const lang of LOCALES) {
      test(`filled, corrected and sent without a pointer · ${lang.locale}`, async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(PHONE);
        await prepare(page);
        let answer = { status: 400, json: { error: "email" } as Record<string, string> };
        await page.route("**/api/leads", (route) => route.fulfill(answer));
        await page.goto(at(lang, "/contact"));
        await settle(page);
        const form = page.locator("main form");
        await form.locator('[name="name"]').focus();
        await page.keyboard.type("Ada Test");
        await page.keyboard.press("Tab");
        await expect(form.locator('[name="email"]')).toBeFocused();
        await page.keyboard.type("ada@example.com");
        for (const name of ["company", "intent", "productSlug", "message"]) {
          await page.keyboard.press("Tab");
          await expect(form.locator(`[name="${name}"]`)).toBeFocused();
        }
        await page.keyboard.type("Test");
        await page.keyboard.press("Tab");
        await expect(form.locator('[name="consent"]')).toBeFocused();
        await page.keyboard.press("Space");
        await page.keyboard.press("Tab");
        await expect(form.locator("a")).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(form.locator('button[type="submit"]')).toBeFocused();
        await page.keyboard.press("Enter");
        // The answer is about one field: the focus goes there, and the sentence is tied to it.
        const email = form.locator('[name="email"]');
        await expect(email).toBeFocused();
        await expect(email).toHaveAttribute("aria-invalid", "true");
        await expect(email).toHaveAccessibleDescription(/\S/);
        expect((await currentStop(page))?.hidden).toBe("");
        answer = { status: 201, json: { receiptId: "rcpt-123" } };
        await page.keyboard.press("Enter");
        const receipt = page.locator('main [role="status"]', { hasText: "rcpt-123" });
        await expect(receipt).toBeFocused();
        await expect(receipt).toHaveAccessibleName(/\S/);
      });
    }
  });
}
