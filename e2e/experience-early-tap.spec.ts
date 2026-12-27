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

// What a click does must not depend on when it comes: the link is followed, once, with all that hangs on it.
for (const { name, script } of [{ name: "by finger", script: "tap" }, { name: "by mouse", script: "click" },
  // The opening is drawn anew between the two halves of the click.
  { name: "by a slow mouse button", script: "slow" }] as const) {
  test(`the first link pressed ${name} while the opening loads leads to its page, once, without a new document`, async ({ page }) => {
    test.setTimeout(90_000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.addInitScript(() => {
      const w = window as unknown as { __clicks: number; __early?: boolean };
      w.__clicks = 0;
      document.addEventListener("click", (event) => { if ((event.target as Element).closest?.("a[href]")) w.__clicks += 1; });
      window.addEventListener("pointerdown", () => {
        w.__early ??= document.querySelector("[data-yula-experience]")?.getAttribute("data-experience-mounted") === "false";
      }, { capture: true });
    });
    const documents: string[] = [];
    page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url()); });
    await page.goto("/", { waitUntil: "commit" });
    const place = await page.waitForFunction(() => {
      const link = document.querySelector("#experience-hero a[href$='/consulting']");
      if (!link || !Object.keys(document).some((key) => key.startsWith("_reactListening"))) return undefined;
      const { x, y, width, height } = link.getBoundingClientRect();
      return width > 0 ? { x: x + width / 2, y: y + height / 2 } : undefined;
    }, undefined, { polling: 10 });
    const { x, y } = (await place.jsonValue())!;
    if (script === "tap") await page.touchscreen.tap(x, y);
    else if (script === "click") await page.mouse.click(x, y);
    else {
      const pressed = await page.evaluateHandle(() => document.querySelector("#experience-hero a[href$='/consulting']"));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.waitForFunction((link) => !link?.isConnected, pressed);
      await page.mouse.up();
    }
    await expect(page).toHaveURL(/\/consulting$/);
    await expect(page.locator("main h1").first()).toBeVisible();
    const seen = await page.evaluate(() => { const w = window as unknown as { __clicks: number; __early?: boolean }; return [w.__early, w.__clicks]; });
    expect(seen, "pressed before React had the opening, and heard once by the page").toEqual([true, 1]);
    expect(documents, "the page's own way, not a new document").toHaveLength(1);
  });
}
