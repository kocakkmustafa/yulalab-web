// @vitest-environment jsdom
// YL-041b: motion code the first view does not need waits until the page has loaded and is idle, or the
// visitor acts. Fake timers drive the wait; the real framer-motion decides what a page change looks like.
import { startTransition, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ features: 0, lenis: 0, pathname: "/lab" }));
// Counted where the loader takes the module's content: a mock's factory runs only once per file.
vi.mock("@/lib/motion-features", async () => {
  const { domAnimation } = await import("framer-motion");
  return { get default() { asked.features++; return domAnimation; } };
});
vi.mock("lenis", () => {
  class Lenis { destroy() {} }
  return { get default() { asked.lenis++; return Lenis; } };
});
vi.mock("@/i18n/navigation", () => ({ usePathname: () => asked.pathname }));

// A wrapper keeps the Next link-in-page rule quiet: a plain DOM anchor on purpose.
const Anchor = (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />;

let ready: DocumentReadyState;
let idle: Array<() => void>;
let limits: Array<number | undefined>;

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
  limits = [];
  vi.stubGlobal("requestIdleCallback", (task: () => void, options?: IdleRequestOptions) => {
    limits.push(options?.timeout);
    return idle.push(task);
  });
  vi.stubGlobal("cancelIdleCallback", (id: number) => { idle[id - 1] = () => {}; });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !query.includes("reduced-motion"), media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("afterFirstView", () => {
  it("waits for the load event and then for a quiet moment, and runs once", async () => {
    const { afterFirstView, IDLE_TIMEOUT_MS } = await import("@/lib/after-first-view");
    const task = vi.fn();
    afterFirstView(task);
    runIdle();
    expect(task).not.toHaveBeenCalled();
    expect(limits).toEqual([]);
    load();
    expect(task).not.toHaveBeenCalled();
    expect(limits).toEqual([IDLE_TIMEOUT_MS]); // a page that is never idle still gets there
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); // all of them would bring requestIdleCallback back
    const later = vi.fn();
    afterFirstView(later);
    expect(later).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(later).toHaveBeenCalledTimes(1);

    const once = vi.fn();
    afterFirstView(once);
    window.dispatchEvent(new Event("touchstart"));
    vi.runAllTimers();
    expect(once).toHaveBeenCalledTimes(1);

    const never = vi.fn();
    afterFirstView(never)();
    vi.runAllTimers();
    expect(never).not.toHaveBeenCalled();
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

  it.each([
    ["the features arrive between the press and the new page", true],
    ["the features and the new page arrive together", false],
  ])("%s: the old page goes, the new one is shown", async (_, featuresFirst) => {
    const { MotionProvider } = await import("@/components/layout/MotionProvider");
    const { PageTransition } = await import("@/components/layout/PageTransition");
    function Site() {
      const [page, setPage] = useState("old page");
      // As Next's router does it: the new route is a transition.
      const go = () => startTransition(() => { asked.pathname = "/notes"; setPage("new page"); });
      return <MotionProvider><button onClick={go}>router</button><PageTransition><Anchor href="/notes">{page}</Anchor></PageTransition></MotionProvider>;
    }
    const keepHere = (event: Event) => event.preventDefault(); // jsdom cannot navigate
    document.addEventListener("click", keepHere);
    render(<Site />);
    const link = screen.getByText("old page");
    fireEvent.pointerDown(link); // the press asks for the features
    fireEvent.click(link, { button: 0 });
    if (featuresFirst) await settle();
    else await import("@/lib/motion-features");
    fireEvent.click(screen.getByText("router"));
    await settle();
    expect(asked.features).toBe(1);
    await vi.waitFor(() => expect(screen.queryByText("old page")).toBeNull(), { timeout: 8_000 });
    await vi.waitFor(() => expect(screen.getByText("new page").parentElement!.style.opacity).not.toBe("0"), { timeout: 8_000 });
    document.removeEventListener("click", keepHere);
  }, 20_000);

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
