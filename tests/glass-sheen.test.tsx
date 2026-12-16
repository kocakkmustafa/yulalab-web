// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlassSheen } from "@/components/common/GlassSheen";

type Media = { reduce: boolean; hover: boolean };

function stubMedia({ reduce, hover }: Media) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduce : query.includes("hover: hover") ? hover : false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

let frames: FrameRequestCallback[];

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function pane() {
  document.body.innerHTML = `<div class="glass" id="pane"><span id="inner">x</span></div><p id="plain">y</p>`;
  const el = document.getElementById("pane") as HTMLElement;
  el.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 100 }) as DOMRect;
  return el;
}

function move(target: Element, clientX: number, clientY: number) {
  target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX, clientY }));
}

describe("GlassSheen (WEB-075)", () => {
  it("renders nothing itself", () => {
    stubMedia({ reduce: false, hover: true });
    const { container } = render(<GlassSheen />);
    expect(container.innerHTML).toBe("");
  });

  it("writes the pointer position as percentages of the nearest .glass pane, once per frame", () => {
    stubMedia({ reduce: false, hover: true });
    const el = pane();
    render(<GlassSheen />);
    move(document.getElementById("inner") as Element, 150, 75);
    move(document.getElementById("inner") as Element, 250, 100);
    // Two events in one frame schedule one frame, and the last position wins.
    expect(frames).toHaveLength(1);
    expect(el.style.getPropertyValue("--mx")).toBe("");
    frames[0](0);
    expect(el.style.getPropertyValue("--mx")).toBe("75.0%");
    expect(el.style.getPropertyValue("--my")).toBe("50.0%");
  });

  it("ignores pointer movement outside any .glass pane", () => {
    stubMedia({ reduce: false, hover: true });
    pane();
    render(<GlassSheen />);
    move(document.getElementById("plain") as Element, 10, 10);
    expect(frames).toHaveLength(0);
  });

  it("does not listen under reduced motion", () => {
    stubMedia({ reduce: true, hover: true });
    pane();
    render(<GlassSheen />);
    move(document.getElementById("inner") as Element, 150, 75);
    expect(frames).toHaveLength(0);
  });

  it("does not listen on a device without hover", () => {
    stubMedia({ reduce: false, hover: false });
    pane();
    render(<GlassSheen />);
    move(document.getElementById("inner") as Element, 150, 75);
    expect(frames).toHaveLength(0);
  });

  it("removes its listener and cancels a pending frame on unmount", () => {
    stubMedia({ reduce: false, hover: true });
    pane();
    const { unmount } = render(<GlassSheen />);
    move(document.getElementById("inner") as Element, 150, 75);
    unmount();
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    move(document.getElementById("inner") as Element, 160, 80);
    expect(frames).toHaveLength(1);
  });
});
