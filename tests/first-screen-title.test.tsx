// @vitest-environment jsdom
// WEB-008 P1+P2: the first-screen title and the page do not wait for hydration.
import { readFileSync } from "node:fs";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { Reveal } from "@/components/common/Reveal";
import { StaggerWords } from "@/components/common/StaggerWords";
import { PageTransition } from "@/components/layout/PageTransition";

const nav = vi.hoisted(() => ({ pathname: "/lab" }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => nav.pathname }));

// Every page that was put on the screen, with the mark its wrapper had at that moment.
const renders: Array<{ page: string | null; entry: string | null }> = [];
function Page() {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const { page } = ref.current!.dataset;
    renders.push({ page: page ?? null, entry: ref.current!.parentElement!.getAttribute("data-route-entry") });
  });
  return <p ref={ref} data-page={nav.pathname}>page</p>;
}

const css = readFileSync("src/app/globals.css", "utf8");

type Observer = { callback: IntersectionObserverCallback; observe: ReturnType<typeof vi.fn> };
const observers: Observer[] = [];

beforeEach(() => {
  observers.length = 0;
  renders.length = 0;
  nav.pathname = "/lab";
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback) {
        observers.push({ callback, observe: this.observe });
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function placeAt(top: number, bottom: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON() {},
  });
}

const wordClasses = (container: HTMLElement) =>
  Array.from(container.querySelectorAll(".word")).map((node) => node.className);

describe("StaggerWords: first screen vs below the fold", () => {
  it("server HTML words have no is-ready and carry the first-paint stagger", () => {
    const html = renderToString(<StaggerWords text="Alpha beta gamma" delay={100} stagger={40} />);
    expect(html).not.toContain("is-ready");
    expect(html).toContain("transition-delay:100ms;animation-delay:100ms");
    expect(html).toContain("transition-delay:180ms;animation-delay:180ms");
  });

  it("the space stands between the words, so a word that fills the line leaves no empty line", () => {
    placeAt(80, 220);
    const { container } = render(<StaggerWords text="Alpha beta gamma" />);
    expect(Array.from(container.querySelectorAll(".word"), (word) => word.textContent)).toEqual(["Alpha", "beta", "gamma"]);
    expect(container.textContent).toBe("Alpha beta gamma");
  });

  it("a title on the first screen is left as rendered: never hidden, no observer", () => {
    placeAt(80, 220);
    const { container } = render(<StaggerWords text="Alpha beta gamma" />);
    for (const cls of wordClasses(container)) {
      expect(cls).not.toContain("is-ready");
      expect(cls).not.toContain("is-in");
    }
    expect(observers).toHaveLength(0);
  });

  it("a title below the first screen is hidden once hydrated and revealed on scroll, as before", () => {
    placeAt(2000, 2140);
    const { container } = render(<StaggerWords text="Alpha beta gamma" />);
    for (const cls of wordClasses(container)) expect(cls).toContain("is-ready");
    for (const cls of wordClasses(container)) expect(cls).not.toContain("is-in");
    expect(observers).toHaveLength(1);
    act(() => {
      observers[0].callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    for (const cls of wordClasses(container)) expect(cls).toContain("is-in");
  });

  it("reduced motion: words are never marked ready (CSS shows them at once)", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: true, media: query, addEventListener() {}, removeEventListener() {},
      addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
    }));
    placeAt(2000, 2140);
    const { container } = render(<StaggerWords text="Alpha beta" />);
    for (const cls of wordClasses(container)) expect(cls).not.toContain("is-ready");
  });
});

describe("Reveal: what the first load shows is not hidden again (YL-085)", () => {
  const first = (container: HTMLElement) => container.querySelector(".reveal")!.className;
  const Product = () => <PageTransition><Reveal key={nav.pathname}>text</Reveal></PageTransition>;

  it("first load, on the first screen: left as the server rendered it, no observer", () => {
    placeAt(440, 580);
    const { container } = render(<Product />);
    expect(first(container)).toBe("reveal");
    expect(observers).toHaveLength(0);
  });

  it("first load, below the first screen: hidden once hydrated and revealed on scroll, as before", () => {
    placeAt(2000, 2140);
    const { container } = render(<Product />);
    expect(first(container)).toBe("reveal is-ready");
    act(() => observers[0].callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(first(container)).toBe("reveal is-ready is-in");
  });

  // Frames by hand: nothing here waits for the clock.
  const frames: FrameRequestCallback[] = [];
  const nextFrame = () => act(() => frames.splice(0).forEach((frame) => frame(0)));
  const afterRouteChange = () => {
    frames.length = 0;
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    const view = render(<Product />);
    frames.length = 0; // those of the first page
    nav.pathname = "/projects/lifeos";
    view.rerender(<Product />);
    return view;
  };

  // jsdom's window is 768 px high, so the observer's line lies at 691: the second block is on the screen but under it.
  it.each([[440, 580], [700, 790]])("after a route change a block at %i px starts hidden and comes in without a scroll and without the observer", (top, bottom) => {
    placeAt(top, bottom);
    const { container } = afterRouteChange();
    expect(first(container)).toBe("reveal is-ready");
    nextFrame();
    expect(first(container), "not in the first frame, the place is not final yet").toBe("reveal is-ready");
    nextFrame();
    expect(first(container)).toBe("reveal is-ready is-in");
  });

  it("after a route change a block below the first screen still waits for the scroll", () => {
    placeAt(780, 900);
    const { container } = afterRouteChange();
    nextFrame();
    nextFrame();
    expect(first(container)).toBe("reveal is-ready");
    act(() => observers.at(-1)!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(first(container)).toBe("reveal is-ready is-in");
  });

  it.each(["scroll", "resize", "animationend"])("a block that comes to rest at the lower edge after %s comes in, not while it still goes on", (event) => {
    vi.useFakeTimers();
    try {
      placeAt(900, 1000);
      const { container } = render(<Product />); // the first document counts too
      act(() => vi.advanceTimersByTime(50)); // the two frames of the start are over
      placeAt(700, 790);
      const happens = () => (event === "animationend" ? document.body : window).dispatchEvent(new Event(event, { bubbles: true }));
      act(() => { happens(); vi.advanceTimersByTime(100); });
      act(() => { happens(); vi.advanceTimersByTime(100); });
      expect(first(container)).toBe("reveal is-ready");
      act(() => vi.advanceTimersByTime(60));
      expect(first(container)).toBe("reveal is-ready is-in");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a block that a late move of the page brings to the lower edge comes in", () => {
    vi.useFakeTimers();
    const moves: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class { constructor(call: () => void) { moves.push(call); } observe() {} disconnect() {} });
    try {
      placeAt(780, 900);
      const { container } = render(<Product />);
      act(() => vi.advanceTimersByTime(50));
      placeAt(760, 880);
      act(() => { moves.forEach((move) => move()); vi.advanceTimersByTime(160); });
      expect(first(container)).toBe("reveal is-ready is-in");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a block that goes away or has come in leaves nothing behind", () => {
    const open = new Set<unknown>();
    for (const target of [window, document]) {
      const { addEventListener: add, removeEventListener: remove } = target;
      vi.spyOn(target, "addEventListener").mockImplementation((...args: unknown[]) => {
        if (["scroll", "resize", "animationend"].includes(args[0] as string)) open.add(args[1]);
        (add as (...a: unknown[]) => void).apply(target, args);
      });
      vi.spyOn(target, "removeEventListener").mockImplementation((...args: unknown[]) => {
        (remove as (...a: unknown[]) => void).apply(target, args);
        if (args[0] === "animationend") open.delete(args[1]);
      });
    }
    placeAt(2000, 2140);
    const gone = render(<Product />);
    expect(open.size).toBe(1);
    gone.unmount();
    expect(open.size).toBe(0);
    render(<Product />);
    expect(open.size).toBe(1);
    act(() => observers.at(-1)!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(open.size).toBe(0);
  });

  it("the place counts without the way a waiting block is drawn lower", () => {
    placeAt(780, 900);
    const { container } = afterRouteChange();
    (container.querySelector(".reveal") as HTMLElement).style.transform = "matrix(1, 0, 0, 1, 0, 24)";
    nextFrame();
    nextFrame();
    expect(first(container)).toBe("reveal is-ready is-in");
  });
});

describe("PageTransition data-route-entry", () => {
  const Harness = () => (
    <PageTransition>
      <Page />
    </PageTransition>
  );

  it("server HTML says initial", () => {
    expect(renderToString(<Harness />)).toContain('data-route-entry="initial"');
  });

  it("is initial on the first render and nav on every later route, never initial for a new route", () => {
    const view = render(<Harness />);
    expect(view.container.querySelector("[data-route-entry]")?.getAttribute("data-route-entry")).toBe("initial");

    nav.pathname = "/manifesto";
    view.rerender(<Harness />);
    expect(view.container.querySelector("[data-route-entry]")?.getAttribute("data-route-entry")).toBe("nav");

    // Back to the first path: still a route change, so the fade plays.
    nav.pathname = "/lab";
    view.rerender(<Harness />);
    expect(view.container.querySelector("[data-route-entry]")?.getAttribute("data-route-entry")).toBe("nav");

    // Nothing on the screen ever paired a later route with "initial".
    expect(renders.some((r) => r.page === "/manifesto")).toBe(true);
    expect(renders.find((r) => r.page === "/manifesto" && r.entry === "initial")).toBeUndefined();
    expect(renders.filter((r) => r.entry === "initial").every((r) => r.page === "/lab")).toBe(true);
    expect(renders.at(-1)?.entry).toBe("nav");
  });
});

describe("globals.css: first-paint entrance contract", () => {
  it("words rise in from the first paint with the existing 650ms ease; stagger comes from animation-delay", () => {
    expect(css).toMatch(/@keyframes wordIn\s*{\s*from\s*{\s*opacity:\s*0;\s*transform:\s*translateY\(0\.6em\);\s*}\s*to\s*{\s*opacity:\s*1;/);
    expect(css).toMatch(/\.word:not\(\.is-ready\)\s*{\s*animation:\s*wordIn 650ms var\(--ease-soft\) backwards;\s*}/);
  });

  it("below-the-fold behaviour is unchanged: hidden once ready, revealed by .is-in", () => {
    expect(css).toMatch(/\.word\.is-ready:not\(\.is-in\)\s*{\s*opacity:\s*0;\s*transform:\s*translateY\(0\.6em\);\s*}/);
    expect(css).toMatch(/\.word\.is-in\s*{\s*opacity:\s*1;\s*transform:\s*translateY\(0\);\s*}/);
    expect(css).toMatch(/\.word\s*{\s*display:\s*inline-block;\s*opacity:\s*1;\s*transform:\s*none;/);
  });

  it("the first document skips the page fade; later routes keep it", () => {
    const base = css.indexOf(".page-enter {\n  animation: pageIn 1100ms var(--ease-ui) both;");
    const skip = css.indexOf('[data-route-entry="initial"] .page-enter {\n  animation: none;');
    expect(base).toBeGreaterThan(-1);
    expect(skip).toBeGreaterThan(base);
    expect(css).not.toMatch(/\[data-route-entry="nav"\]/);
  });

  it("reduced motion: no entrance animation on words or page", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce) {\n  html {"));
    expect(reduced).toMatch(/\.page-enter\s*{\s*animation:\s*none;\s*}\s*\.word:not\(\.is-ready\)\s*{\s*animation:\s*none;\s*}/);
  });
});
