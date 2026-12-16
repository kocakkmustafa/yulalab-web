// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FooterWordmark } from "@/components/layout/FooterWordmark";

type Entry = { isIntersecting: boolean };
let observers: Array<{ cb: (entries: Entry[]) => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; opts: unknown }>;

function stub(reduce: boolean, withObserver = true) {
  observers = [];
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion") }));
  if (withObserver) {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        constructor(
          public cb: (entries: Entry[]) => void,
          public opts: unknown,
        ) {
          observers.push(this as never);
        }
      },
    );
  } else {
    vi.stubGlobal("IntersectionObserver", undefined);
  }
}

const state = (container: HTMLElement) => container.querySelector("[data-footer-wordmark]")?.getAttribute("data-footer-wordmark");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FooterWordmark (WEB-075)", () => {
  it("is hidden from assistive tech, always left-to-right, and shows the ULA text", () => {
    stub(false);
    const { container } = render(<FooterWordmark />);
    const root = container.querySelector("[data-footer-wordmark]") as HTMLElement;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.getAttribute("dir")).toBe("ltr");
    expect(root.querySelector("text")?.textContent).toBe("ULA");
  });

  it("stays fully drawn (static) under reduced motion and never observes", () => {
    stub(true);
    const { container } = render(<FooterWordmark />);
    expect(state(container)).toBe("static");
    expect(observers).toHaveLength(0);
  });

  it("stays static where IntersectionObserver does not exist", () => {
    stub(false, false);
    const { container } = render(<FooterWordmark />);
    expect(state(container)).toBe("static");
  });

  it("becomes ready, then drawn on the first intersection, and disconnects", () => {
    stub(false);
    const { container } = render(<FooterWordmark />);
    expect(state(container)).toBe("ready");
    expect(observers).toHaveLength(1);
    expect(observers[0].opts).toEqual({ threshold: 0.25 });
    expect(observers[0].observe).toHaveBeenCalledTimes(1);

    // A callback with nothing intersecting changes nothing.
    act(() => observers[0].cb([{ isIntersecting: false }]));
    expect(state(container)).toBe("ready");
    expect(observers[0].disconnect).not.toHaveBeenCalled();

    act(() => observers[0].cb([{ isIntersecting: false }, { isIntersecting: true }]));
    expect(state(container)).toBe("drawn");
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it("disconnects its observer on unmount", () => {
    stub(false);
    const { unmount } = render(<FooterWordmark />);
    unmount();
    expect(observers[0].disconnect).toHaveBeenCalled();
  });
});
