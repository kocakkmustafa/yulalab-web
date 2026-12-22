// @vitest-environment jsdom
// YL-041b: motion code the first view does not need waits until the page has loaded and is idle, or the
// visitor acts. Fake timers drive the wait; the real framer-motion decides what a page change looks like.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ features: 0, lenis: 0, pathname: "/lab" }));
vi.mock("@/lib/motion-features", async () => {
  asked.features++;
  return { default: (await import("framer-motion")).domAnimation };
});
vi.mock("lenis", () => {
  asked.lenis++;
  return { default: class { destroy() {} } };
});
vi.mock("@/i18n/navigation", () => ({ usePathname: () => asked.pathname }));

let ready: DocumentReadyState;
let idle: Array<() => void>;

const load = () => {
  ready = "complete";
  window.dispatchEvent(new Event("load"));
};
const runIdle = () => idle.splice(0).forEach((task) => task());
// A module import settles over several turns of the event loop.
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1)); });

beforeEach(() => {
  vi.resetModules();
  asked.features = asked.lenis = 0;
  asked.pathname = "/lab";
  ready = "interactive";
  idle = [];
  vi.spyOn(document, "readyState", "get").mockImplementation(() => ready);
  vi.stubGlobal("requestIdleCallback", (task: () => void) => idle.push(task));
  vi.stubGlobal("cancelIdleCallback", (id: number) => { idle[id - 1] = () => {}; });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !query.includes("reduced-motion"), media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("afterFirstView", () => {
  it("waits for the load event and then for a quiet moment, and runs once", async () => {
    const { afterFirstView } = await import("@/lib/after-first-view");
    const task = vi.fn();
    afterFirstView(task);
    runIdle();
    expect(task).not.toHaveBeenCalled();
    load();
    expect(task).not.toHaveBeenCalled();
    runIdle();
    expect(task).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("load"));
    runIdle();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it.each(["pointerdown", "pointermove", "touchstart", "wheel", "keydown"])("runs at once on %s before the page has loaded", async (type) => {
    const { afterFirstView } = await import("@/lib/after-first-view");
    const task = vi.fn();
    afterFirstView(task);
    window.dispatchEvent(new Event(type));
    expect(task).toHaveBeenCalledTimes(1);
    load();
    runIdle();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("needs only the quiet moment on a page that has loaded, also without requestIdleCallback", async () => {
    const { afterFirstView } = await import("@/lib/after-first-view");
    ready = "complete";
    const task = vi.fn();
    afterFirstView(task);
    runIdle();
    expect(task).toHaveBeenCalledTimes(1);

    vi.stubGlobal("requestIdleCallback", undefined);
    vi.useFakeTimers();
    const later = vi.fn();
    afterFirstView(later);
    expect(later).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(later).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("never runs after it was cancelled, before the load or while waiting for the quiet moment", async () => {
    const { afterFirstView } = await import("@/lib/after-first-view");
    const task = vi.fn();
    afterFirstView(task)();
    load();
    const cancel = afterFirstView(task);
    cancel();
    runIdle();
    window.dispatchEvent(new Event("keydown"));
    expect(task).not.toHaveBeenCalled();
  });
});

describe("motion code of the site", () => {
  it("the animation features are not asked for before the first view is done", async () => {
    const { MotionProvider } = await import("@/components/layout/MotionProvider");
    render(<MotionProvider><p>page</p></MotionProvider>);
    await settle();
    expect(asked.features).toBe(0);
    load();
    runIdle();
    await settle();
    expect(asked.features).toBe(1);
  });

  it("smooth scrolling is not asked for before the first view is done, and is dropped if the page goes away", async () => {
    const { startSiteSmoothScroll } = await import("@/lib/smooth-scroll");
    const stopFirst = startSiteSmoothScroll();
    document.body.appendChild(document.createElement("i")); // the observer re-checks on page changes
    await settle();
    expect(asked.lenis).toBe(0);
    stopFirst();
    load();
    runIdle();
    await settle();
    expect(asked.lenis).toBe(0);

    const stop = startSiteSmoothScroll();
    runIdle();
    await settle();
    expect(asked.lenis).toBe(1);
    stop();
  });

  it("a page change before the features have arrived shows the new page and lets the old one go", async () => {
    const { MotionProvider } = await import("@/components/layout/MotionProvider");
    const { PageTransition } = await import("@/components/layout/PageTransition");
    const tree = (text: string) => <MotionProvider><PageTransition><p>{text}</p></PageTransition></MotionProvider>;
    const view = render(tree("old page"));
    await settle();
    asked.pathname = "/notes";
    view.rerender(tree("new page"));
    await settle();
    expect(asked.features).toBe(0);
    expect(screen.queryByText("old page")).toBeNull();
    const shown = screen.getByText("new page");
    expect(shown.parentElement!.dataset.routeEntry).toBe("nav");
    expect(shown.parentElement!.style.opacity).not.toBe("0");
  });
});
