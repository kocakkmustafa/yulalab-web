import { expect, test, type Page } from "@playwright/test";

// The page is readable before its scripts are there (slow line). The language list takes no choice until then: a choice
// nobody hears would be taken back without a word. Runs in Chromium (language-early and experience-language-early)
// and in WebKit and Firefox (.github/ci/engines.e2e.ts).

/** Holds every script file back until `release` is called; `again` holds them back once more. */
export async function holdScripts(page: Page) {
  let release!: () => void;
  let held!: Promise<void>;
  const again = () => { held = new Promise<void>((done) => { release = done; }); };
  again();
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await held;
    await route.continue().catch(() => {}); // a page that was left meanwhile no longer waits for its files
  });
  return { release: () => release(), again };
}

/**
 * `address` is a Turkish page that shows the list on a wide window, inside `scope`: the page of the 3D opening holds the
 * header of the other pages too, not shown. `still`: nothing moves behind the list, so that two pictures can be compared.
 */
type Place = { name: string; address: string; scope: string; still: boolean };

export function defineLanguageEarlySuite({ name, address, scope, still }: Place) {
  /** The list with its label around it. */
  const box = (page: Page) => page.locator(`${scope} label:has(option[value=hi])`).first();
  /**
   * Where the list stands, read without the room for the scroll bar. The opening keeps that room free while its card is
   * there (`scrollbar-gutter`), and the test tool draws no bar that would take the room afterwards: the page itself then
   * grows by 15 px on Linux, and lengths in `vw` with it. Neither is a move of the list. The rule is back before anything is drawn.
   */
  const place = (page: Page) => box(page).evaluate((label) => {
    const root = document.documentElement.style;
    const kept = root.getPropertyValue("scrollbar-gutter");
    root.setProperty("scrollbar-gutter", "auto", "important");
    const { x, y, width, height } = label.getBoundingClientRect();
    root.setProperty("scrollbar-gutter", kept);
    return { x, y, width, height };
  });
  /** Waits until the fonts are there and the list no longer moves. */
  async function stands(page: Page) {
    // The header slides in once by itself. Not `document.fonts.ready`: in WebKit it waits for the scripts held back.
    await expect.poll(async () => {
      const first = await place(page);
      await page.waitForTimeout(200);
      const loading = await page.evaluate(() => [...document.fonts].some((font) => font.status === "loading"));
      if (loading) return "fonts are loading";
      return JSON.stringify(await place(page)) === JSON.stringify(first) ? "still" : "moving";
    }, { timeout: 30_000 }).toBe("still"); // the first page of a cold Firefox once took more than 5 s
  }
  async function open(page: Page) {
    const scripts = await holdScripts(page);
    await page.goto(address, { waitUntil: "commit" });
    const list = box(page).locator("select");
    await expect(list).toBeVisible();
    await stands(page);
    return { scripts, list };
  }

  test.describe(`a language chosen before the scripts are there: ${name}`, () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    for (const way of ["mouse", "keyboard", "touch"] as const) {
      test.describe(way, () => {
        test.use({ hasTouch: way === "touch" });
        test(`${way}: no choice is taken before, one choice works afterwards`, async ({ page }) => {
          const { scripts, list } = await open(page);
          const { x, y, width, height } = await place(page);
          if (way === "mouse") await page.mouse.click(x + width / 2, y + height / 2);
          else if (way === "touch") await page.touchscreen.tap(x + width / 2, y + height / 2);
          else await list.focus();
          await expect.soft(list).not.toBeFocused();
          await expect.soft(list).toBeDisabled();
          expect.soft(await list.selectOption("de", { timeout: 1_000 }).then(() => "taken", () => "not taken")).toBe("not taken");
          await expect(list).toHaveValue("tr");

          scripts.release();
          await expect(list).toBeEnabled();
          await expect(list).toHaveValue("tr");
          // The opened list belongs to the system, not to the page: the test makes the choice in it, not the click.
          if (way === "keyboard") {
            await list.focus();
            await expect(list).toBeFocused();
          }
          await list.selectOption("de");
          await expect(page.locator("html")).toHaveAttribute("lang", "de");
          await expect(page).toHaveURL(/\/de(\/|$)/);
        });
      });
    }

    test("it looks the same before and after, nothing moves, and it is spoken as not usable yet", async ({ page, browserName }) => {
      const { scripts, list } = await open(page);
      const look = async () => ({
        place: await place(page),
        style: await box(page).evaluate((label) => [label, ...label.querySelectorAll("span, select")].map((node) => {
          const { color, opacity, borderColor, cursor, visibility } = getComputedStyle(node);
          return { color, opacity, borderColor, cursor, visibility };
        })),
      });
      // WebKit of the test tool takes no picture while scripts are held back.
      const pictures = still && browserName !== "webkit";
      const picture = async () => (await box(page).screenshot({ animations: "disabled" })).toString("base64");
      const before = await look();
      const pictureBefore = pictures ? await picture() : "";
      expect(await box(page).ariaSnapshot()).toContain('combobox "Dil" [disabled]');

      scripts.release();
      await expect(list).toBeEnabled();
      expect(await look()).toEqual(before);
      await stands(page); // a move with a transition has only begun at the first look
      expect(await look()).toEqual(before);
      if (pictures) await expect.poll(async () => (await picture()) === pictureBefore, "same picture").toBe(true);
      expect(await box(page).ariaSnapshot()).toContain('combobox "Dil"');
      expect(await box(page).ariaSnapshot()).not.toContain("[disabled]");
    });

    test("the focus stays where it was, and the list is the next stop once it is usable", async ({ page }) => {
      const { scripts, list } = await open(page);
      // A stop of our own right before the list: which links Tab visits differs between the engines.
      const before = box(page).locator("xpath=..");
      await before.evaluate((node: HTMLElement) => { node.tabIndex = -1; node.focus(); });
      await expect(before).toBeFocused();
      scripts.release();
      await expect(list).toBeEnabled();
      await expect(before).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(list).toBeFocused();
    });

    // Firefox keeps the state of fields over a reload.
    test("loaded again, the list waits for the scripts again", async ({ page }) => {
      const { scripts, list } = await open(page);
      scripts.release();
      await expect(list).toBeEnabled();
      scripts.again();
      await page.reload({ waitUntil: "commit" });
      await expect(list).toBeVisible();
      await expect(list).toBeDisabled();
      await expect(list).toHaveValue("tr");
      scripts.release();
      await expect(list).toBeEnabled();
    });
  });
}
