// @vitest-environment jsdom
// YL-018a: asset loading (texture hooks), capability probe branches, smooth
// scroll and the small pure helpers of the experience area. Canvas, Image and
// Lenis are stubbed at the boundary; nothing asserts pixels.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Texture } from "three";

const lenis = vi.hoisted(() => ({ ctor: vi.fn(), destroy: vi.fn() }));
vi.mock("lenis", () => ({
  default: class {
    constructor(options: unknown) { lenis.ctor(options); }
    destroy() { lenis.destroy(); }
  },
}));

const fiber = vi.hoisted(() => ({ invalidate: vi.fn() }));
vi.mock("@react-three/fiber", () => fiber);

import { useSmoothScroll, SMOOTH_SCROLL_LERP } from "@/components/experience/useSmoothScroll";
import { useWorksCardTextures, worksCardPath } from "@/components/experience/useWorksCardTextures";
import { presentationImageUrl } from "@/components/experience/useShowcaseTextures";
import {
  detectExperienceCapabilities, detectInitialTier, downgradeTier, supportsWebGL,
} from "@/components/experience/quality";
import { resolveLoaderChars, scheduleAfterLoad } from "@/components/experience/loader";

// ---- Image stub: every src resolves (load) unless listed in `failing` ----
const images = vi.hoisted(() => ({ failing: new Set<string>(), size: { width: 400, height: 300 }, created: [] as string[], held: new Map<string, () => void>(), holding: new Set<string>() }));

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  width = images.size.width;
  height = images.size.height;
  set src(value: string) {
    images.created.push(value);
    const decide = () => (images.failing.has(value) ? this.onerror?.() : this.onload?.());
    if (images.holding.has(value)) images.held.set(value, decide); else queueMicrotask(decide);
  }
}

const ctx2d = { drawImage: vi.fn(), imageSmoothingQuality: "low" };
let getContextImpl: (kind: string) => unknown;

beforeEach(() => {
  images.failing.clear();
  images.created.length = 0;
  images.holding.clear();
  images.held.clear();
  images.size = { width: 400, height: 300 };
  ctx2d.drawImage.mockClear();
  vi.stubGlobal("Image", FakeImage);
  window.Image = FakeImage as never;
  getContextImpl = () => ctx2d;
  HTMLCanvasElement.prototype.getContext = ((kind: string) => getContextImpl(kind)) as never;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  lenis.ctor.mockClear();
  lenis.destroy.mockClear();
});

/** The plain dark ground of YL-085: one black pixel. */
const isDark = (texture: Texture) => String((texture.image as { data?: Uint8Array }).data) === "0,0,0,255";

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const product = (slug: string, extra: Record<string, unknown> = {}) =>
  ({ slug, screenshots: [], claims: [], ...extra }) as never;

describe("works card textures", () => {
  it("picks the first screenshot, else the icon, else nothing", () => {
    expect(worksCardPath(product("a", { screenshots: [{ path: "/s.png" }], icon: "/i.png" }))).toBe("/s.png");
    expect(worksCardPath(product("a", { icon: "/i.png" }))).toBe("/i.png");
    expect(worksCardPath(product("a"))).toBeUndefined();
  });

  it("loads nothing until enabled, then one texture per product (a plain dark one on failure or no picture)", async () => {
    images.failing.add("/bad.png");
    const list = [
      product("ok", { screenshots: [{ path: "/ok.png" }] }),
      product("bad", { screenshots: [{ path: "/bad.png" }] }),
      product("none"),
      product("icon", { icon: "/x/icon.png" }),
    ];
    const { result, rerender } = renderHook(({ on }) => useWorksCardTextures(list, on), { initialProps: { on: false } });
    await settle();
    expect(images.created).toEqual([]);
    expect(result.current).toEqual([]);

    rerender({ on: true });
    await settle();
    expect(images.created).toContain("/ok.png");
    expect(images.created).toContain("/_next/image?url=%2Fx%2Ficon.png&w=640&q=75");
    expect(result.current).toHaveLength(4);
    expect(result.current.map(isDark)).toEqual([false, true, true, false]);
    const dark = result.current[1]!;
    expect(dark.version, "a data texture is sent to the card only when it is marked").toBeGreaterThan(0);
    // the picture is stepped down 128 -> 64 -> 32 -> 24 for each good card
    expect(ctx2d.drawImage).toHaveBeenCalledTimes(8);
  });

  it("gives the plain dark ground for an empty image or a canvas without a 2d context, disposes on reload and unmount", async () => {
    images.size = { width: 0, height: 0 };
    const first = renderHook(() => useWorksCardTextures([product("e", { icon: "/e.png" })], true));
    await settle();
    expect(first.result.current.map(isDark)).toEqual([true]);
    const freed = vi.spyOn(first.result.current[0]!, "dispose");
    first.unmount();
    expect(freed).toHaveBeenCalledTimes(1);

    images.size = { width: 400, height: 300 };
    getContextImpl = () => null;
    const second = renderHook(() => useWorksCardTextures([product("n", { icon: "/n.png" })], true));
    await settle();
    expect(second.result.current.map(isDark)).toEqual([true]);
    second.unmount();

    getContextImpl = () => ctx2d;
    const { result, rerender, unmount } = renderHook(
      ({ list }) => useWorksCardTextures(list, true),
      { initialProps: { list: [product("a", { icon: "/a.png" })] } },
    );
    await settle();
    const firstTexture = result.current[0]!;
    const disposeFirst = vi.spyOn(firstTexture, "dispose");
    rerender({ list: [product("a", { icon: "/a2.png" })] });
    await settle();
    expect(result.current[0]).not.toBe(firstTexture);
    expect(disposeFirst).toHaveBeenCalledTimes(1);
    const disposeSecond = vi.spyOn(result.current[0]!, "dispose");
    unmount();
    expect(disposeSecond).toHaveBeenCalledTimes(1);
  });

  it("drops a result that arrives after the effect was torn down", async () => {
    const { result, unmount } = renderHook(() => useWorksCardTextures([product("a", { icon: "/a.png" })], true));
    unmount();
    await settle();
    expect(images.created.length).toBeGreaterThan(0);
    expect(result.current).toEqual([]);
  });

  it("stands on one dark ground from the start and puts each picture in as it comes, without a new render (YL-085)", async () => {
    images.holding.add("/slow.png");
    let renders = 0;
    const list = [product("a", { icon: "/a.png" }), product("slow", { icon: "/slow.png" }), product("b", { icon: "/b.png" })];
    const { result, unmount } = renderHook(() => { renders += 1; return useWorksCardTextures(list, true); });
    const dark = result.current[1]!;
    expect(result.current.map(isDark), "dark before any picture is in").toEqual([true, true, true]);
    expect(new Set(result.current).size, "one ground for all, sent to the card once").toBe(1);
    const before = renders;
    await settle();
    expect(result.current.map(isDark), "the picture that hangs holds none of the others back").toEqual([false, true, false]);
    const [a, , b] = result.current;
    fiber.invalidate.mockClear();
    await act(async () => { images.held.get("/slow.png")!(); });
    expect(fiber.invalidate, "the scene draws only when asked: the late picture asks").toHaveBeenCalled();
    expect(result.current.map(isDark)).toEqual([false, false, false]);
    expect([result.current[0], result.current[2]], "the others are not made again").toEqual([a, b]);
    expect(renders).toBe(before);
    const freed = vi.fn();
    [dark, ...result.current].forEach((texture) => texture.addEventListener("dispose", freed));
    unmount();
    expect(freed).toHaveBeenCalledTimes(4);
  });

  it("keeps the old picture until the new one is in when the list changes, and frees what falls away", async () => {
    const { result, rerender } = renderHook(({ list }) => useWorksCardTextures(list, true), {
      initialProps: { list: [product("a", { icon: "/a.png" }), product("b", { icon: "/b.png" })] },
    });
    await settle();
    const [a, b] = result.current;
    const freed = [vi.spyOn(a!, "dispose"), vi.spyOn(b!, "dispose")];
    images.holding.add("/a2.png");
    rerender({ list: [product("a", { icon: "/a2.png" })] });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]).toBe(a);
    expect(freed.map((spy) => spy.mock.calls.length)).toEqual([0, 1]);
    await act(async () => { images.held.get("/a2.png")!(); });
    expect(result.current[0]).not.toBe(a);
    expect(freed.map((spy) => spy.mock.calls.length)).toEqual([1, 1]);
  });

  it("makes no texture of a picture that comes after the scene is gone", async () => {
    const { result, unmount } = renderHook(() => useWorksCardTextures([product("a", { icon: "/a.png" })], true));
    unmount();
    await settle();
    expect(result.current).toEqual([]);
    // the late result must not even be turned into textures (they would never be disposed)
    expect(ctx2d.drawImage).not.toHaveBeenCalled();
  });
});

describe("picture addresses", () => {
  it("rewrites only icon.png through the image optimizer", () => {
    expect(presentationImageUrl("/p/icon.png")).toBe("/_next/image?url=%2Fp%2Ficon.png&w=640&q=75");
    expect(presentationImageUrl("/p/shot.png")).toBe("/p/shot.png");
  });
});

describe("smooth scroll", () => {
  it("starts Lenis only when enabled and destroys it on disable, also when it comes too late", async () => {
    const { rerender, unmount } = renderHook(({ on }) => useSmoothScroll(on), { initialProps: { on: false } });
    expect(lenis.ctor).not.toHaveBeenCalled();
    rerender({ on: true });
    await settle();
    expect(lenis.ctor).toHaveBeenCalledWith(expect.objectContaining({ lerp: SMOOTH_SCROLL_LERP, autoRaf: true }));
    rerender({ on: false });
    expect(lenis.destroy).toHaveBeenCalledTimes(1);
    rerender({ on: true });
    await settle();
    unmount();
    expect(lenis.destroy).toHaveBeenCalledTimes(2);
    renderHook(() => useSmoothScroll(true)).unmount();
    await settle();
    expect(lenis.ctor).toHaveBeenCalledTimes(2);
  });
});

describe("WebGL capability probe", () => {
  const set = (target: object, key: string, value: unknown) =>
    Object.defineProperty(target, key, { value, configurable: true, writable: true });

  type Gl = {
    getExtension: (name: string) => unknown;
    getParameter: (p: number) => unknown;
    RENDERER: number;
  };
  const gl = (renderer: unknown, lose = vi.fn()): Gl => ({
    RENDERER: 7937,
    getExtension: (name) =>
      name === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 37446 }
        : name === "WEBGL_lose_context" ? { loseContext: lose } : null,
    getParameter: () => renderer,
  });
  const useGl = (context: unknown) => { getContextImpl = (kind) => (kind === "webgl2" ? context : null); };

  beforeEach(() => {
    window.matchMedia = (() => ({ matches: false })) as never;
    set(window, "devicePixelRatio", 1);
    set(window, "innerWidth", 1440);
    set(window, "innerHeight", 900);
    set(navigator, "hardwareConcurrency", 8);
    set(navigator, "deviceMemory", undefined);
    set(navigator, "connection", undefined);
  });

  it("reports no WebGL when the context is missing or creating it throws", () => {
    useGl(null);
    expect(supportsWebGL()).toBe(false);
    expect(detectExperienceCapabilities()).toEqual({ available: false, software: false, tier: "low" });
    getContextImpl = () => { throw new Error("boom"); };
    expect(supportsWebGL()).toBe(false);
    expect(detectInitialTier()).toBe("low");
  });

  it("releases the probe context after use", () => {
    const lose = vi.fn();
    useGl(gl("Apple GPU", lose));
    expect(supportsWebGL()).toBe(true);
    expect(lose).toHaveBeenCalled();
  });

  it("marks software renderers and keeps them on the low tier", () => {
    for (const name of ["Google SwiftShader", "llvmpipe (LLVM)", "Mesa Offscreen", "Software Rasterizer"]) {
      useGl(gl(name));
      expect(detectExperienceCapabilities()).toEqual({ available: true, software: true, tier: "low" });
    }
    const plain = gl("Apple GPU");
    plain.getExtension = () => null;
    useGl(plain);
    expect(detectExperienceCapabilities().software).toBe(false);
    const nonString = gl(undefined);
    useGl(nonString);
    expect(detectExperienceCapabilities().software).toBe(false);
  });

  it("drops to the low tier for reduced motion, even when matchMedia throws", () => {
    useGl(gl("Apple GPU"));
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce") })) as never;
    expect(detectExperienceCapabilities()).toEqual({ available: true, software: false, tier: "low" });
    window.matchMedia = (() => { throw new Error("no media"); }) as never;
    expect(detectExperienceCapabilities().tier).toBe("high");
    set(window, "matchMedia", undefined);
    expect(detectExperienceCapabilities().tier).toBe("high");
  });

  it("picks low for weak cores or memory, save-data, huge or dense displays and phones", () => {
    useGl(gl("Apple GPU"));
    set(navigator, "hardwareConcurrency", 4);
    expect(detectExperienceCapabilities().tier).toBe("low");
    set(navigator, "hardwareConcurrency", 8);
    set(navigator, "deviceMemory", 4);
    expect(detectExperienceCapabilities().tier).toBe("low");
    set(navigator, "deviceMemory", undefined);
    set(navigator, "connection", { saveData: true });
    expect(detectExperienceCapabilities().tier).toBe("low");
    set(navigator, "connection", { saveData: false });
    set(window, "innerWidth", 800);
    set(window, "innerHeight", 600);
    set(window, "devicePixelRatio", 3.5);
    expect(detectExperienceCapabilities().tier).toBe("low");
    set(window, "innerWidth", 1440);
    set(window, "innerHeight", 900);
    set(window, "devicePixelRatio", 2);
    set(window, "innerWidth", 3000);
    set(window, "innerHeight", 1500);
    expect(detectExperienceCapabilities().tier).toBe("low");
    set(window, "devicePixelRatio", 1);
    set(window, "innerWidth", 390);
    set(window, "innerHeight", 844);
    expect(detectExperienceCapabilities().tier).toBe("low");
  });

  it("separates high from medium on hardware and display, treating unknown values as capable", () => {
    useGl(gl("Apple GPU"));
    expect(detectExperienceCapabilities().tier).toBe("high");
    set(navigator, "hardwareConcurrency", undefined);
    set(navigator, "deviceMemory", undefined);
    expect(detectExperienceCapabilities().tier).toBe("high");
    set(navigator, "hardwareConcurrency", 6);
    expect(detectExperienceCapabilities().tier).toBe("medium");
    set(navigator, "hardwareConcurrency", 8);
    set(navigator, "deviceMemory", 6);
    expect(detectExperienceCapabilities().tier).toBe("medium");
    set(navigator, "deviceMemory", 8);
    set(window, "innerWidth", 1000);
    set(window, "innerHeight", 700);
    expect(detectExperienceCapabilities().tier).toBe("medium");
    set(window, "innerWidth", Number.NaN);
    expect(detectExperienceCapabilities().tier).toBe("medium");
    set(window, "innerWidth", 1440);
    set(window, "innerHeight", 900);
    set(window, "devicePixelRatio", Number.NaN);
    expect(detectExperienceCapabilities().tier).toBe("high");
  });

  it("downgrades one step at a time and never below low", () => {
    expect(downgradeTier("high")).toBe("medium");
    expect(downgradeTier("medium")).toBe("low");
    expect(downgradeTier("low")).toBe("low");
  });
});

describe("loader helpers", () => {
  it("shows nothing before the delay, scrambles unrevealed glyphs and keeps spaces dark", () => {
    expect(resolveLoaderChars("AB", 100).every((c) => c.opacity === 0)).toBe(true);
    expect(resolveLoaderChars("AB", Number.NaN).every((c) => c.opacity === 0)).toBe(true);
    const mid = resolveLoaderChars("A B", 340);
    expect(mid[0].opacity).toBe(1);
    expect(mid[1].opacity).toBe(0);
    expect(mid[2].opacity).toBe(0.3);
    expect(resolveLoaderChars("A B", 2000).map((c) => c.opacity)).toEqual([1, 0, 1]);
  });

  it("runs the start callback after load via idle callback or timer, and can be cancelled", () => {
    vi.useFakeTimers();
    const start = vi.fn();
    const idle = { requestIdleCallback: vi.fn((cb: () => void) => { cb(); return 5; }), cancelIdleCallback: vi.fn() };
    const win = Object.assign(Object.create(window), {
      document: { readyState: "complete" },
      ...idle,
    });
    scheduleAfterLoad(start, win);
    expect(start).toHaveBeenCalledTimes(1);

    const timerStart = vi.fn();
    const noIdle = {
      document: { readyState: "complete" },
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;
    const cancel = scheduleAfterLoad(timerStart, noIdle);
    cancel();
    vi.runAllTimers();
    expect(timerStart).not.toHaveBeenCalled();

    const loading = {
      document: { readyState: "loading" },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
    } as unknown as Window;
    const late = vi.fn();
    scheduleAfterLoad(late, loading);
    expect(loading.addEventListener).toHaveBeenCalledWith("load", expect.any(Function), { once: true });
    vi.useRealTimers();
  });
});
