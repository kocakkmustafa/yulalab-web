// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const instances: { opts: Record<string, unknown>; destroyed: boolean }[] = [];
vi.mock("lenis", () => ({
  default: class {
    opts: Record<string, unknown>;
    destroyed = false;
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      instances.push(this);
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

import { SITE_SMOOTH_LERP, smoothScrollAllowed, startSiteSmoothScroll } from "@/lib/smooth-scroll";

type Listener = () => void;
function fakeWindow(opts: { reduce?: boolean; fine?: boolean } = {}) {
  const state = { reduce: opts.reduce ?? false, fine: opts.fine ?? true };
  const listeners: Listener[] = [];
  const win = {
    document,
    matchMedia: (q: string) => ({
      matches: q.includes("reduced-motion") ? state.reduce : state.fine,
      addEventListener: (_: string, fn: Listener) => listeners.push(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.splice(listeners.indexOf(fn), 1),
    }),
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    // An idle browser: the first view counts as done at once (tests/after-first-view.test.tsx has the wait).
    requestIdleCallback: (cb: () => void) => { cb(); return 1; },
    cancelIdleCallback: () => {},
  } as unknown as Window;
  return { win, state, listeners };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("smooth scroll", () => {
  beforeEach(() => { instances.length = 0; document.body.innerHTML = ""; });
  afterEach(() => { document.body.innerHTML = ""; });

  it("is allowed only with motion allowed, a fine pointer and no experience root", () => {
    expect(smoothScrollAllowed(fakeWindow().win)).toBe(true);
    expect(smoothScrollAllowed(fakeWindow({ reduce: true }).win)).toBe(false);
    expect(smoothScrollAllowed(fakeWindow({ fine: false }).win)).toBe(false);
    expect(smoothScrollAllowed({ document } as unknown as Window)).toBe(false);
    document.body.innerHTML = '<div data-yula-experience="true"></div>';
    expect(smoothScrollAllowed(fakeWindow().win)).toBe(false);
  });

  it("starts one Lenis, destroys it when motion is refused, and restarts on change", async () => {
    const { win, state, listeners } = fakeWindow();
    const stop = startSiteSmoothScroll(win);
    await flush();
    expect(instances).toHaveLength(1);
    expect(instances[0].opts).toMatchObject({ lerp: SITE_SMOOTH_LERP, anchors: false, autoRaf: true });

    state.reduce = true;
    listeners.forEach((fn) => fn());
    expect(instances[0].destroyed).toBe(true);

    state.reduce = false;
    listeners.forEach((fn) => fn());
    await flush();
    expect(instances).toHaveLength(2);

    stop();
    expect(instances[1].destroyed).toBe(true);
    expect(listeners).toHaveLength(0);
  });

  it("yields when the experience root appears in the DOM", async () => {
    const { win } = fakeWindow();
    const stop = startSiteSmoothScroll(win);
    await flush();
    expect(instances[0].destroyed).toBe(false);
    document.body.appendChild(Object.assign(document.createElement("div"), {}));
    document.body.firstElementChild!.setAttribute("data-yula-experience", "true");
    await flush();
    expect(instances[0].destroyed).toBe(true);
    stop();
  });

  it("never starts Lenis if stopped before the chunk resolves", async () => {
    const { win } = fakeWindow();
    startSiteSmoothScroll(win)();
    await flush();
    expect(instances).toHaveLength(0);
  });
});
