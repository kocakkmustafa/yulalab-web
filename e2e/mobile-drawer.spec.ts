import { expect, test, type Locator, type Page } from "@playwright/test";

// QA-MOBILE-3: the phone menu drawer on the flag-off production build. Runs only in the `mobile` project (Pixel 7:
// touch, phone viewport); playwright.config.ts keeps it out of the desktop projects (MOBILE_ONLY_SPEC_FILES).
// No fixed pauses: every step waits for a condition (control enabled, dialog visible, panel settled, URL changed).

const COPY = {
  tr: { prefix: "/tr", menu: "Menü", close: "Kapat", language: "Dil", light: "light" },
  en: { prefix: "", menu: "Menu", close: "Close", language: "Language", light: "light" },
  ar: { prefix: "/ar", menu: "القائمة", close: "إغلاق", language: "اللغة", light: "light" },
} as const;
type Lang = keyof typeof COPY;

test.use({ extraHTTPHeaders: { "Accept-Language": "tr" } });

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    return ["localhost", "127.0.0.1"].includes(host) ? route.continue() : route.abort();
  });
});

function drawerParts(page: Page, lang: Lang) {
  const copy = COPY[lang];
  const menu = page.locator("header button[aria-controls='site-mobile-navigation']");
  const dialog = page.getByRole("dialog", { name: copy.menu, exact: true });
  const panel = page.locator('[data-site-mobile-panel="true"]');
  const closeButton = dialog.getByRole("button", { name: copy.close, exact: true });
  const themeSelect = page.locator("#site-mobile-navigation select").filter({ has: page.locator("option[value='dark']") });
  const languageSelect = dialog.getByRole("combobox", { name: copy.language, exact: true });
  return { menu, dialog, panel, closeButton, themeSelect, languageSelect };
}

// The theme select is disabled until the theme store has run in the browser, which also means the page is hydrated:
// that is the "ready" signal before the first touch (an earlier tap would be lost).
async function load(page: Page, lang: Lang, path = "/contact") {
  await page.goto(`${COPY[lang].prefix}${path}`);
  const { menu, themeSelect } = drawerParts(page, lang);
  await expect(menu).toBeVisible();
  await expect(themeSelect).toBeEnabled();
}

// Closing is finished when the dialog's own `close` event has been handled: Header.tsx calls dialog.close() and then
// reacts to that event (onClose) one task later. A reopen sent before it is undone by it (recorded in the QA-MOBILE-3
// receipt). Waiting for the event is a real condition, not a pause; a person cannot press that fast, a script can.
async function closeDrawer(dialog: Locator, action: () => Promise<void>) {
  const page = dialog.page();
  // The listener must be in place before the action runs, so it is attached first and awaited only afterwards.
  await dialog.evaluate((node) => {
    (window as unknown as { __drawerClosed: Promise<void> }).__drawerClosed = new Promise<void>((resolve) =>
      node.addEventListener("close", () => resolve(), { once: true }),
    );
  });
  await action();
  await page.evaluate(() => (window as unknown as { __drawerClosed: Promise<void> }).__drawerClosed);
  await expect(dialog).not.toBeVisible();
}

// The panel slides in (translate-x); it is settled when it lies fully inside the viewport.
async function expectPanelSettled(page: Page, panel: Locator) {
  const viewportWidth = page.viewportSize()!.width;
  await expect
    .poll(() => panel.evaluate((node) => Math.round(node.getBoundingClientRect().right)))
    .toBeLessThanOrEqual(viewportWidth);
  await expect.poll(() => panel.evaluate((node) => Math.round(node.getBoundingClientRect().left))).toBeGreaterThanOrEqual(0);
  // The menu items fade and slide in one after another (a few hundred ms); measure only when every animation is done.
  await panel.evaluate((node) => Promise.allSettled(node.getAnimations({ subtree: true }).map((animation) => animation.finished)));
}

for (const lang of ["tr", "en"] as const) {
  test.describe(`phone menu drawer (${lang})`, () => {
    test("opens and closes by touch; focus goes in and comes back", async ({ page }) => {
      await load(page, lang);
      const { menu, dialog, closeButton } = drawerParts(page, lang);

      await menu.tap();
      await expect(dialog).toBeVisible();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await expect(closeButton).toBeFocused();
      await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");

      await closeDrawer(dialog, () => closeButton.tap());
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await expect(menu).toBeFocused();
      await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");

      // The dimmed area beside the panel closes it too.
      await menu.tap();
      await expect(dialog).toBeVisible();
      await closeDrawer(dialog, () => page.locator(".mm-overlay").tap({ position: { x: 5, y: 100 } }));
      await expect(menu).toBeFocused();
    });

    test("opens and closes by keyboard; Tab stays inside the drawer", async ({ page }) => {
      await load(page, lang);
      const { menu, dialog, closeButton } = drawerParts(page, lang);

      await menu.focus();
      await expect(menu).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await expect(closeButton).toBeFocused();

      // Shift+Tab from the first control wraps to the last one, Tab from there wraps back: focus never leaves.
      await page.keyboard.press("Shift+Tab");
      // The last control is the call-to-action link at the bottom (the wrap in Header.tsx); not merely "somewhere inside".
      await expect(dialog.locator("a").last()).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(closeButton).toBeFocused();

      await closeDrawer(dialog, () => page.keyboard.press("Escape"));
      await expect(menu).toBeFocused();

      await page.keyboard.press("Space");
      await expect(dialog).toBeVisible();
      await expect(closeButton).toBeFocused();
      await closeDrawer(dialog, () => page.keyboard.press("Enter"));
      await expect(menu).toBeFocused();
    });

    test("the theme control in the drawer works and survives a reload", async ({ page }) => {
      await load(page, lang);
      const { menu, dialog, themeSelect } = drawerParts(page, lang);
      const html = page.locator("html");

      await menu.tap();
      await expect(dialog).toBeVisible();
      await expect(themeSelect).toBeEnabled();
      await themeSelect.selectOption("light");
      await expect(html).toHaveAttribute("data-theme", "light");
      await expect(themeSelect).toHaveValue("light");
      await expect.poll(() => page.evaluate(() => localStorage.getItem("yula.appearance.v1"))).toBe("light");

      await page.reload();
      // Light comes from the saved choice before React runs, then the drawer control shows it.
      await expect(html).toHaveAttribute("data-theme", "light");
      await expect(themeSelect).toBeEnabled();
      await menu.tap();
      await expect(dialog).toBeVisible();
      await expect(themeSelect).toHaveValue("light");

      await themeSelect.selectOption("dark");
      await expect(html).toHaveAttribute("data-theme", "dark");
      await page.reload();
      await expect(html).toHaveAttribute("data-theme", "dark");
      await expect(themeSelect).toBeEnabled();
      await expect(themeSelect).toHaveValue("dark");
    });

    test("the language picker in the drawer changes the language and keeps the page", async ({ page }) => {
      await load(page, lang, "/privacy/motion");
      const { menu, dialog, languageSelect } = drawerParts(page, lang);
      const target: Lang = lang === "tr" ? "en" : "tr";

      await menu.tap();
      await expect(dialog).toBeVisible();
      await languageSelect.selectOption(target);
      // Exact path: a loose pattern would also match the starting address and pass before anything moved.
      await expect.poll(() => new URL(page.url()).pathname).toBe(`${COPY[target].prefix}/privacy/motion`);
      await expect(page.locator("html")).toHaveAttribute("lang", target);
      await expect(page.locator("dialog")).not.toBeVisible();
      await expect(page.getByRole("button", { name: COPY[target].menu, exact: true })).toBeVisible();
    });
  });
}

test.describe("phone menu drawer (ar, right to left)", () => {
  test("opens and closes by touch and keyboard; focus goes in and comes back", async ({ page }) => {
    await load(page, "ar");
    const { menu, dialog, closeButton } = drawerParts(page, "ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

    await menu.tap();
    await expect(dialog).toBeVisible();
    await expect(closeButton).toBeFocused();
    await closeDrawer(dialog, () => closeButton.tap());
    await expect(menu).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(closeButton).toBeFocused();
    await closeDrawer(dialog, () => page.keyboard.press("Escape"));
    await expect(menu).toBeFocused();
  });

  test("layout: side, order, nothing cut off, no sideways scroll", async ({ page }) => {
    await load(page, "ar");
    const { menu, dialog, panel, closeButton } = drawerParts(page, "ar");
    await menu.tap();
    await expect(dialog).toBeVisible();
    await expectPanelSettled(page, panel);

    const layout = await page.evaluate(() => {
      const viewport = document.documentElement.clientWidth;
      const panelNode = document.querySelector<HTMLElement>('[data-site-mobile-panel="true"]')!;
      const box = panelNode.getBoundingClientRect();
      const outside = [...panelNode.querySelectorAll<HTMLElement>("a, button, select, label, p, svg")]
        .map((node) => ({ node, rect: node.getBoundingClientRect() }))
        // sr-only labels are 1px clipped boxes, not visible content
        .filter(({ rect }) => rect.width > 1 && rect.height > 1)
        .filter(({ rect }) => rect.left < box.left - 1 || rect.right > box.right + 1 || rect.left < -1 || rect.right > viewport + 1)
        .map(({ node }) => `${node.tagName.toLowerCase()} ${(node.textContent ?? node.getAttribute("aria-label") ?? "").trim().slice(0, 30)}`);
      const clipped = [...panelNode.querySelectorAll<HTMLElement>("a, button, p")]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => (node.textContent ?? "").trim().slice(0, 30));
      const mark = panelNode.querySelector("svg")!.getBoundingClientRect();
      return {
        viewport,
        pageScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        panelScrollWidth: panelNode.scrollWidth,
        panelClientWidth: panelNode.clientWidth,
        panelLeft: box.left,
        panelRight: box.right,
        markCenter: mark.left + mark.width / 2,
        outside,
        clipped,
      };
    });

    // No sideways scroll, on the page or inside the panel.
    expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.viewport);
    expect(layout.bodyScrollWidth).toBeLessThanOrEqual(layout.viewport);
    expect(layout.panelScrollWidth).toBeLessThanOrEqual(layout.panelClientWidth);
    // Side: the panel is fully visible and flush to the RIGHT screen edge, as in left-to-right (Header.tsx `right-0`, a
    // physical side, not mirrored). A deliberate mirror of the drawer for Arabic must change this line.
    expect(layout.panelLeft).toBeGreaterThanOrEqual(0);
    expect(layout.viewport - layout.panelRight).toBeLessThanOrEqual(1);
    expect(layout.viewport - layout.panelRight).toBeGreaterThanOrEqual(-1);
    // Nothing is cut off: every visible control and text lies inside the panel and the screen, none overflows its box.
    expect(layout.outside).toEqual([]);
    expect(layout.clipped).toEqual([]);

    // Order: in right-to-left the brand mark starts on the right and the close button ends on the left.
    const closeBox = (await closeButton.boundingBox())!;
    expect(layout.markCenter).toBeGreaterThan(closeBox.x + closeBox.width / 2);
    // Reading order of the controls (the row may wrap on a narrow panel): the language picker comes before the theme
    // control, i.e. on an earlier row or, on the same row, further right; and the first one starts at the right edge.
    const language = (await dialog.getByRole("combobox", { name: COPY.ar.language, exact: true }).locator("xpath=..").boundingBox())!;
    const theme = (await drawerParts(page, "ar").themeSelect.locator("xpath=../..").boundingBox())!;
    const sameRow = Math.abs(language.y - theme.y) < language.height / 2;
    expect(sameRow ? language.x > theme.x : language.y < theme.y).toBe(true);
    const panelBox = (await panel.boundingBox())!;
    expect(language.x + language.width).toBeGreaterThan(panelBox.x + panelBox.width / 2);
  });

  test("the theme control in the drawer works and survives a reload", async ({ page }) => {
    await load(page, "ar");
    const { menu, dialog, themeSelect } = drawerParts(page, "ar");
    await menu.tap();
    await expect(dialog).toBeVisible();
    await themeSelect.selectOption("light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(themeSelect).toBeEnabled();
    await menu.tap();
    await expect(dialog).toBeVisible();
    await expect(themeSelect).toHaveValue("light");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  });

  test("the language picker changes the language and keeps the page, in and out of Arabic", async ({ page }) => {
    await load(page, "ar", "/privacy/motion");
    const { menu, dialog, languageSelect } = drawerParts(page, "ar");
    await menu.tap();
    await expect(dialog).toBeVisible();
    await languageSelect.selectOption("en");
    await expect(page).toHaveURL(/:\d+\/privacy\/motion$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.locator("dialog")).not.toBeVisible();

    // And back into Arabic: the direction flips again and the drawer is not cut off.
    const back = drawerParts(page, "en");
    await expect(back.themeSelect).toBeEnabled();
    await back.menu.tap();
    await expect(back.dialog).toBeVisible();
    await back.languageSelect.selectOption("ar");
    await expect(page).toHaveURL(/\/ar\/privacy\/motion$/);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.locator("dialog")).not.toBeVisible();
    const scroll = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: document.documentElement.clientWidth }));
    expect(scroll.page).toBeLessThanOrEqual(scroll.view);
  });
});
