// @vitest-environment jsdom
// YL-085: a press the browser answers alone (text, link, menu) does not reach React while the opening loads, the click of a
// link reaches it after the next frame, once; everything else reaches it at once. In a real browser,
// with React's own listeners: e2e/experience-early-tap.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdEarlyTaps } from "@/lib/early-taps";

const PRESSES = ["pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "touchstart", "touchend", "touchcancel", "click", "auxclick", "dblclick",
  "contextmenu", "dragstart", "dragend"];
const KEYS = ["keydown", "keypress"];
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
      <h1>Title</h1><p>Text</p><a id="link" href="#works"><b id="in-own-link">Works</b></a><a id="elsewhere" href="/x" target="_blank">Store</a><a id="mail" href="mailto:x@example.com">Mail</a><button><i id="in-button"></i></button><details><summary>Menu</summary></details>
      <label>Name</label><input><select></select><textarea></textarea><div role="button" id="role"></div><div tabindex="0" id="stop"></div>
    </div>`;
  // Where React listens.
  for (const type of [...PRESSES, ...KEYS]) document.addEventListener(type, heard, true);
});
afterEach(() => {
  // The end of the wait takes the listeners of the window away with the next press.
  opening().dataset.experienceMounted = "true";
  press("h1");
  for (const type of [...PRESSES, ...KEYS]) document.removeEventListener(type, heard, true);
});

describe("a press while the opening loads", () => {
  it("on a title or a text does not reach the document", () => {
    expect(press("h1")).toBe(1);
    holdEarlyTaps();
    for (const type of PRESSES) expect([type, press("h1", type), press("p", type)]).toEqual([type, 0, 0]);
  });

  it("on a control, or on something inside one, reaches it as before", () => {
    holdEarlyTaps();
    for (const control of ["#in-link", "#in-button", "label", "input", "select", "textarea", "#role", "#stop", "#elsewhere", "#mail"]) {
      expect([control, press(control)]).toEqual([control, 1]);
    }
  });

  it("on a link or the menu of the opening does not reach it: the browser answers alone", () => {
    holdEarlyTaps();
    for (const type of PRESSES) expect([type, press("#in-own-link", type), press("summary", type)]).toEqual([type, 0, 0]);
  });

  describe("the click of a link", () => {
    const frame = () => new Promise((resolve) => { requestAnimationFrame(() => setTimeout(() => setTimeout(resolve))); });
    const click = (selector: string, init: MouseEventInit = {}) => {
      heard.mockClear();
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: 7, ...init });
      document.querySelector(selector)!.dispatchEvent(event);
      return event;
    };
    const clicks = () => heard.mock.calls.map(([event]) => event).filter((event) => event.type === "click") as MouseEvent[];

    it("comes after the next frame, once, behind the event that makes React take over; the browser does not follow the link meanwhile", async () => {
      holdEarlyTaps();
      const event = click("#in-own-link");
      expect([event.defaultPrevented, heard.mock.calls.length]).toEqual([true, 0]);
      await frame();
      expect(heard.mock.calls.map(([{ type }]) => type)).toEqual(["pointerup", "click"]);
      expect([(clicks()[0].target as Element).id, clicks()[0].detail, clicks()[0].clientX, clicks()[0].defaultPrevented]).toEqual(["link", 1, 7, false]);
      await frame();
      expect(clicks()).toHaveLength(1);
    });

    it("made with Enter is held as well, from the key on; every other key, and Enter elsewhere, reaches React as before", () => {
      holdEarlyTaps();
      const key = (selector: string, type: string, name: string) => {
        heard.mockClear();
        const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, key: name });
        document.querySelector(selector)!.dispatchEvent(event);
        return [heard.mock.calls.length, event.defaultPrevented];
      };
      for (const type of KEYS) {
        expect([type, key("#link", type, "Enter")]).toEqual([type, [0, false]]);
        for (const [selector, name] of [["#link", "Tab"], ["#link", " "], ["summary", "Enter"], ["#elsewhere", "Enter"], ["input", "Enter"], ["h1", "Tab"], ["#in-link", "Enter"]]) {
          expect([type, selector, name, key(selector, type, name)]).toEqual([type, selector, name, [1, false]]);
        }
      }
    });

    it("to another page is heard once, and the browser goes there itself, not the router", async () => {
      const left = vi.fn();
      const { origin, pathname, search } = window.location;
      vi.stubGlobal("location", { origin, pathname, search, assign: left });
      document.querySelector("#link")!.setAttribute("href", "/consulting");
      holdEarlyTaps();
      expect(click("#in-own-link").defaultPrevented).toBe(true);
      expect(left).not.toHaveBeenCalled();
      await frame();
      expect(clicks().map((event) => [(event.target as Element).id, event.defaultPrevented])).toEqual([["link", true]]);
      expect(left.mock.calls).toEqual([[`${origin}/consulting`]]);
      vi.unstubAllGlobals();
    });

    it("two clicks come as two", async () => {
      holdEarlyTaps();
      click("#link");
      click("#link");
      await frame();
      await frame();
      expect(clicks()).toHaveLength(2);
    });

    it("goes to the link that stands in its place when React has drawn the opening anew", async () => {
      holdEarlyTaps();
      click("#link");
      const drawnAnew = () => {
        document.querySelector("#link")!.outerHTML = '<a id="new" href="#works">Works</a>';
        opening().dataset.experienceMounted = "true";
      };
      document.addEventListener("pointerup", drawnAnew, { once: true });
      await frame();
      expect(clicks().map((event) => (event.target as Element).id)).toEqual(["new"]);
    });

    it("stays with the link that was pressed as long as it is there, also behind another with the same address", async () => {
      document.querySelector("#link")!.insertAdjacentHTML("beforebegin", '<section id="experience-hero"><a id="before" href="#works">Works</a></section>');
      holdEarlyTaps();
      click("#link");
      await frame();
      expect(clicks().map((event) => (event.target as Element).id)).toEqual(["link"]);
    });

    it("leads to its address when no link stands in its place", async () => {
      holdEarlyTaps();
      click("#link");
      document.querySelector("#link")!.remove();
      await frame();
      expect([clicks(), window.location.hash]).toEqual([[], "#works"]);
      window.location.hash = "";
    });

    it("goes to the first view's link, not to the one of the header with the same address", async () => {
      holdEarlyTaps();
      click("#link");
      document.addEventListener("pointerup", () => {
        opening().innerHTML = '<header><a id="header" href="#works">Works</a></header><section data-experience-stage="hero"><h1>Title</h1><a id="hero" href="#works">Works</a></section>';
        opening().dataset.experienceMounted = "true";
      }, { once: true });
      await frame();
      expect(clicks().map((event) => (event.target as Element).id)).toEqual(["hero"]);
    });

    it("goes to the header's link when it was the header's, although the first view has one with the same address", async () => {
      opening().innerHTML = '<header><a id="old" href="#works">Works</a></header><section id="experience-hero"><a href="#works">Works</a></section>';
      holdEarlyTaps();
      click("#old");
      document.addEventListener("pointerup", () => {
        opening().innerHTML = '<section data-experience-stage="hero"><h1>Title</h1><a id="hero" href="#works">Works</a></section><header><a id="header" href="#works">Works</a></header>';
        opening().dataset.experienceMounted = "true";
      }, { once: true });
      await frame();
      expect(clicks().map((event) => (event.target as Element).id)).toEqual(["header"]);
    });

    it("comes once when Enter is held down and repeats", () => {
      holdEarlyTaps();
      const key = (repeat: boolean) => {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", repeat });
        document.querySelector("#link")!.dispatchEvent(event);
        return event.defaultPrevented;
      };
      // Prevented, the browser makes no click of it.
      expect([key(false), key(true), key(true)]).toEqual([false, true, true]);
    });

    describe("when React draws the opening anew while the mouse button is down", () => {
      const pointer = (selector: string, type: string, pointerType = "mouse", init: MouseEventInit = {}) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 7, ...init });
        Object.defineProperty(event, "pointerType", { value: pointerType });
        document.querySelector(selector)!.dispatchEvent(event);
        // The browser sends both in one task.
        if (type === "pointerup" && pointerType === "mouse") document.querySelector(selector)!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, ...init }));
      };
      const drawAnew = () => {
        opening().innerHTML = '<h1>Title</h1><a id="new" href="#works"><b id="in-new">Works</b></a>';
        opening().dataset.experienceMounted = "true";
      };

      it("the link in its place gets the click, once, inside the release", async () => {
        holdEarlyTaps();
        pointer("#in-own-link", "pointerdown");
        drawAnew();
        // Longer than the frame after which the window is told of the press.
        await frame();
        pointer("#in-new", "pointerup");
        expect(clicks().map((event) => [(event.target as Element).id, event.detail, event.clientX])).toEqual([["new", 1, 7]]);
        await frame();
        expect(clicks()).toHaveLength(1);
      });

      it("a modifier key stays what it was, and the middle button becomes the key that opens a new tab", async () => {
        for (const init of [{ button: 1 }, { metaKey: true }]) {
          opening().innerHTML = '<h1>Title</h1><a id="link" href="#works">Works</a>';
          opening().dataset.experienceMounted = "false";
          holdEarlyTaps();
          pointer("#link", "pointerdown", "mouse", init);
          drawAnew();
          heard.mockClear();
          pointer("#in-new", "pointerup", "mouse", init);
          await frame();
          const own = heard.mock.calls.map(([event]) => event as MouseEvent).filter((event) => event.type.endsWith("click"));
          expect(own).toHaveLength(1);
          expect([own[0].type, own[0].defaultPrevented]).toEqual(["click", false]);
          expect(own[0]).toMatchObject(init.button ? { button: 0, metaKey: true, ctrlKey: true } : init);
        }
      });

      it("a button that went down elsewhere after an early press gets none", async () => {
        document.body.insertAdjacentHTML("beforeend", '<p id="beside">beside</p>');
        holdEarlyTaps();
        pointer("#in-own-link", "pointerdown");
        pointer("#in-own-link", "pointerup");
        pointer("#beside", "pointerdown");
        drawAnew();
        pointer("#in-new", "pointerup");
        await frame();
        expect(clicks()).toEqual([]);
      });

      it("the click comes also when the document is still being read", async () => {
        holdEarlyTaps();
        pointer("#in-own-link", "pointerdown");
        drawAnew();
        const state = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
        pointer("#in-new", "pointerup");
        state.mockRestore();
        expect(clicks()).toHaveLength(1);
      });

      it("a click the browser makes after all is not a second one, and the visitor's next click counts", async () => {
        holdEarlyTaps();
        pointer("#in-own-link", "pointerdown");
        drawAnew();
        pointer("#in-new", "pointerup");
        expect(clicks()).toHaveLength(1);
        heard.mockClear();
        // It must open nothing either.
        expect([click("#in-new").defaultPrevented, clicks()]).toEqual([true, []]);
        await frame();
        // The next click of the visitor is a new one.
        expect(click("#in-new").defaultPrevented).toBe(false);
        expect(clicks()).toHaveLength(1);
      });

      it("a finger, whose click the browser sends to what is there, and a button let go elsewhere get none", async () => {
        for (const [pointerType, up] of [["touch", "#in-new"], ["mouse", "h1"]]) {
          opening().innerHTML = '<h1>Title</h1><a id="link" href="#works">Works</a>';
          opening().dataset.experienceMounted = "false";
          holdEarlyTaps();
          pointer("#link", "pointerdown", pointerType);
          drawAnew();
          pointer(up, "pointerup", pointerType);
          await frame();
          expect([pointerType, clicks()]).toEqual([pointerType, []]);
        }
      });
    });

    it("with a modifier key or the middle button is the browser's at once; React hears of it after the next frame, once, and nothing is opened twice", async () => {
      holdEarlyTaps();
      for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
        const type = init.button ? "auxclick" : "click";
        heard.mockClear();
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
        document.querySelector("#in-own-link")!.dispatchEvent(event);
        expect([init, event.defaultPrevented, heard.mock.calls.length]).toEqual([init, false, 0]);
        await frame();
        const [, own] = heard.mock.calls.map(([each]) => each as MouseEvent);
        expect(heard).toHaveBeenCalledTimes(2);
        expect([own.type, own.defaultPrevented]).toEqual([type, true]);
        expect(own).toMatchObject(init);
      }
    });

    it("with the right button is nobody's", async () => {
      holdEarlyTaps();
      heard.mockClear();
      document.querySelector("#link")!.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 2 }));
      await frame();
      expect(heard).not.toHaveBeenCalled();
    });

    it("on the menu is not kept from the browser", () => {
      holdEarlyTaps();
      expect(click("summary").defaultPrevented).toBe(false);
    });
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
