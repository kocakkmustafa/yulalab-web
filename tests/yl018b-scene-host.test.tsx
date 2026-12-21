// @vitest-environment jsdom
// YL-018b: scene-to-scene transitions of the persistent SceneHost (journey <->
// content-page backdrop, camera tween, hand-off of ready / failure / tier).
// The canvas, the capability probe and the idle scheduler are mocked at the
// boundary; no pixels are asserted.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { SceneJourney } from "@/components/experience/SceneHost";

const ctl = vi.hoisted(() => ({
  path: "/projects",
  caps: { available: true, software: false, tier: "high" } as { available: boolean; software: boolean; tier: "high" | "medium" | "low" },
  theme: { ready: true, resolved: "dark" },
  scheduled: [] as Array<() => void>,
  cancelled: 0,
  canvas: null as null | Record<string, unknown>,
  toggle: (() => {}) as (j: any) => void, // eslint-disable-line @typescript-eslint/no-explicit-any
}));

vi.mock("@/i18n/navigation", () => ({ usePathname: () => ctl.path }));
vi.mock("@/components/theme/ThemeProvider", () => ({ useTheme: () => ctl.theme }));
vi.mock("@/components/experience/quality", () => ({ detectExperienceCapabilities: () => ctl.caps }));
vi.mock("@/components/experience/loader", () => ({
  scheduleAfterLoad: (cb: () => void) => {
    ctl.scheduled.push(cb);
    return () => { ctl.cancelled += 1; };
  },
}));
vi.mock("next/dynamic", () => ({
  default: () => function MockCanvas(props: Record<string, unknown>) {
    ctl.canvas = props;
    return <div data-testid="canvas" />;
  },
}));

import { SceneHost, useSceneJourney } from "@/components/experience/SceneHost";
import { SCENE_TRANSITION_MS } from "@/components/experience/scene-route";

vi.setConfig({ testTimeout: 30_000 });

function mockMedia(matching: string[]) {
  window.matchMedia = ((query: string) => ({
    matches: matching.includes(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never;
}

const onReady = vi.fn();
const onContextLost = vi.fn();
const onTierChange = vi.fn();
const products = [{ slug: "a" }] as never;
const wallTitles = { a: "A" } as never;

function journeyOf(over: Partial<SceneJourney> = {}): SceneJourney {
  return {
    session: "s1", requested: true, visible: true, sceneOpened: true, progress: 0.6,
    glyphRotation: [1, 2, 3], products, wallTitles, mode: "desktop", tier: "high",
    onReady, onContextLost, onTierChange, ...over,
  };
}

function Journey({ journey }: { journey: SceneJourney }) {
  useSceneJourney(journey);
  return null;
}

// A page that shows or hides a journey, like the home route does.
function Harness({ initial }: { initial: SceneJourney | null }) {
  const [journey, setJourney] = useState(initial);
  ctl.toggle = setJourney;
  return <SceneHost>{journey ? <Journey journey={journey} /> : <p>page</p>}</SceneHost>;
}

const toggle = (j: SceneJourney | null) => ctl.toggle(j);
const flush = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const host = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-scene-host]");
const shown = (c: HTMLElement) => Number(host(c)!.dataset.sceneProgress);
const canvasProps = () => ctl.canvas as {
  onReady: () => void; onContextLost: () => void; onTierChange: (t: string) => void;
  progress: number; ambient: boolean; tier: string; mode: string; sceneOpened: boolean; glyphRotation: number[]; products: unknown[];
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  ctl.path = "/projects";
  ctl.caps = { available: true, software: false, tier: "high" };
  ctl.theme = { ready: true, resolved: "dark" };
  ctl.scheduled = [];
  ctl.cancelled = 0;
  ctl.canvas = null;
  mockMedia([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("SceneHost journey hand-off", () => {
  it("builds the canvas for a requesting journey, and tells the journey once when the scene is ready", () => {
    const { container } = render(<Harness initial={journeyOf()} />);
    const el = host(container)!;
    expect(el.dataset.sceneTone).toBe("journey");
    expect(el.dataset.sceneReady).toBe("false");
    expect(canvasProps().ambient).toBe(true);
    expect(canvasProps().progress).toBe(0.6);
    expect(canvasProps().glyphRotation).toEqual([1, 2, 3]);
    expect(document.documentElement.dataset.scene).toBeUndefined();

    act(() => canvasProps().onReady());
    expect(host(container)!.dataset.sceneReady).toBe("true");
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.scene).toBe("live");

    // the same session is never told twice
    act(() => toggle(journeyOf({ progress: 0.7 })));
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("tells a journey that arrives after the scene is live at once, and a new session again", () => {
    ctl.path = "/";
    const { container } = render(<Harness initial={journeyOf({ session: "s1" })} />);
    act(() => canvasProps().onReady());
    expect(onReady).toHaveBeenCalledTimes(1);
    act(() => toggle(null));
    act(() => toggle(journeyOf({ session: "s2" })));
    expect(onReady).toHaveBeenCalledTimes(2);
    expect(host(container)!.dataset.sceneReady).toBe("true");
  });

  it("does not render a renderer while the journey shows its linear document", () => {
    const { container } = render(<Harness initial={journeyOf({ visible: false })} />);
    expect(host(container)).toBeNull();
    expect(document.documentElement.dataset.scene).toBeUndefined();
  });

  it("does not render before the theme is ready, and not under reduced motion", () => {
    ctl.theme = { ready: false, resolved: "dark" };
    const first = render(<Harness initial={journeyOf()} />);
    expect(host(first.container)).toBeNull();
    first.unmount();

    ctl.theme = { ready: true, resolved: "dark" };
    mockMedia(["(prefers-reduced-motion: reduce)"]);
    const second = render(<Harness initial={journeyOf()} />);
    expect(host(second.container)).toBeNull();
  });

  it("passes the journey's opening flag, mode and products to the canvas, and defaults to opened", () => {
    const { container } = render(<Harness initial={journeyOf({ sceneOpened: false, mode: "mobile" })} />);
    expect(canvasProps().sceneOpened).toBe(false);
    expect(canvasProps().mode).toBe("mobile");
    expect(canvasProps().products).toBe(products);
    act(() => toggle(journeyOf({ sceneOpened: undefined })));
    expect(canvasProps().sceneOpened).toBe(true);
    expect(host(container)).not.toBeNull();
  });
});

describe("SceneHost camera travel between journey and page", () => {
  it("eases from the journey position back to the backdrop pose, then settles", async () => {
    ctl.path = "/";
    const { container } = render(<Harness initial={journeyOf({ progress: 0.6 })} />);
    act(() => canvasProps().onReady());
    expect(shown(container)).toBeCloseTo(0.6, 3);

    // the journey leaves: the scene is kept and travels, it does not cut
    act(() => toggle(null));
    expect(host(container)!.dataset.sceneTone).toBe("page");
    await flush(SCENE_TRANSITION_MS / 2);
    const mid = shown(container);
    expect(mid).toBeGreaterThan(0.05);
    expect(mid).toBeLessThan(0.55);
    await flush(SCENE_TRANSITION_MS);
    expect(shown(container)).toBe(0);
    // and it keeps showing the world behind the page
    expect(host(container)).not.toBeNull();
  });

  it("travels the other way when a journey takes over a live page backdrop", async () => {
    const { container } = render(<Harness initial={null} />);
    act(() => ctl.scheduled[0]());
    act(() => canvasProps().onReady());
    expect(shown(container)).toBe(0);
    act(() => toggle(journeyOf({ progress: 0.8, visible: true })));
    await flush(SCENE_TRANSITION_MS / 2);
    const mid = shown(container);
    expect(mid).toBeGreaterThan(0.05);
    expect(mid).toBeLessThan(0.75);
    await flush(SCENE_TRANSITION_MS);
    expect(shown(container)).toBeCloseTo(0.8, 3);
  });

  it("jumps without travelling when the scene was not ready yet", async () => {
    ctl.path = "/";
    const { container } = render(<Harness initial={journeyOf({ progress: 0.6 })} />);
    act(() => toggle(null));
    expect(shown(container)).toBe(0);
    await flush(50);
    expect(shown(container)).toBe(0);
  });
});

describe("SceneHost failure and tier", () => {
  it("tells the journey when the context is lost, drops the renderer, and warns later journeys at once", () => {
    ctl.path = "/";
    const { container } = render(<Harness initial={journeyOf()} />);
    act(() => canvasProps().onContextLost());
    expect(onContextLost).toHaveBeenCalled();
    expect(host(container)).toBeNull();
    expect(document.documentElement.dataset.scene).toBeUndefined();

    act(() => toggle(null));
    onContextLost.mockClear();
    act(() => toggle(journeyOf({ session: "s2" })));
    expect(onContextLost).toHaveBeenCalled();
    expect(host(container)).toBeNull();
  });

  it("forwards tier changes to the journey and the canvas never recovers a lowered tier", () => {
    ctl.path = "/";
    render(<Harness initial={journeyOf({ tier: "high" })} />);
    act(() => canvasProps().onTierChange("medium"));
    expect(onTierChange).toHaveBeenCalledWith("medium");
    act(() => toggle(null));
    expect(canvasProps().tier).toBe("medium");
    act(() => canvasProps().onTierChange("high"));
    expect(canvasProps().tier).toBe("medium");
    act(() => canvasProps().onTierChange("low"));
    expect(canvasProps().tier).toBe("low");
  });
});

describe("SceneHost content-page backdrop", () => {
  it("asks for the renderer after load on a content page and shows it as a still page backdrop", () => {
    const { container } = render(<SceneHost>x</SceneHost>);
    expect(host(container)).toBeNull();
    expect(ctl.scheduled).toHaveLength(1);
    act(() => ctl.scheduled[0]());
    const el = host(container)!;
    expect(el.dataset.sceneTone).toBe("page");
    expect(canvasProps().ambient).toBe(false);
    expect(canvasProps().progress).toBe(0);
    expect(canvasProps().mode).toBe("desktop");
    expect(canvasProps().sceneOpened).toBe(true);
  });

  it("uses mobile mode on a phone viewport", () => {
    mockMedia(["(max-width: 767px)"]);
    const { container } = render(<SceneHost>x</SceneHost>);
    act(() => { window.dispatchEvent(new Event("pointerdown")); });
    act(() => ctl.scheduled.forEach((cb) => cb()));
    expect(host(container)).not.toBeNull();
    expect(canvasProps().mode).toBe("mobile");
  });

  it("never loads the renderer on quiet legal routes, on the home route, or without usable WebGL", () => {
    for (const [path, caps] of [
      ["/privacy", ctl.caps],
      ["/", ctl.caps],
      ["/projects", { available: false, software: false, tier: "low" as const }],
      ["/projects", { available: true, software: true, tier: "low" as const }],
    ] as const) {
      ctl.path = path;
      ctl.caps = caps;
      const { unmount, container } = render(<SceneHost>x</SceneHost>);
      expect(ctl.scheduled, path).toHaveLength(0);
      expect(host(container), path).toBeNull();
      unmount();
    }
  });

  it("keeps a requested renderer across route changes and falls quiet on a legal page", () => {
    const view = render(<SceneHost>x</SceneHost>);
    act(() => ctl.scheduled[0]());
    ctl.path = "/privacy";
    view.rerender(<SceneHost>y</SceneHost>);
    expect(host(view.container)!.dataset.sceneTone).toBe("quiet");
    ctl.path = "/contact";
    view.rerender(<SceneHost>z</SceneHost>);
    expect(host(view.container)!.dataset.sceneTone).toBe("page");
  });

  it("cancels a pending request when the page goes away", () => {
    const view = render(<SceneHost>x</SceneHost>);
    view.unmount();
    expect(ctl.cancelled).toBeGreaterThan(0);
  });

  it("clears the live marker when the host unmounts", () => {
    const view = render(<Harness initial={journeyOf()} />);
    act(() => canvasProps().onReady());
    expect(document.documentElement.dataset.scene).toBe("live");
    view.unmount();
    expect(document.documentElement.dataset.scene).toBeUndefined();
  });
});
