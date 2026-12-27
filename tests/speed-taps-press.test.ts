// @vitest-environment jsdom
// YL-085: what the two presses of scripts/speed-taps.mjs on the loading home page really meet. The same code as in the tool, with
// jsdom in place of the browser's page; the place of an element and what lies on top of it are given here.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { judgePress, rowOf, SCENARIOS, stayHere } from "../scripts/speed-taps.mjs";

const step = (row: string) => SCENARIOS.find((scenario) => rowOf(scenario) === row)!.steps[0] as unknown as { run: (page: unknown) => Promise<{ on: string }> };
const LINK = "/ first link during loading", MENU = "/ menu during loading";
/** Element that is on top everywhere; by default the one that is asked for. */
let covering: Element | null;
let looks: number;
let beforeTouch: () => void;
/** When the finger came down, if not at the moment the page hears of it. */
let fingerAt: number | undefined;

const page = {
  waitForFunction: async (look: (wanted: string[]) => unknown, wanted: string[]) => {
    looks += 1;
    const place = look(wanted);
    if (!place) throw new Error("timeout");
    return { jsonValue: async () => place };
  },
  touchscreen: { tap: async (x: number, y: number) => {
    beforeTouch();
    await Promise.resolve(); // a MutationObserver speaks after the change
    const press = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(press, "timeStamp", { value: fingerAt ?? performance.now() });
    document.elementFromPoint(x, y)!.dispatchEvent(press);
  } },
  evaluate: async (read: () => unknown) => read(),
};

beforeEach(() => {
  covering = null;
  looks = 0;
  beforeTouch = () => {};
  fingerAt = undefined;
  Object.assign(document, { _reactListeningtest: true });
  for (const kept of ["__speedPress", "__speedTakeover"]) delete (window as unknown as Record<string, unknown>)[kept];
  // Every element a row of its own, 10 px high.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(0, [...document.querySelectorAll("*")].indexOf(this) * 10, 100, 10);
  });
  document.elementFromPoint = (_x, y) => covering ?? document.querySelectorAll("*")[Math.floor(y / 10)] ?? null;
});
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; delete (document as { _reactListeningtest?: boolean })._reactListeningtest; });

const OPENING = `<main><div data-yula-experience="true" data-experience-mounted="false">
  <header><a href="#experience-hero">Yula Lab</a><a href="/lab">Lab</a><details><summary aria-label="Menu"><i></i></summary></details></header>
  <section id="experience-hero"><h1>Title</h1><a href="/consulting">Consulting</a><a href="#experience-portfolio">Works</a></section>
</div></main>`;

it("the first link is the one of the opening's text, not the logo or a link of the header above it", async () => {
  document.body.innerHTML = OPENING;
  expect((await step(LINK).run(page)).on).toBe("A /consulting");
});

it("without the opening it is the first link to another page, not a mark within this one", async () => {
  document.body.innerHTML = '<main><a href="#scene-1">1</a><a href="/projects">Projects</a></main>';
  expect((await step(LINK).run(page)).on).toBe("A /projects");
});

it("the menu button is the opening's own, or the drawer's where there is no opening", async () => {
  document.body.innerHTML = OPENING;
  expect((await step(MENU).run(page)).on).toBe("SUMMARY Menu");
  document.body.innerHTML = '<header><a href="/">Yula Lab</a><button aria-controls="site-mobile-navigation">Open</button></header>';
  expect((await step(MENU).run(page)).on).toBe("BUTTON Open");
});

it("waits while something lies over the control, and until React listens", async () => {
  document.body.innerHTML = OPENING;
  covering = document.querySelector("h1");
  await expect(step(LINK).run(page)).rejects.toThrow("timeout");
  covering = null;
  delete (document as { _reactListeningtest?: boolean })._reactListeningtest;
  await expect(step(LINK).run(page)).rejects.toThrow("timeout");
  expect(looks).toBe(2);
});

it("a press that met something else, or came after the takeover, is void", async () => {
  document.body.innerHTML = OPENING;
  beforeTouch = () => { covering = document.querySelector("h1"); };
  await expect(step(LINK).run(page)).rejects.toThrow("missed its control");
  covering = null;
  beforeTouch = () => { document.querySelector("[data-yula-experience]")!.setAttribute("data-experience-mounted", "true"); };
  await expect(step(LINK).run(page)).rejects.toMatchObject({ message: expect.stringContaining("before the press"), early: false });
  expect(() => judgePress(undefined)).toThrow("never arrived");
});

it("a control that lies under the opening card until React has the opening gives no number, and no second visit", async () => {
  document.body.innerHTML = OPENING;
  document.querySelector("[data-yula-experience]")!.setAttribute("data-experience-mounted", "true");
  const failed = await step(MENU).run(page).then(() => undefined, (error: Error & { early?: boolean }) => error);
  expect(failed?.message).toContain("could not be pressed before React had the opening (SUMMARY Menu)");
  expect(failed?.early).toBeUndefined();
});

it("a finger set down before the takeover and heard after it counts: that wait is the slow case", async () => {
  document.body.innerHTML = OPENING;
  fingerAt = performance.now();
  beforeTouch = () => { document.querySelector("[data-yula-experience]")!.setAttribute("data-experience-mounted", "true"); };
  await expect(step(MENU).run(page)).resolves.toMatchObject({ on: "SUMMARY Menu", hit: true, had: false, taken: false });
});

it("the next document is answered with no content, so that the browser stays and can count the press; nothing else is held", async () => {
  const sent: [string, unknown][] = [];
  let paused: (event: { requestId: string }) => void = () => {};
  await stayHere({
    on: (_event: string, listener: typeof paused) => { paused = listener; },
    send: async (method: string, options: unknown) => { sent.push([method, options]); },
  } as never);
  expect(sent).toEqual([["Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] }]]);
  paused({ requestId: "7" });
  expect(sent[1]).toEqual(["Fetch.fulfillRequest", { requestId: "7", responseCode: 204 }]);
});
