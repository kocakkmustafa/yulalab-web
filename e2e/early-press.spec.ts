import { expect, test, type Page } from "@playwright/test";
import { hasPressedLink, opensTab, otherTabs, pressEarly, seen } from "./helpers/early-press";

// YL-085: the home page without the 3D opening, pressed while it loads. src/lib/early-taps.ts keeps presses from React only where the
// opening waits; here it is not even started, and nothing that came with it may lose a press or do it twice. With the opening:
// experience-early-tap.spec.ts.
test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true });

const LINK = 'main a[href^="/"]';

for (const { name, how } of [
  { name: "by finger", how: "tap" },
  { name: "by mouse", how: "click" },
  { name: "by a slow mouse button", how: "click, slow" },
  { name: "with Enter", how: "enter" },
  { name: "with Enter held through the takeover", how: "enter, held" },
  { name: "with the command key", how: "new tab" },
  { name: "with the command key and a slow button", how: "new tab, slow" },
  { name: "with the middle button", how: "middle" },
  { name: "with the middle button, slowly", how: "middle, slow" },
] as const) {
  test(`opening off: the first link pressed ${name} while the page loads ${opensTab(how) ? "opens one new tab, and this page stays" : "leads to its page, once"}`, async ({ page }) => {
    test.setTimeout(150_000);
    const documents = await pressEarly(page, LINK, how, "no opening");
    await expect(page.locator("main h1").first()).toBeVisible();
    // What is counted is counted after React has the link: a press done once more would be done by then.
    if (opensTab(how)) {
      await expect.poll(() => hasPressedLink(page), { message: "React has the link in the end", timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(1_000);
    }
    expect(await otherTabs(page)).toBe(opensTab(how) ? 1 : 0);
    if (opensTab(how)) {
      expect(documents).toEqual(["/"]);
      expect(seen(page).made, "the browser made one click of the press").toBe(1);
      expect((seen(page).clicks ?? 0) + (seen(page).stopped ?? 0), "the page heard the click once, or React stopped it because a script was still missing").toBe(1);
      expect(seen(page).scripted, "a click made by our own code").toBeUndefined();
      return;
    }
    // The browser goes at once, and the page may be gone before it could tell of the click. More than one it would have told.
    expect(seen(page).clicks ?? 1, "clicks").toBe(1);
    expect(seen(page).made ?? 1, "clicks the browser made").toBe(1);
    expect(documents.length, "documents: this page, and the next one at most once").toBeLessThanOrEqual(2);
  });
}

/** Opens the home page with its last early script held back, so that React cannot finish; returns what lets it go. */
async function holdBackLastScript(page: Page): Promise<() => void> {
  await page.goto("/");
  const last = await page.evaluate(() => [...document.head.querySelectorAll<HTMLScriptElement>('script[async][src*="/_next/static/"]')].at(-1)!.src.split("/").pop()!);
  let release = () => {};
  const pressed = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    if (route.request().url().endsWith(last)) await pressed;
    await route.continue().catch(() => {});
  });
  await page.goto("/", { waitUntil: "commit" });
  return release;
}

// A slow line: React listens, but a script of the page is still on its way, and it stops the click at the document. What the visitor asked
// for happens all the same, once.
for (const { name, how } of [{ name: "with the middle button", how: "middle" }, { name: "with the command key", how: "new tab" }] as const) {
  test(`opening off: the first link pressed ${name} while a script of the page is still missing opens one new tab, and this page stays`, async ({ page }) => {
    test.setTimeout(150_000);
    const documents = await pressEarly(page, LINK, how, "no opening", "/", true);
    await expect.poll(() => hasPressedLink(page), { message: "React has the link once the script is there", timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(1_000);
    expect(documents).toEqual(["/"]);
    expect(await otherTabs(page)).toBe(1);
    expect(seen(page)).toMatchObject({ made: 1, stopped: 1 });
    expect(seen(page).clicks, "heard by the page as well").toBeUndefined();
    expect(new URL(page.url()).pathname).toBe("/");
  });
}

for (const { name, how } of [{ name: "by finger", how: "tap" }, { name: "by mouse", how: "click" }, { name: "with Enter", how: "enter" }] as const) {
  test(`opening off: the menu pressed ${name} as soon as React listens opens, and stays open`, async ({ page }) => {
    test.setTimeout(90_000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.goto("/", { waitUntil: "commit" });
    const place = await page.waitForFunction(() => {
      const button = document.querySelector<HTMLElement>("header button[aria-controls='site-mobile-navigation']");
      if (!button || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
      const { x, y, width, height } = button.getBoundingClientRect();
      return width > 0 ? { x: x + width / 2, y: y + height / 2 } : undefined;
    }, undefined, { polling: 10 });
    const { x, y } = (await place.jsonValue())!;
    if (how === "tap") await page.touchscreen.tap(x, y);
    else if (how === "click") await page.mouse.click(x, y);
    else {
      await page.locator("header button[aria-controls='site-mobile-navigation']").focus();
      await page.keyboard.press("Enter");
    }
    await expect(page.locator("#site-mobile-navigation")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
    await expect(page.locator("#site-mobile-navigation")).toBeVisible();
  });
}

// A slow line: React listens, but a script of the page is still on its way, and the menu button is pressed. One press must open the menu.
for (const { name, how } of [{ name: "by finger", how: "tap" }, { name: "by mouse", how: "click" }, { name: "with Enter", how: "enter" }] as const) {
  test(`opening off: the menu pressed ${name} while a script of the page is still missing opens, and stays open`, async ({ page }) => {
    test.setTimeout(90_000);
    const button = page.locator("header button[aria-controls='site-mobile-navigation']");
    const release = await holdBackLastScript(page);
    await page.waitForFunction(() => Boolean(document.querySelector("header button[aria-controls='site-mobile-navigation']")) && Object.keys(document).some((key) => key.startsWith("_reactListening")), undefined, { polling: 10 });
    if (how === "tap") await button.tap({ noWaitAfter: true });
    else if (how === "click") await button.click({ noWaitAfter: true });
    else await button.press("Enter", { noWaitAfter: true });
    release();
    await expect(page.locator("#site-mobile-navigation")).toBeVisible();
    await page.waitForTimeout(1_000);
    await expect(page.locator("#site-mobile-navigation")).toBeVisible();
  });
}

// The drawer is opened by src/lib/early-menu.ts until the header says it is ready; whatever is done with it next, React
// carries on from there, and nothing is done twice.
const BUTTON = "header button[data-menu-button]";
const DRAWER = "#site-mobile-navigation";

for (const { name, after } of [
  { name: "closed with its button", after: "close" },
  { name: "closed with Escape", after: "escape" },
  { name: "closed by a press beside it", after: "beside" },
  { name: "left by one of its links", after: "link" },
] as const) {
  test(`opening off: the menu opened before the header is ready can be ${name}`, async ({ page }) => {
    test.setTimeout(90_000);
    // Heard before the site's own listeners: was the header ready when the finger went down?
    await page.addInitScript((selector) => {
      addEventListener("pointerdown", () => {
        (window as unknown as { __early?: boolean }).__early ??= !document.querySelector(`${selector}[data-menu-ready]`);
      }, true);
    }, BUTTON);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.goto("/", { waitUntil: "commit" });
    const place = await page.waitForFunction((selector) => {
      const button = document.querySelector<HTMLElement>(selector);
      if (!button || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
      const { x, y, width, height } = button.getBoundingClientRect();
      return width > 0 ? { x: x + width / 2, y: y + height / 2 } : undefined;
    }, BUTTON, { polling: 10 });
    const { x, y } = (await place.jsonValue())!;
    await page.touchscreen.tap(x, y);
    const drawer = page.locator(`${DRAWER}[open]`);
    await expect(drawer).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { __early?: boolean }).__early), "the press came before the header was ready").toBe(true);
    if (after === "close") await drawer.locator(".mm-close").tap();
    else if (after === "escape") await page.keyboard.press("Escape");
    else if (after === "beside") await page.touchscreen.tap(10, y + 200);
    else await drawer.locator('nav a[href="/projects"]').first().tap();
    if (after === "link") await page.waitForURL("**/projects", { timeout: 30_000 });
    await expect(page.locator(DRAWER)).toBeHidden({ timeout: 30_000 });
    await expect(page.locator(BUTTON)).toHaveAttribute("data-menu-ready", "");
    await expect(page.locator(BUTTON)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
    // And it opens again, the usual way.
    await page.locator(BUTTON).tap();
    await expect(drawer).toBeVisible();
    await expect(page.locator(BUTTON)).toHaveAttribute("aria-expanded", "true");
  });
}

// The same with React's work kept waiting (as in e2e/helpers/early-press.ts), so the header is certainly not ready, though every script
// is there and an event React hears would make it take the page over at once: each way of closing works, and stays.
for (const how of ["its button", "Escape", "a press beside it"] as const) {
  test(`opening off: the menu opened while React's work waits is closed by ${how}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => {
      const send = MessagePort.prototype.postMessage;
      let kept: (() => void)[] | undefined = [];
      MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
        const go = () => Reflect.apply(send, this, message);
        if (kept && Object.keys(document).some((key) => key.startsWith("_reactListening"))) kept.push(go);
        else go();
      };
      (window as unknown as { __letGo: () => void }).__letGo = () => { const now = kept ?? []; kept = undefined; for (const go of now) go(); };
    });
    await page.goto("/", { waitUntil: "commit" });
    await page.waitForFunction((selector) => Boolean(document.querySelector(selector)) && document.readyState === "complete"
      && Object.keys(document).some((key) => key.startsWith("_reactListening")), BUTTON, { polling: 10 });
    await page.locator(BUTTON).tap({ noWaitAfter: true });
    const drawer = page.locator(`${DRAWER}[open]`);
    await expect(drawer).toBeVisible();
    await expect(page.locator(BUTTON), "the header is not ready yet").not.toHaveAttribute("data-menu-ready", "");
    if (how === "its button") await drawer.locator(".mm-close").tap({ noWaitAfter: true });
    else if (how === "Escape") await page.keyboard.press("Escape");
    else await page.touchscreen.tap(10, 400);
    await expect(page.locator(DRAWER)).toBeHidden();
    await page.evaluate(() => (window as unknown as { __letGo: () => void }).__letGo());
    await expect(page.locator(BUTTON)).toHaveAttribute("data-menu-ready", "");
    await expect(page.locator(DRAWER)).toBeHidden();
    await expect(page.locator(BUTTON)).toHaveAttribute("aria-expanded", "false");
    await page.locator(BUTTON).tap();
    await expect(drawer).toBeVisible();
  });
}

// A phone's back gesture asks the dialog to close (here: requestClose). The header becomes ready in a few pieces of React's work, and
// React can have the drawer before that: one visit for each piece, the request made after it.
test("opening off: a close request closes the menu at every step before the header is ready", async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const send = MessagePort.prototype.postMessage;
    let kept: (() => void)[] = [];
    let free = false;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
      const go = () => Reflect.apply(send, this, message);
      if (!free && Object.keys(document).some((key) => key.startsWith("_reactListening"))) kept.push(go);
      else go();
    };
    Object.assign(window, {
      __next: () => kept.shift()?.(),
      __letGo: () => { free = true; for (const go of kept.splice(0)) go(); },
    });
  });
  const button = page.locator(BUTTON);
  const next = () => page.evaluate(() => (window as unknown as { __next: () => void }).__next());
  let reactHadDrawer = false;
  let ready = false;
  for (let pieces = 0; !ready; pieces += 1) {
    expect(pieces, "the header gets ready").toBeLessThan(40);
    await page.goto("/", { waitUntil: "commit" });
    await page.waitForFunction((selector) => Boolean(document.querySelector(selector)) && document.readyState === "complete"
      && Object.keys(document).some((key) => key.startsWith("_reactListening")), BUTTON, { polling: 10 });
    await button.tap({ noWaitAfter: true });
    await expect(page.locator(`${DRAWER}[open]`)).toBeVisible();
    for (let piece = 0; piece < pieces; piece += 1) {
      await next();
      await page.waitForTimeout(50);
    }
    ready = (await button.getAttribute("data-menu-ready")) !== null;
    if (ready) break;
    reactHadDrawer ||= await page.evaluate((selector) => Object.keys(document.querySelector(selector)!).some((key) => key.startsWith("__reactProps$")), DRAWER);
    await page.evaluate((selector) => (document.querySelector(selector) as HTMLDialogElement & { requestClose: () => void }).requestClose(), DRAWER);
    await expect(page.locator(DRAWER), `closed after ${pieces} pieces`).toBeHidden({ timeout: 2_000 });
    await page.evaluate(() => (window as unknown as { __letGo: () => void }).__letGo());
    await expect(button).toHaveAttribute("data-menu-ready", "");
    await expect(page.locator(DRAWER), `stays closed after ${pieces} pieces`).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
  }
  expect(reactHadDrawer, "a request came while React had the drawer and the header was not ready").toBe(true);
});
