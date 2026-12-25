// @vitest-environment jsdom
// YL-085: behind the opening card the scene is put up in steps, one drawn frame each, so its start does not hold the page
// in one long piece. The visitor must notice nothing: the card waits for the last step, an opened scene stands whole.
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountR3f } from "./helpers/r3f-root";

const h = vi.hoisted(() => ({ frames: new Map<number, (state: unknown, delta: number) => void>(), next: 0, fake: false }));

vi.mock("@react-three/fiber", async (original) => {
  const real = await original<typeof import("@react-three/fiber")>();
  const { useEffect, useRef } = await import("react");
  const gl = { domElement: document.createElement("canvas"), transmissionResolutionScale: 1, setClearColor: () => {} };
  const state = { gl, scene: {}, invalidate: () => {} };
  function useCollectedFrame(callback: (state: unknown, delta: number) => void) {
    const id = useRef(0);
    if (!id.current) id.current = h.next += 1;
    useEffect(() => { h.frames.set(id.current, callback); });
    useEffect(() => { const own = id.current; return () => { h.frames.delete(own); }; }, []);
  }
  return {
    ...real,
    Canvas: ({ children }: { children: ReactNode }) => <>{children}</>,
    useFrame: ((callback: never, priority: number) => (h.fake ? useCollectedFrame(callback) : real.useFrame(callback, priority))) as typeof real.useFrame,
    useThree: ((select: (s: unknown) => unknown) => (h.fake ? select(state) : real.useThree(select as never))) as typeof real.useThree,
  };
});
vi.mock("@react-three/drei", async (original) => ({ ...(await original<object>()), PerformanceMonitor: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/experience/wordmark-sdf-load", () => ({ loadWordmarkSdf: () => Promise.resolve(new Uint8Array(1)) }));

const part = vi.hoisted(() => (name: string) => function Part() { return <group name={name} />; });
vi.mock("@/components/experience/GridRoom", () => ({ GridRoom: part("room") }));
vi.mock("@/components/experience/VisionServicePortal", () => ({ VisionServicePortal: part("emblem") }));
vi.mock("@/components/experience/PortfolioField", () => ({ PortfolioField: part("works") }));
vi.mock("@/components/experience/ValuesScreen", () => ({ ValuesScreen: () => null }));
vi.mock("@/components/experience/LightformerEnvironment", () => ({ LightformerEnvironment: () => null }));
vi.mock("@/components/experience/MouseFluid", async (original) => ({ ...(await original<object>()), MouseFluid: () => null }));
vi.mock("@/components/experience/CameraRig", () => ({ CameraRig: () => null }));
vi.mock("@/components/experience/useWorksCardTextures", () => ({ useWorksCardTextures: () => [] }));
vi.mock("@/components/experience/opening", async (original) => ({ ...(await original<object>()), OpeningDirector: () => null, OpeningIris: part("iris"), SceneBackgroundPass: part("background") }));

import { ExperienceCanvas } from "@/components/experience/ExperienceCanvas";
import { ExperienceWorld } from "@/components/experience/ExperienceWorld";
import { SCENE_STEPS } from "@/components/experience/scene-steps";

const PARTS = ["room", "emblem", "works", "background", "iris"];

describe("what stands at each step", () => {
  it.each([[1, []], [2, ["room"]], [3, ["room", "emblem"]], [SCENE_STEPS, PARTS], [undefined, PARTS]] as const)("step %s", async (step, expected) => {
    const m = await mountR3f(<ExperienceWorld products={[]} progress={0} mode="desktop" tier="high" step={step} onAssetsSettled={() => {}} />);
    expect(PARTS.filter((name) => m.scene().getObjectByName(name))).toEqual(expected);
    await m.unmount();
  });
});

describe("how the canvas walks through them", () => {
  beforeEach(() => { h.fake = true; h.frames.clear(); vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { cleanup(); h.fake = false; vi.restoreAllMocks(); });

  const props = { products: [], progress: 0, mode: "desktop" as const, tier: "high" as const, onTierChange: () => {}, onContextLost: () => {} };
  const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const frame = () => act(async () => { for (const callback of [...h.frames.values()]) callback({ clock: { elapsedTime: 0 } }, 1 / 60); });
  const standing = (view: { container: HTMLElement }) => PARTS.filter((name) => view.container.querySelector(`group[name="${name}"]`)).length;

  it("adds one step per frame behind the card and is ready only when everything stands", async () => {
    const onReady = vi.fn();
    const view = render(<ExperienceCanvas {...props} sceneOpened={false} onReady={onReady} />);
    await settle();
    expect(standing(view)).toBe(0);
    for (const expected of [1, 2, PARTS.length]) {
      await frame();
      expect(standing(view)).toBe(expected);
      expect(onReady).not.toHaveBeenCalled();
    }
    await frame();
    await frame();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("puts everything up at once without the card, or as soon as the card opens, and never takes it down again", async () => {
    const whole = render(<ExperienceCanvas {...props} sceneOpened onReady={() => {}} />);
    await settle();
    expect(standing(whole)).toBe(PARTS.length);
    whole.unmount();

    const view = render(<ExperienceCanvas {...props} sceneOpened={false} onReady={() => {}} />);
    await settle();
    expect(standing(view)).toBe(0);
    view.rerender(<ExperienceCanvas {...props} sceneOpened onReady={() => {}} />);
    expect(standing(view)).toBe(PARTS.length);
    view.rerender(<ExperienceCanvas {...props} sceneOpened={false} onReady={() => {}} />);
    expect(standing(view)).toBe(PARTS.length);
  });
});
