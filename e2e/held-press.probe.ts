import { devices, expect, test, type Page } from "@playwright/test";

// The home page with the 3D opening on, narrow window. While it loads, the card shows two links of the server's page. When React
// takes the opening over it draws them anew: same place, other elements. A press that goes down before and comes up after is
// read here. Chromium itself makes a click for a finger in that case, and src/lib/early-taps.ts makes one for a mouse button.
// Where a browser makes none for a finger, nothing does: the last test stands for that browser and fails as long as it is so.
// It is therefore part of no required run: its name ends in .probe.ts, which the site's own config does not take. On request:
//   NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build && pnpm exec playwright test -c e2e/held-press.config.ts

const { viewport, userAgent, deviceScaleFactor } = devices["iPhone 13"];
test.use({ viewport: viewport ?? { width: 390, height: 664 }, userAgent, deviceScaleFactor, hasTouch: true, isMobile: true });

/** Keeps React's work waiting until the press is down, as e2e/helpers/early-press.ts does. */
async function openAndHoldReact(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // The software renderer of a test browser counts as "no 3D"; give it another name.
    const read = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key: number) {
      const value = read.call(this, key);
      return typeof value === "string" && /swiftshader|llvmpipe|software|metal|angle|gpu|apple/i.test(value) ? "Test GPU" : value;
    };
    const send = MessagePort.prototype.postMessage;
    let kept: (() => void)[] | undefined = [];
    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
      const go = () => Reflect.apply(send, this, message);
      if (kept && Object.keys(document).some((key) => key.startsWith("_reactListening"))) kept.push(go);
      else go();
    };
    (window as unknown as { __goOn: () => void }).__goOn = () => {
      const now = kept ?? [];
      kept = undefined;
      for (const go of now) go();
    };
  });
  await page.goto("/", { waitUntil: "commit" });
}

async function place(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const found = await page.waitForFunction((selector) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
    const { x, y, width, height } = element.getBoundingClientRect();
    const middle = { x: x + width / 2, y: y + height / 2 };
    if (!width || !element.contains(document.elementFromPoint(middle.x, middle.y))) return undefined;
    (window as unknown as { __pressed: Element }).__pressed = element;
    return middle;
  }, selector, { polling: 10 });
  return (await found.jsonValue())!;
}

const redrawn = (page: Page) => page.waitForFunction(() =>
  !(window as unknown as { __pressed: Element }).__pressed.isConnected, undefined, { timeout: 30_000 });
const goOn = (page: Page) => page.evaluate(() => (window as unknown as { __goOn: () => void }).__goOn());

const LINKS = [
  { name: "the link to another page", selector: "#experience-hero a[href$='/consulting'], [data-experience-stage='hero'] a[href$='/consulting']", to: /\/consulting$/ },
  { name: "the link down the page", selector: "#experience-hero a[href$='#experience-portfolio'], [data-experience-stage='hero'] a[href$='#experience-portfolio']", to: /#experience-portfolio$/ },
] as const;

for (const by of ["finger", "mouse"] as const) {
  for (const { name, selector, to } of LINKS) {
    test(`a press by ${by} held on ${name} while the opening is drawn anew leads there`, async ({ page, browserName }) => {
      // A finger can be held down only through the debugging protocol of Chromium.
      test.skip(by === "finger" && browserName !== "chromium", "no held finger outside Chromium");
      test.setTimeout(90_000);
      await openAndHoldReact(page);
      const { x, y } = await place(page, selector);
      const cdp = by === "finger" ? await page.context().newCDPSession(page) : undefined;
      if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      else { await page.mouse.move(x, y); await page.mouse.down(); }
      await goOn(page);
      await redrawn(page);
      await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-experience-mounted", "true");
      if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await page.mouse.up();
      await expect(page).toHaveURL(to, { timeout: 10_000 });
    });
  }
}

// The same press as events made by the page: a browser makes no click of those, so what follows is the site's own doing.
for (const by of ["mouse", "touch"] as const) {
  test(`where the browser makes no click of a held ${by === "touch" ? "finger" : "mouse button"}, the site makes one`, async ({ page }) => {
    test.setTimeout(90_000);
    await openAndHoldReact(page);
    await place(page, LINKS[0].selector);
    await page.evaluate((by) => {
      const { __pressed: link } = window as unknown as { __pressed: Element };
      link.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: by }));
    }, by);
    await goOn(page);
    await redrawn(page);
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-experience-mounted", "true");
    await page.evaluate(({ by, selector }) => {
      const link = document.querySelector(selector)!;
      link.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: by }));
      if (by === "mouse") link.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    }, { by, selector: LINKS[0].selector });
    await expect(page).toHaveURL(LINKS[0].to, { timeout: 10_000 });
  });
}
