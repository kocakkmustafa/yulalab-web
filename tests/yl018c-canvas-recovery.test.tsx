// @vitest-environment jsdom
// YL-018c: recovery of ExperienceCanvas. What the visitor notices: the graphics
// context is lost -> the page falls back to the readable document; the wordmark
// file does not load -> same; the tab is hidden and shown -> the scene wakes only
// when visible; the machine is too slow -> one quality step down; leaving the page
// removes every listener. Fiber's Canvas and hooks are replaced at the boundary
// so the lifecycle code runs without WebGL.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  canvas: null as unknown as HTMLCanvasElement,
  gl: null as unknown as { domElement: HTMLCanvasElement; transmissionResolutionScale: number },
  invalidate: vi.fn(),
  frames: [] as Array<{ cb: (state: unknown, delta: number) => void; priority: number }>,
  sdf: null as null | Uint8Array,
  monitor: null as null | { onDecline: () => void; onFallback: () => void },
}));

vi.mock("@react-three/fiber", () => ({
  Canvas: ({ children }: { children: ReactNode }) => <div data-testid="canvas">{children}</div>,
  events: () => ({}),
  unmountComponentAtNode: () => {},
  useFrame: (cb: (state: unknown, delta: number) => void, priority = 0) => { h.frames.length = 0; h.frames.push({ cb, priority }); },
  useThree: (select: (state: unknown) => unknown) => select({ gl: h.gl, invalidate: h.invalidate }),
}));
vi.mock("@react-three/drei", () => ({
  PerformanceMonitor: (props: { children: ReactNode; onDecline: () => void; onFallback: () => void }) => {
    h.monitor = { onDecline: props.onDecline, onFallback: props.onFallback };
    return <>{props.children}</>;
  },
}));
vi.mock("@/components/experience/ExperienceWorld", () => ({
  ExperienceWorld: (props: { onAssetsSettled: () => void }) => <div data-testid="world" data-settle={String(typeof props.onAssetsSettled)} />,
}));
vi.mock("@/components/experience/wordmark-sdf-load", () => ({
  loadWordmarkSdf: () => Promise.resolve(h.sdf),
}));

import { ExperienceCanvas } from "@/components/experience/ExperienceCanvas";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}
beforeEach(() => {
  h.canvas = document.createElement("canvas");
  h.gl = { domElement: h.canvas, transmissionResolutionScale: 1 };
  h.invalidate.mockClear();
  h.frames.length = 0;
  h.sdf = new Uint8Array(1);
  h.monitor = null;
  setVisibility("visible");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const baseProps = () => ({
  products: [] as never,
  progress: 0.01,
  mode: "desktop" as const,
  tier: "high" as const,
  onTierChange: vi.fn(),
  onReady: vi.fn(),
  onContextLost: vi.fn(),
});
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const runFrames = (n: number, delta = 1 / 60) => {
  for (let i = 0; i < n; i += 1) for (const f of h.frames) f.cb({}, delta);
};

describe("ExperienceCanvas recovery", () => {
  it("tells the page when the graphics context is lost and stops the browser's default handling", async () => {
    const props = baseProps();
    render(<ExperienceCanvas {...props} />);
    await settle();
    const event = new Event("webglcontextlost", { cancelable: true });
    h.canvas.dispatchEvent(event);
    expect(props.onContextLost).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("stops listening for a lost context after the canvas leaves", async () => {
    const props = baseProps();
    const view = render(<ExperienceCanvas {...props} />);
    await settle();
    view.unmount();
    h.canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(props.onContextLost).not.toHaveBeenCalled();
  });

  it("falls back to the document when the wordmark file does not load, and never reports ready", async () => {
    h.sdf = null;
    const props = baseProps();
    render(<ExperienceCanvas {...props} />);
    await settle();
    expect(props.onContextLost).toHaveBeenCalledTimes(1);
    runFrames(5);
    expect(props.onReady).not.toHaveBeenCalled();
  });

  it("reports ready once, one frame after the assets are in, and not before the wordmark arrives", async () => {
    const props = baseProps();
    render(<ExperienceCanvas {...props} />);
    // The wordmark promise has not resolved yet: frames run, nothing is reported.
    runFrames(3);
    expect(props.onReady).not.toHaveBeenCalled();
    await settle();
    runFrames(1);
    expect(props.onReady).not.toHaveBeenCalled();
    runFrames(1);
    expect(props.onReady).toHaveBeenCalledTimes(1);
    runFrames(10);
    expect(props.onReady).toHaveBeenCalledTimes(1);
    expect(props.onContextLost).not.toHaveBeenCalled();
  });

  it("wakes the scene when the tab becomes visible, not when it is hidden, and stops after leaving", async () => {
    const props = baseProps();
    const view = render(<ExperienceCanvas {...props} />);
    await settle();
    h.invalidate.mockClear();
    setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.invalidate).not.toHaveBeenCalled();
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.invalidate).toHaveBeenCalledTimes(1);
    view.unmount();
    h.invalidate.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.invalidate).not.toHaveBeenCalled();
  });

  it("keeps the warmup drawing only while the tab is visible", async () => {
    const props = baseProps();
    render(<ExperienceCanvas {...props} />);
    await settle();
    runFrames(3); // ready is reported after the second frame; later frames are only warmup
    expect(props.onReady).toHaveBeenCalledTimes(1);
    h.invalidate.mockClear();
    setVisibility("hidden");
    runFrames(3);
    expect(h.invalidate).not.toHaveBeenCalled();
    setVisibility("visible");
    runFrames(1);
    expect(h.invalidate).toHaveBeenCalled();
  });

  it("steps one quality tier down when the machine is too slow, and not below the lowest", async () => {
    const high = baseProps();
    const view = render(<ExperienceCanvas {...high} />);
    await settle();
    h.monitor!.onDecline();
    expect(high.onTierChange).toHaveBeenCalledWith("medium");
    view.unmount();

    const low = { ...baseProps(), tier: "low" as const };
    render(<ExperienceCanvas {...low} />);
    await settle();
    h.monitor!.onFallback();
    expect(low.onTierChange).not.toHaveBeenCalled();
  });

  it("sets the transmission resolution from the tier", async () => {
    const props = { ...baseProps(), tier: "medium" as const };
    render(<ExperienceCanvas {...props} />);
    await settle();
    expect(h.gl.transmissionResolutionScale).toBe(0.35);
  });
});
