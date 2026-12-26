// @vitest-environment jsdom
// YL-085: a press on plain text while the opening loads does not reach React; everything else does. In a real browser,
// with React's own listeners: e2e/experience-early-tap.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdEarlyTaps } from "@/lib/early-taps";

const PRESSES = ["pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "touchstart", "touchend", "touchcancel", "click", "auxclick", "dblclick",
  "contextmenu", "dragstart", "dragend"];
const heard = vi.fn((event: Event) => event.type);
const opening = () => document.querySelector<HTMLElement>("[data-yula-experience]")!;
const press = (selector: string, type = "pointerdown") => {
  heard.mockClear();
  document.querySelector(selector)!.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  return heard.mock.calls.length;
};

beforeEach(() => {
  document.body.innerHTML = `<header><a href="/lab"><span id="in-link">Lab</span></a></header>
    <div data-yula-experience="true" data-experience-mounted="false" tabindex="-1">
      <h1>Title</h1><p>Text</p><button><i id="in-button"></i></button><details><summary>Menu</summary></details>
      <label>Name</label><input><select></select><textarea></textarea><div role="button" id="role"></div><div tabindex="0" id="stop"></div>
    </div>`;
  // Where React listens.
  for (const type of PRESSES) document.addEventListener(type, heard, true);
});
afterEach(() => {
  // The end of the wait takes the listeners of the window away with the next press.
  opening().dataset.experienceMounted = "true";
  press("h1");
  for (const type of PRESSES) document.removeEventListener(type, heard, true);
});

describe("a press while the opening loads", () => {
  it("on a title or a text does not reach the document", () => {
    expect(press("h1")).toBe(1);
    holdEarlyTaps();
    for (const type of PRESSES) expect([type, press("h1", type), press("p", type)]).toEqual([type, 0, 0]);
  });

  it("on a control, or on something inside one, reaches it as before", () => {
    holdEarlyTaps();
    for (const control of ["#in-link", "#in-button", "summary", "label", "input", "select", "textarea", "#role", "#stop"]) {
      expect([control, press(control)]).toEqual([control, 1]);
    }
  });

  it("outside the opening reaches it as before, also beside a control", () => {
    holdEarlyTaps();
    expect([press("header"), press("body")]).toEqual([1, 1]);
  });

  it("on the title reaches it while the header's menu is open, which closes with it", () => {
    document.querySelector("header")!.insertAdjacentHTML("beforeend", '<button data-site-doors-trigger="true" aria-expanded="true"></button>');
    holdEarlyTaps();
    expect(press("h1")).toBe(1);
    document.querySelector("[data-site-doors-trigger]")!.setAttribute("aria-expanded", "false");
    expect(press("h1")).toBe(0);
  });

  it("that began before the takeover and ends after it is let go, not kept half", () => {
    holdEarlyTaps();
    expect(press("h1", "pointerdown")).toBe(0);
    opening().dataset.experienceMounted = "true";
    expect(["pointerup", "click"].map((type) => press("h1", type))).toEqual([1, 1]);
  });

  it("still reaches what listens on the window itself, such as the wait for the first input", () => {
    holdEarlyTaps();
    const first = vi.fn();
    window.addEventListener("pointerdown", first, { capture: true, once: true });
    press("h1");
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("keeps the browser's own answer", () => {
    holdEarlyTaps();
    const event = new Event("mousedown", { bubbles: true, cancelable: true });
    document.querySelector("h1")!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("ends as soon as React has the opening, for good", () => {
    holdEarlyTaps();
    expect(press("h1")).toBe(0);
    opening().dataset.experienceMounted = "true";
    expect(press("h1")).toBe(1);
    opening().dataset.experienceMounted = "false";
    expect(press("h1")).toBe(1);
  });

  it("ends when the opening is no longer in the page", () => {
    holdEarlyTaps();
    const gone = opening();
    gone.remove();
    expect(press("#in-link")).toBe(1);
    document.body.append(gone);
    expect(press("h1")).toBe(1);
  });

  it("begins before the opening is in the page, while the page is still being read", () => {
    const state = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const late = opening();
    late.remove();
    holdEarlyTaps();
    expect(press("#in-link")).toBe(1);
    document.body.append(late);
    expect(press("h1")).toBe(0);
    state.mockRestore();
  });

  it("does not begin on a page React already has, or on one without the opening", () => {
    opening().dataset.experienceMounted = "true";
    holdEarlyTaps();
    opening().dataset.experienceMounted = "false";
    expect(press("h1")).toBe(1);
    const gone = opening();
    gone.remove();
    holdEarlyTaps();
    document.body.append(gone);
    expect(press("h1")).toBe(1);
  });
});
