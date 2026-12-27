import { expect, test, type Page } from "@playwright/test";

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

// What a click does must not depend on when it comes: the link is followed, once, as later. Where the browser has a graphics
// card, React draws the opening anew and the link is the router's; without one (a runner) the plain page stays, and its link
// loads the next document. The renderer's name is replaced for the first kind, as in experience-first-view.spec.ts.
const CONSULTING = "#experience-hero a[href$='/consulting']", WORKS = "#experience-hero a[href$='#experience-portfolio']";
type How = "tap" | "click" | "slow" | "enter" | "enter held" | "new tab" | "new tab, slow" | "middle" | "middle, slow";
const isTab = (how: How) => how.startsWith("new tab") || how.startsWith("middle");

/** Presses the link while the opening still waits for React; one that came later says nothing, then a new visit, as in scripts/speed-taps.mjs. */
async function pressEarly(page: Page, selector: string, how: How, card: boolean): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.addInitScript((renderer) => {
    const original = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key: number) {
      const value = original.call(this, key);
      return typeof value === "string" && /swiftshader|llvmpipe|software|metal|angle|gpu/i.test(value) ? renderer : value;
    };
    // Kept over a new document.
    const note = (event: Event) => {
      if (!event.isTrusted || sessionStorage.getItem("early")) return;
      sessionStorage.setItem("early", String(document.querySelector("[data-yula-experience]")?.getAttribute("data-experience-mounted") === "false"));
    };
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, note, { capture: true });
    for (const type of ["click", "auxclick"]) {
      document.addEventListener(type, (event) => {
        if (!(event.target as Element).closest?.("a[href]")) return;
        if ((event.target as Element).closest("[data-experience-stage='hero'],#experience-hero")) sessionStorage.setItem("in first view", "yes");
        sessionStorage.setItem("clicks", String(Number(sessionStorage.getItem("clicks")) + 1));
      });
    }
  }, card ? "Test GPU" : "SwiftShader");
  let documents: string[] = [];
  page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname); });
  for (let visit = 0; visit < 4; visit += 1) {
    documents = [];
    const tabs = page.context().pages().length;
    await page.goto("/", { waitUntil: "commit" });
    await page.evaluate(() => sessionStorage.clear());
    const place = await page.waitForFunction((wanted) => {
      const link = document.querySelector<HTMLElement>(wanted);
      if (!link || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
      (window as unknown as { __link: Element }).__link = link;
      const { x, y, width, height } = link.getBoundingClientRect();
      return width > 0 ? { x: x + width / 2, y: y + height / 2 } : undefined;
    }, selector, { polling: 10 });
    const { x, y } = (await place.jsonValue())!;
    const redrawn = () => page.waitForFunction(() => {
      const { __link: link } = window as unknown as { __link: Element };
      return !link.isConnected;
    }, undefined, { timeout: 30_000 });
    const button = how.startsWith("middle") ? "middle" : "left";
    if (how.startsWith("new tab")) await page.keyboard.down("ControlOrMeta");
    if (how === "tap") await page.touchscreen.tap(x, y);
    else if (how.startsWith("enter")) {
      await page.evaluate(() => (window as unknown as { __link: HTMLElement }).__link.focus());
      await page.keyboard.down("Enter");
      if (how === "enter held") await page.waitForTimeout(400);
      await page.keyboard.up("Enter");
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      if (how.endsWith("slow")) await redrawn();
      await page.mouse.up({ button });
    }
    if (how.startsWith("new tab")) await page.keyboard.up("ControlOrMeta");
    if (isTab(how)) await expect.poll(() => page.context().pages().length, { timeout: 30_000 }).toBe(tabs + 1);
    else await expect(page).toHaveURL(selector === CONSULTING ? /\/consulting$/ : /#experience-portfolio$/, { timeout: 30_000 });
    // The key that goes with the click is a key press of its own: what counts is where the opening was at the first of them.
    if (await page.evaluate(() => sessionStorage.getItem("early") === "true")) return documents;
  }
  throw new Error("four times React had the opening before the press");
}
const heard = (page: Page) => page.evaluate(() => sessionStorage.getItem("clicks"));

for (const { name, how, card } of [
  { name: "by finger", how: "tap", card: true },
  { name: "by mouse", how: "click", card: true },
  // The opening is drawn anew between the two halves of the click.
  { name: "by a slow mouse button", how: "slow", card: true },
  { name: "with Enter", how: "enter", card: true },
  { name: "with Enter held through the takeover", how: "enter held", card: true },
  { name: "by finger on the plain page", how: "tap", card: false },
  { name: "by mouse on the plain page", how: "click", card: false },
  { name: "with Enter on the plain page", how: "enter", card: false },
] as const) {
  test(`the first link pressed ${name} while the opening loads leads to its page, once`, async ({ page }) => {
    test.setTimeout(150_000);
    const documents = await pressEarly(page, CONSULTING, how, card);
    await expect(page.locator("main h1").first()).toBeVisible();
    expect(await heard(page), "the page heard the click once").toBe("1");
    expect(documents, card ? "the router's way, no new document" : "one new document").toEqual(card ? ["/"] : ["/", "/consulting"]);
  });
}

for (const { name, how, card } of [
  { name: "with the command key", how: "new tab", card: true },
  { name: "with the command key and a slow button", how: "new tab, slow", card: true },
  { name: "with the middle button", how: "middle", card: true },
  { name: "with the middle button, slowly", how: "middle, slow", card: true },
  { name: "with the command key on the plain page", how: "new tab", card: false },
  { name: "with the middle button on the plain page", how: "middle", card: false },
] as const) {
  test(`the first link pressed ${name} while the opening loads opens one new tab, and this page stays`, async ({ page }) => {
    test.setTimeout(150_000);
    const documents = await pressEarly(page, CONSULTING, how, card);
    // A second tab would come with the click that React hears afterwards.
    await expect.poll(() => page.locator("[data-yula-experience]").getAttribute("data-experience-mounted"), { timeout: 30_000 }).toBe("true");
    await page.waitForTimeout(1_000);
    expect(page.context().pages()).toHaveLength(2);
    expect(await heard(page), "the page heard the click once").toBe("1");
    expect([documents, new URL(page.url()).pathname]).toEqual([["/"], "/"]);
  });
}

// The header has a link with the same address, and only the one of the first view is counted (home_primary_cta).
test("the main link pressed while the opening loads is heard by the first view's own link, once", async ({ page }) => {
  test.setTimeout(150_000);
  expect(await pressEarly(page, WORKS, "tap", true)).toEqual(["/"]);
  expect([await heard(page), await page.evaluate(() => sessionStorage.getItem("in first view"))]).toEqual(["1", "yes"]);
});
