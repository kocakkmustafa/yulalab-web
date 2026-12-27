import { expect, type Page } from "@playwright/test";

// YL-085: a press on a link while the home page still loads, on a slowed processor. Used with the 3D opening on
// (experience-early-tap.spec.ts) and off (early-press.spec.ts).

/** `slow`, `held`: React takes the page over between the two halves of the press. */
export type How = "tap" | "click" | "click, slow" | "enter" | "enter, held" | "new tab" | "new tab, slow" | "middle" | "middle, slow";
/** What the page is: the opening with its 3D card; the opening in a browser that has no 3D; no opening. */
export type Kind = "3D" | "opening, no 3D" | "no opening";
export const opensTab = (how: How) => how.startsWith("new tab") || how.startsWith("middle");

type Seen = { early?: boolean; hit?: boolean; clicks?: number; inFirstView?: boolean };
const notes = new WeakMap<Page, Seen>();
/** What the page noted of the press. It tells the test at once: what it only kept itself could be lost when it is left in the same moment. */
export const seen = (page: Page): Seen => notes.get(page) ?? {};

/** The other tabs of this visitor as the browser counts them: context.pages() now and then misses one that is open. */
export async function otherTabs(page: Page, close = false): Promise<number> {
  const all = await page.context().browser()!.newBrowserCDPSession();
  const own = await page.context().newCDPSession(page);
  try {
    const { targetInfo: here } = await own.send("Target.getTargetInfo");
    const { targetInfos } = await all.send("Target.getTargets");
    const others = targetInfos.filter((tab) => tab.type === "page" && tab.browserContextId === here.browserContextId && tab.targetId !== here.targetId);
    if (close) for (const { targetId } of others) await all.send("Target.closeTarget", { targetId });
    return others.length;
  } finally {
    await Promise.all([all.detach(), own.detach()]);
  }
}

/**
 * Presses the first link of `selector` before React has it, and waits until it has led where it leads. A press that came later,
 * or beside the link because the page still moved, says nothing: then a new visit, as in scripts/speed-taps.mjs.
 * Gives back the documents the page asked for.
 */
export async function pressEarly(page: Page, selector: string, how: How, kind: Kind, at = "/"): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.exposeBinding("__press", (_source, more: "click" | Seen, inFirstView?: boolean) => {
    const now = seen(page);
    if (more !== "click") notes.set(page, { ...more, ...now });
    else notes.set(page, { ...now, clicks: (now.clicks ?? 0) + 1, inFirstView });
  });
  await page.addInitScript(({ wanted, kind }) => {
    const tell = (window as unknown as { __press: (more: "click" | Seen, inFirstView?: boolean) => void }).__press;
    let told = false;
    // The renderer's name decides whether the site shows its 3D; as in experience-first-view.spec.ts.
    const original = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key: number) {
      const value = original.call(this, key);
      return typeof value === "string" && /swiftshader|llvmpipe|software|metal|angle|gpu/i.test(value) ? (kind === "3D" ? "Test GPU" : "SwiftShader") : value;
    };
    const first = (event: Event) => {
      // Of Command and Enter only the second is the press.
      if (!event.isTrusted || told || (event instanceof KeyboardEvent && event.key !== "Enter")) return;
      const link = event.target instanceof Element ? event.target.closest(wanted) : null;
      const waits = kind === "no opening" ? Boolean(link && !Object.keys(link).some((key) => key.startsWith("__reactProps$")))
        : document.querySelector("[data-yula-experience]")?.getAttribute("data-experience-mounted") === "false";
      told = true;
      tell({ early: waits, hit: link !== null });
    };
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, first, { capture: true });
    for (const type of ["click", "auxclick"]) {
      document.addEventListener(type, (event) => {
        const link = (event.target as Element).closest?.("a[href]");
        if (link) tell("click", link.closest("[data-experience-stage='hero'],#experience-hero") !== null);
      });
    }
  }, { wanted: selector, kind });
  let documents: string[] = [];
  page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname); });

  // Without the opening React has the page too soon for some presses. Its scripts come when the press begins.
  let begin = () => {};
  let begun = Promise.resolve();
  if (kind === "no opening") await page.route(/\/_next\/static\/.*\.js/, async (route) => { await begun; await route.continue().catch(() => {}); });

  for (let visit = 0; visit < 6; visit += 1) {
    documents = [];
    begun = new Promise((resolve) => { begin = resolve; });
    await page.goto(at, { waitUntil: "commit" });
    notes.delete(page);
    const place = await page.waitForFunction(({ wanted, kind }) => {
      const link = document.querySelector<HTMLAnchorElement>(wanted);
      // With the opening React answers a press as soon as it listens; without one it need not be there at all.
      if (!link || (kind !== "no opening" && !Object.keys(document).some((key) => key.startsWith("_reactListening")))) return undefined;
      (window as unknown as { __link: Element }).__link = link;
      // Without the opening the first link of the text stands further down; a visitor scrolls to it.
      if (kind === "no opening") link.scrollIntoView({ block: "center", behavior: "instant" });
      const { x, y, width, height } = link.getBoundingClientRect();
      const middle = { x: x + width / 2, y: y + height / 2 };
      return width > 0 && link.contains(document.elementFromPoint(middle.x, middle.y)) ? { ...middle, to: link.href } : undefined;
    }, { wanted: selector, kind }, { polling: 10 });
    const { x, y, to } = (await place.jsonValue())!;
    const takenOver = () => page.waitForFunction((kind) => {
      const { __link: link } = window as unknown as { __link: Element };
      return kind === "3D" ? !link.isConnected : Object.keys(link).some((key) => key.startsWith("__reactProps$"));
    }, kind, { timeout: 30_000 });
    const button = how.startsWith("middle") ? "middle" : "left";
    if (how.startsWith("new tab")) await page.keyboard.down("ControlOrMeta");
    if (how.startsWith("enter")) await page.evaluate(() => (window as unknown as { __link: HTMLElement }).__link.focus());
    else if (how !== "tap") await page.mouse.move(x, y);
    begin();
    if (how === "tap") await page.touchscreen.tap(x, y);
    else if (how.startsWith("enter")) {
      await page.keyboard.down("Enter");
      // No repeats come from here; what they do: tests/early-taps.test.ts.
      if (how === "enter, held") await page.waitForTimeout(400);
      await page.keyboard.up("Enter");
    } else {
      await page.mouse.down({ button });
      if (how.endsWith("slow")) await takenOver();
      await page.mouse.up({ button });
    }
    if (how.startsWith("new tab")) await page.keyboard.up("ControlOrMeta");
    await expect.poll(() => seen(page).hit, { message: "the press arrived", timeout: 30_000 }).toBeDefined();
    if (!seen(page).hit) continue;
    if (opensTab(how)) await expect.poll(() => otherTabs(page), { timeout: 30_000 }).toBe(1);
    else await expect(page).toHaveURL(to, { timeout: 30_000 });
    if (seen(page).early) return documents;
    await otherTabs(page, true);
    await expect.poll(() => otherTabs(page)).toBe(0);
  }
  throw new Error("six visits without a press on the link before React had it");
}
