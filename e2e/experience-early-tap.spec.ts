import { expect, test, type Page } from "@playwright/test";
import { otherTabs, pressEarly, seen } from "./helpers/early-press";

// YL-085: a tap on the title while the home page with the 3D opening loads. React used to take over the whole opening inside that
// tap, in one piece (240 to 304 ms in the speed run, limit 200). No clock here, a busy machine would decide: the page presses
// again and again until the opening is taken over, and what is read is whether that ever happened INSIDE a press.

test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true });

type Seen = { presses: number; inside: boolean; done: boolean };

for (const { name, target, inside } of [
  { name: "on the title is answered without taking over the page", target: "main h1", inside: false },
  { name: "on a link of the opening is answered without taking over the page", target: "[data-yula-experience] #experience-hero a", inside: false },
  { name: "on the menu of the opening is answered without taking over the page", target: "[data-yula-experience] header summary", inside: false },
  // The other way round, so that the others cannot pass by chance: a button still gets React at once.
  { name: "on a button of the opening still makes React answer at once", target: "[data-yula-experience] header button", inside: true },
] as const) {
  test(`a press while the opening loads, ${name}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.route("**/*", (route) =>
      ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    await page.addInitScript((selector) => {
      const seen: Seen = { presses: 0, inside: false, done: false };
      (window as unknown as { __seen: Seen }).__seen = seen;
      const { port1, port2 } = new MessageChannel();
      const mounted = () => document.querySelector("[data-yula-experience]")?.getAttribute("data-experience-mounted") === "true";
      port1.onmessage = () => {
        const element = document.querySelector(selector);
        if (mounted()) { seen.done = true; return; }
        // React marks the document once it listens there; an earlier press goes nowhere.
        if (element && Object.keys(document).some((key) => key.startsWith("_reactListening"))) {
          seen.presses += 1;
          // A tap, a swipe and a long press begin alike and end in one of these.
          for (const type of ["pointerdown", "pointerup", "pointercancel"]) element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch" }));
          for (const type of ["mousedown", "mouseup", "contextmenu"]) element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
          if (mounted()) seen.inside = true;
        }
        setTimeout(() => port2.postMessage(0), 0);
      };
      port2.postMessage(0);
    }, target);
    await page.goto("/", { waitUntil: "load" });
    const seen = () => page.evaluate(() => (window as unknown as { __seen: Seen }).__seen);
    await expect.poll(async () => (await seen()).done, { message: "the opening is taken over", timeout: 30_000 }).toBe(true);
    const { presses, inside: took } = await seen();
    expect(presses, "there was a press between React's start and the takeover").toBeGreaterThan(0);
    expect(took, "the opening was taken over inside a press").toBe(inside);
  });
}

// A press leads where the link leads, once, whenever it comes. With the 3D React draws the opening anew, in a browser without 3D (a
// runner) the text stays. The browser loads the next page itself, where the router would wait for the starting scene; only a mouse
// button let go after the takeover is a click like any later one, so there it is the router's.
const CONSULTING = "#experience-hero a[href$='/consulting'],[data-experience-stage='hero'] a[href$='/consulting']";
const WORKS = "#experience-hero a[href$='#experience-portfolio'],[data-experience-stage='hero'] a[href$='#experience-portfolio']";

for (const { name, how, kind } of [
  { name: "by finger", how: "tap", kind: "3D" },
  { name: "by mouse", how: "click", kind: "3D" },
  // The opening is drawn anew between the two halves of the click.
  { name: "by a slow mouse button", how: "click, slow", kind: "3D" },
  { name: "with Enter", how: "enter", kind: "3D" },
  { name: "with Enter held through the takeover", how: "enter, held", kind: "3D" },
  { name: "by finger", how: "tap", kind: "opening, no 3D" },
  { name: "by mouse", how: "click", kind: "opening, no 3D" },
  { name: "by a slow mouse button", how: "click, slow", kind: "opening, no 3D" },
  { name: "with Enter", how: "enter", kind: "opening, no 3D" },
] as const) {
  test(`opening on, ${kind === "3D" ? "3D" : "no 3D in this browser"}: the first link pressed ${name} while it loads leads to its page, once`, async ({ page }) => {
    test.setTimeout(150_000);
    const documents = await pressEarly(page, CONSULTING, how, kind);
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect.poll(() => seen(page).clicks, { message: "the page heard the click once" }).toBe(1);
    const router = kind === "3D" && how === "click, slow";
    expect(documents, router ? "the router's way, no new document" : "one new document").toEqual(router ? ["/"] : ["/", "/consulting"]);
  });
}

for (const { name, how, kind } of [
  { name: "with the command key", how: "new tab", kind: "3D" },
  { name: "with the command key and a slow button", how: "new tab, slow", kind: "3D" },
  { name: "with the middle button", how: "middle", kind: "3D" },
  { name: "with the middle button, slowly", how: "middle, slow", kind: "3D" },
  { name: "with the command key", how: "new tab", kind: "opening, no 3D" },
  { name: "with the middle button", how: "middle", kind: "opening, no 3D" },
] as const) {
  test(`opening on, ${kind === "3D" ? "3D" : "no 3D in this browser"}: the first link pressed ${name} while it loads opens one new tab, and this page stays`, async ({ page }) => {
    test.setTimeout(150_000);
    const documents = await pressEarly(page, CONSULTING, how, kind);
    // A second tab would come with the click that React hears afterwards.
    await expect.poll(() => page.locator("[data-yula-experience]").getAttribute("data-experience-mounted"), { timeout: 30_000 }).toBe("true");
    await page.waitForTimeout(1_000);
    expect(await otherTabs(page)).toBe(1);
    await expect.poll(() => seen(page).clicks, { message: "the page heard the click once" }).toBe(1);
    expect([documents, new URL(page.url()).pathname]).toEqual([["/"], "/"]);
  });
}

// The header has a link with the same address, and only the one of the first view is counted (home_primary_cta).
test("the main link pressed while the opening loads is heard by the first view's own link, once", async ({ page }) => {
  test.setTimeout(150_000);
  expect(await pressEarly(page, WORKS, "tap", "3D")).toEqual(["/"]);
  expect(seen(page)).toMatchObject({ clicks: 1, inFirstView: true });
});

for (const kind of ["3D", "opening, no 3D"] as const) {
  test(`opening on, ${kind === "3D" ? "3D" : "no 3D in this browser"}: after an early press language and appearance are kept, and the way back leads to a home page that works`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.addInitScript(() => { if (!localStorage.getItem("yula.appearance.v1")) localStorage.setItem("yula.appearance.v1", "light"); });
    await pressEarly(page, CONSULTING, "tap", kind, "/tr");
    await expect(page).toHaveURL(/\/tr\/consulting$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "tr");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.goBack({ waitUntil: "commit" });
    await expect(page).toHaveURL(/\/tr$/);
    await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-experience-mounted", "true", { timeout: 30_000 });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.locator(CONSULTING).first().click({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/tr\/consulting$/, { timeout: 30_000 });
  });
}

// A first press held while the opening is drawn anew. The link under the finger is then another element. Some browsers make no
// click of such a press: events made by the page stand for them, as a browser makes no click of those either.
const HELD = "#experience-hero a[href$='/consulting'], [data-experience-stage='hero'] a[href$='/consulting']";

/** Puts React's work on hold, waits for the link, and returns its middle. */
async function holdReact(page: Page): Promise<{ x: number; y: number }> {
  await page.addInitScript(() => {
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
    (window as unknown as { __goOn: () => void }).__goOn = () => { const now = kept ?? []; kept = undefined; for (const go of now) go(); };
  });
  await page.goto("/", { waitUntil: "commit" });
  const found = await page.waitForFunction((selector) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
    const { x, y, width, height } = element.getBoundingClientRect();
    const middle = { x: x + width / 2, y: y + height / 2 };
    if (!width || !element.contains(document.elementFromPoint(middle.x, middle.y))) return undefined;
    (window as unknown as { __pressed: Element }).__pressed = element;
    return middle;
  }, HELD, { polling: 10 });
  return (await found.jsonValue())!;
}

/** Lets React draw the opening anew, and counts from then on the clicks the page hears. */
async function drawAnew(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __goOn: () => void }).__goOn());
  await page.waitForFunction(() => !(window as unknown as { __pressed: Element }).__pressed.isConnected, undefined, { timeout: 30_000 });
  await expect(page.locator("[data-yula-experience]")).toHaveAttribute("data-experience-mounted", "true");
  await page.evaluate(() => {
    const heard = window as unknown as { __clicks: number };
    heard.__clicks = 0;
    document.body.addEventListener("click", () => { heard.__clicks += 1; });
  });
}

const clicks = (page: Page) => page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);

for (const { name, end, moved, leads } of [
  { name: "leads to its page, once", end: "pointerup", moved: 0, leads: true },
  { name: "and moved on, as a swipe is, leads nowhere", end: "pointerup", moved: 80, leads: false },
  { name: "that the browser takes for a scroll leads nowhere", end: "pointercancel", moved: 0, leads: false },
] as const) {
  test(`opening on: a held finger without a click of the browser's ${name}`, async ({ page }) => {
    test.setTimeout(150_000);
    const { x, y } = await holdReact(page);
    await page.evaluate(({ x, y }) => {
      (window as unknown as { __pressed: Element }).__pressed.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch", clientX: x, clientY: y }));
    }, { x, y });
    await drawAnew(page);
    await page.evaluate(({ selector, end, x, y }) => {
      document.querySelector(selector)!.dispatchEvent(
        new PointerEvent(end, { bubbles: true, cancelable: true, pointerType: "touch", clientX: x, clientY: y }));
    }, { selector: HELD, end, x, y: y + moved });
    if (leads) await expect(page).toHaveURL(/\/consulting$/, { timeout: 10_000 });
    await page.waitForTimeout(1_000);
    expect(await clicks(page)).toBe(leads ? 1 : 0);
    expect(new URL(page.url()).pathname).toBe(leads ? "/consulting" : "/");
  });
}

// Chromium makes its own click of a held finger: the site must not add one. A finger that scrolls is no press.
for (const { name, moved } of [{ name: "is one press, not two", moved: 0 }, { name: "that scrolls the page is no press", moved: 200 }] as const) {
  test(`opening on: a real finger held while the opening is drawn anew ${name}`, async ({ page }) => {
    test.setTimeout(150_000);
    const { x, y } = await holdReact(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await drawAnew(page);
    for (let step = 20; step <= moved; step += 20) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    if (!moved) await expect(page).toHaveURL(/\/consulting$/, { timeout: 10_000 });
    await page.waitForTimeout(1_000);
    expect(await clicks(page)).toBe(moved ? 0 : 1);
    expect(new URL(page.url()).pathname).toBe(moved ? "/" : "/consulting");
  });
}
