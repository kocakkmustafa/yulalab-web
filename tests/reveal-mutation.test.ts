// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startReveal } from "@/lib/reveal";

class FakeIO {
  static last: FakeIO;
  observed = new Set<Element>();
  disconnected = false;
  constructor(public cb: IntersectionObserverCallback) {
    FakeIO.last = this;
  }
  observe(el: Element) { this.observed.add(el); }
  unobserve(el: Element) { this.observed.delete(el); }
  disconnect() { this.disconnected = true; }
}

function below(el: HTMLElement) {
  el.getBoundingClientRect = () => ({ top: 5000 }) as DOMRect;
}

let frames: FrameRequestCallback[];

beforeEach(() => {
  frames = [];
  vi.stubGlobal("IntersectionObserver", FakeIO);
  window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => frames.push(cb)) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = vi.fn();
  document.body.innerHTML = "";
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startReveal dynamic content", () => {
  it("picks up elements added later, once per animation frame", async () => {
    const stop = startReveal(window);
    const late = document.createElement("p");
    late.setAttribute("data-reveal", "");
    below(late);
    document.body.append(late);
    const second = document.createElement("p");
    second.setAttribute("data-reveal", "");
    document.body.append(second);
    await Promise.resolve(); // MutationObserver microtask
    expect(frames).toHaveLength(1); // two mutations coalesce into one frame
    frames[0](0);
    expect(late.dataset.revealState).toBe("pending");
    expect(FakeIO.last.observed.has(late)).toBe(true);
    expect(second.dataset.revealState).toBe("in"); // jsdom rect top is 0: on screen
    stop();
  });

  it("stop disconnects both observers and cancels a queued frame", async () => {
    const stop = startReveal(window);
    document.body.append(document.createElement("div"));
    await Promise.resolve();
    expect(frames).toHaveLength(1);
    stop();
    expect(FakeIO.last.disconnected).toBe(true);
    expect(window.cancelAnimationFrame).toHaveBeenCalled();
  });

  it("does nothing at all under reduced motion", () => {
    window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
    document.body.innerHTML = "<p data-reveal id=a></p>";
    const stop = startReveal(window);
    expect(document.getElementById("a")!.hasAttribute("data-reveal-state")).toBe(false);
    expect(frames).toHaveLength(0);
    expect(() => stop()).not.toThrow();
  });
});
