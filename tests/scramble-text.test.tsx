// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScrambleText } from "@/components/common/ScrambleText";

type IoCallback = (entries: Array<{ isIntersecting: boolean }>) => void;
let observers: Array<{ cb: IoCallback; disconnect: ReturnType<typeof vi.fn>; observe: ReturnType<typeof vi.fn> }> = [];

function stubEnvironment(reducedMotion: boolean) {
  observers = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor(public cb: IoCallback) {
        observers.push(this as never);
      }
    },
  );
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: reducedMotion && q.includes("reduce"), media: q }));
}

describe("ScrambleText (WEB-075)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("renders the plain text at rest", () => {
    stubEnvironment(false);
    const { container } = render(<ScrambleText text="Hello lab" className="mono" />);
    const span = container.firstElementChild as HTMLElement;
    expect(span.textContent).toBe("Hello lab");
    expect(span.dataset.scramble).toBe("rest");
    expect(span.className).toBe("mono");
  });

  it("observes the label and does nothing until it is visible", () => {
    stubEnvironment(false);
    const { container } = render(<ScrambleText text="Hello lab" />);
    expect(observers).toHaveLength(1);
    expect(observers[0].observe).toHaveBeenCalledTimes(1);
    act(() => observers[0].cb([{ isIntersecting: false }]));
    expect((container.firstElementChild as HTMLElement).dataset.scramble).toBe("rest");
    expect(observers[0].disconnect).not.toHaveBeenCalled();
  });

  it("keeps the real text for assistive tech while decoding, then settles back", () => {
    stubEnvironment(false);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    const { container } = render(<ScrambleText text="Hello lab" delay={100} duration={300} />);
    const span = container.firstElementChild as HTMLElement;

    act(() => observers[0].cb([{ isIntersecting: true }]));
    expect(observers[0].disconnect).toHaveBeenCalled();
    expect(span.dataset.scramble).toBe("decoding");
    expect(span.querySelector(".sr-only")?.textContent).toBe("Hello lab");
    expect(span.querySelector("[aria-hidden='true']")?.textContent).toHaveLength("Hello lab".length);

    act(() => vi.advanceTimersByTime(2_000));
    expect(span.dataset.scramble).toBe("rest");
    expect(span.textContent).toBe("Hello lab");
  });

  it("keeps the plain text under reduced motion and never observes", () => {
    stubEnvironment(true);
    const { container } = render(<ScrambleText text="Hello lab" />);
    expect(observers).toHaveLength(0);
    expect((container.firstElementChild as HTMLElement).textContent).toBe("Hello lab");
  });

  it("does not throw where IntersectionObserver is missing", () => {
    stubEnvironment(false);
    vi.stubGlobal("IntersectionObserver", undefined);
    const { container } = render(<ScrambleText text="Plain" />);
    expect((container.firstElementChild as HTMLElement).textContent).toBe("Plain");
  });

  it("disconnects the observer on unmount", () => {
    stubEnvironment(false);
    const { unmount } = render(<ScrambleText text="Bye" />);
    unmount();
    expect(observers[0].disconnect).toHaveBeenCalled();
  });
});
