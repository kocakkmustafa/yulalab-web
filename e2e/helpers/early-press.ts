import { expect, type Page } from "@playwright/test";

// YL-085: a press on a link while the home page still loads, on a slowed processor. Used with the 3D opening on
// (experience-early-tap.spec.ts) and off (early-press.spec.ts).

/** `slow`, `held`: React takes the page over between the two halves of the press. */
export type How = "tap" | "click" | "click, slow" | "enter" | "enter, held" | "new tab" | "new tab, slow" | "middle" | "middle, slow";
/** What the page is: the opening with its 3D card; the opening in a browser that has no 3D; no opening. */
export type Kind = "3D" | "opening, no 3D" | "no opening";
export const opensTab = (how: How) => how.startsWith("new tab") || how.startsWith("middle");

/**
 * `made`: clicks the browser made of the press, counted on the window before anyone can stop them. `clicks`: those that went all the way
 * to the page, `scripted` how many of them our own code made (it does so only for the opening). `stopped`: those React stopped at the document, on their way down. It does so with a press on a part it can not take over
 * yet because a script of the page is still missing; the browser follows the link all the same. Stopped on the window (src/lib/early-taps.ts), a click is missing.
 */
type Seen = { early?: boolean; hit?: boolean; made?: number; clicks?: number; stopped?: number; scripted?: number; inFirstView?: boolean };
type Count = "made" | "clicks" | "stopped" | "scripted";
const notes = new WeakMap<Page, Seen>();
/** What the page noted of the press. It tells the test at once: what it only kept itself could be lost when it is left in the same moment. */
export const seen = (page: Page): Seen => notes.get(page) ?? {};

/** React has the link that was pressed. After a click it stopped this must come: it had only not been that far. */
export const hasPressedLink = (page: Page) => page.evaluate(() => Object.keys((window as unknown as { __link: Element }).__link).some((key) => key.startsWith("__reactProps$")));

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
 * With the opening neither is left to chance: React listens, and its work waits until the press is down; and the press comes only once
 * the link rests: in a browser without 3D the page takes the opening card away after the first paint (src/lib/page-without-3d.ts), and
 * the link gets another place. How steady the page is, is not what is asked here.
 * With `scriptMissing` the last script of the page comes only after the press: React listens and does not have the link.
 * Gives back the documents the page asked for.
 */
export async function pressEarly(page: Page, selector: string, how: How, kind: Kind, at = "/", scriptMissing = false): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.exposeBinding("__press", (_source, more: Count | Seen, inFirstView?: boolean) => {
    const now = seen(page);
    if (typeof more !== "string") notes.set(page, { ...more, ...now });
    else notes.set(page, { ...now, [more]: (now[more] ?? 0) + 1, ...(more === "clicks" ? { inFirstView } : {}) });
  });
  await page.addInitScript(({ wanted, kind, at }) => {
    const tell = (window as unknown as { __press: (more: Count | Seen, inFirstView?: boolean) => void }).__press;
    let told = false;
    // React does its work in slices and calls each with a message to itself. From the moment it listens they are kept, in their order,
    // until the press. Only on the page that is pressed: not on the next one, and not on the way back to this one.
    const send = MessagePort.prototype.postMessage;
    let kept: (() => void)[] | undefined = kind !== "no opening" && location.pathname === at ? [] : undefined;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
      const go = () => Reflect.apply(send, this, message);
      const back = () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "back_forward";
      if (kept && Object.keys(document).some((key) => key.startsWith("_reactListening")) && !back()) kept.push(go);
      else go();
    };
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
      const now = kept ?? [];
      kept = undefined;
      for (const go of now) go();
    };
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, first, { capture: true });
    const linkOf = (event: Event) => (event.target instanceof Element ? event.target.closest("a[href]") : null);
    const stop = Event.prototype.stopPropagation;
    Event.prototype.stopPropagation = function () {
      const link = /^(aux)?click$/.test(this.type) ? linkOf(this) : null;
      // At the document, on the way down: that is React. The one listener of ours there that stops a click does so only for its own links (MeasurementChoice).
      if (link && this.isTrusted && this.currentTarget === document && this.eventPhase === Event.CAPTURING_PHASE && !link.matches("[data-measurement-choice]")) tell("stopped");
      stop.call(this);
    };
    for (const type of ["click", "auxclick"]) {
      window.addEventListener(type, (event) => { if (event.isTrusted && linkOf(event)) tell("made"); }, { capture: true });
      document.addEventListener(type, (event) => {
        const link = linkOf(event);
        if (link && !event.isTrusted) tell("scripted");
        if (link) tell("clicks", link.closest("[data-experience-stage='hero'],#experience-hero") !== null);
      });
    }
  }, { wanted: selector, kind, at });
  let documents: string[] = [];
  page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname); });

  // Without the opening React has the page too soon for some presses. Its scripts come when the press begins.
  let begin = () => {};
  let begun = Promise.resolve();
  let last: string | undefined;
  let release = () => {};
  let pressed = Promise.resolve();
  if (kind === "no opening") await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await begun;
    if (scriptMissing && last && route.request().url().endsWith(last)) await pressed;
    await route.continue().catch(() => {});
  });

  const missed: string[] = [];
  for (let visit = 0; visit < 6; visit += 1) {
    documents = [];
    begun = new Promise((resolve) => { begin = resolve; });
    pressed = new Promise((resolve) => { release = resolve; });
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
      if (kind !== "no opening") {
        // The page has answered whether 3D can run here, and the link has stood still since.
        const page = window as unknown as { __yulaCan3d?: boolean; __rests?: { y: number; since: number } };
        if (page.__yulaCan3d === undefined || page.__rests?.y !== y) {
          page.__rests = { y, since: performance.now() };
          return undefined;
        }
        if (performance.now() - page.__rests.since < 100) return undefined;
      }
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
    if (scriptMissing) {
      last = await page.evaluate(async () => {
        if (document.readyState === "loading") await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve));
        // The one that starts React stands at the end of the body; those of the page itself are in the head, after what all pages share.
        return [...document.head.querySelectorAll<HTMLScriptElement>('script[async][src*="/_next/static/"]')].at(-1)!.src.split("/").pop()!;
      });
    }
    begin();
    if (scriptMissing) await page.waitForFunction(() => Object.keys(document).some((key) => key.startsWith("_reactListening")), undefined, { timeout: 30_000 });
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
    release();
    await expect.poll(() => seen(page).hit, { message: "the press arrived", timeout: 30_000 }).toBeDefined();
    if (!seen(page).hit) {
      missed.push("beside the link");
      // Beside the link there may have been another one, and its tab would be counted for the next visit.
      if (opensTab(how)) await otherTabs(page, true);
      continue;
    }
    if (opensTab(how)) await expect.poll(() => otherTabs(page), { timeout: 30_000 }).toBe(1);
    else await expect(page).toHaveURL(to, { timeout: 30_000 });
    if (seen(page).early) return documents;
    missed.push("too late");
    await otherTabs(page, true);
    await expect.poll(() => otherTabs(page)).toBe(0);
  }
  throw new Error(`six visits without a press on the link before React had it: ${missed.join(", ")}`);
}
