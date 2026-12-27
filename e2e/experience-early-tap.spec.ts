import { expect, test } from "@playwright/test";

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
const CONSULTING = "#experience-hero a[href$='/consulting']";
for (const { name, press, card } of [
  { name: "by finger", press: "tap", card: true },
  { name: "by mouse", press: "click", card: true },
  // The opening is drawn anew between the two halves of the click.
  { name: "by a slow mouse button", press: "slow", card: true },
  { name: "by finger on the plain page", press: "tap", card: false },
  { name: "by mouse on the plain page", press: "click", card: false },
] as const) {
  test(`the first link pressed ${name} while the opening loads leads to its page, once`, async ({ page }) => {
    test.setTimeout(150_000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.addInitScript((renderer) => {
      const original = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (key: number) {
        const value = original.call(this, key);
        return typeof value === "string" && /swiftshader|llvmpipe|software|metal|angle|gpu/i.test(value) ? renderer : value;
      };
      // Kept over a new document.
      window.addEventListener("pointerdown", () => {
        const waits = document.querySelector("[data-yula-experience]")?.getAttribute("data-experience-mounted") === "false";
        sessionStorage.setItem("early", String(waits));
      }, { capture: true, once: true });
      document.addEventListener("click", (event) => {
        if ((event.target as Element).closest?.("a[href]")) sessionStorage.setItem("clicks", String(Number(sessionStorage.getItem("clicks")) + 1));
      });
    }, card ? "Test GPU" : "SwiftShader");
    let documents: string[] = [];
    page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname); });

    // A press that came after the takeover says nothing about an early one: a new visit, as in scripts/speed-taps.mjs.
    let early = false;
    for (let visit = 0; visit < 4 && !early; visit += 1) {
      documents = [];
      await page.goto("/", { waitUntil: "commit" });
      await page.evaluate(() => sessionStorage.clear());
      const place = await page.waitForFunction((selector) => {
        const link = document.querySelector(selector);
        if (!link || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
        (window as unknown as { __link: Element }).__link = link;
        const { x, y, width, height } = link.getBoundingClientRect();
        return width > 0 ? { x: x + width / 2, y: y + height / 2 } : undefined;
      }, CONSULTING, { polling: 10 });
      const { x, y } = (await place.jsonValue())!;
      if (press === "tap") await page.touchscreen.tap(x, y);
      else if (press === "click") await page.mouse.click(x, y);
      else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.waitForFunction(() => !(window as unknown as { __link: Element }).__link.isConnected, undefined, { timeout: 30_000 });
        await page.mouse.up();
      }
      await expect(page).toHaveURL(/\/consulting$/, { timeout: 30_000 });
      early = await page.evaluate(() => sessionStorage.getItem("early") === "true");
    }
    expect(early, "pressed before React had the opening").toBe(true);
    await expect(page.locator("main h1").first()).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("clicks")), "the page heard the click once").toBe("1");
    expect(documents, card ? "the router's way, no new document" : "one new document").toEqual(card ? ["/"] : ["/", "/consulting"]);
  });
}
