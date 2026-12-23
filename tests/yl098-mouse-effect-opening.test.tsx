// @vitest-environment jsdom
// YL-098: the mouse effect computes only while the opening is on screen. The world is real; its rooms are left out.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExperienceWorld } from "@/components/experience/ExperienceWorld";
import { fluidShared } from "@/components/experience/MouseFluid";
import { evaluateTimeline } from "@/components/experience/timeline";
import type { ExperienceMode, QualityTier } from "@/components/experience/types";
import { mountR3f } from "./helpers/r3f-root";

vi.mock("@/components/experience/GridRoom", () => ({ GridRoom: () => null }));
vi.mock("@/components/experience/PortfolioField", () => ({ PortfolioField: () => null }));
vi.mock("@/components/experience/VisionServicePortal", () => ({ VisionServicePortal: () => null }));
vi.mock("@/components/experience/ValueDioramas", () => ({ ValueDioramas: () => null }));
vi.mock("@/components/experience/ValuesScreen", () => ({ ValuesScreen: () => null }));
vi.mock("@/components/experience/LightformerEnvironment", () => ({ LightformerEnvironment: () => null }));
vi.mock("@/components/experience/opening", async (original) => ({ ...(await original<object>()), OpeningDirector: () => null, OpeningIris: () => null, SceneBackgroundPass: () => null }));
vi.mock("@/components/experience/useShowcaseTextures", () => ({ useShowcaseTextures: () => [] }));
vi.mock("@/components/experience/useWorksCardTextures", () => ({ useWorksCardTextures: () => [] }));

afterEach(() => vi.restoreAllMocks());

const world = (progress: number, mode: ExperienceMode = "desktop", tier: QualityTier = "high") => (
  <ExperienceWorld products={[]} progress={progress} mode={mode} tier={tier} onAssetsSettled={() => {}} />
);
type Renderer = { render: ReturnType<typeof vi.fn> };

describe("the mouse effect and the journey", () => {
  it("runs in the opening, stops with everything it holds after it, and starts again on the way back", async () => {
    const m = await mountR3f(world(0));
    const { render } = m.store.getState().gl as unknown as Renderer;
    const passes = async () => { render.mockClear(); await m.frames(1); return render.mock.calls.length; };
    expect(await passes()).toBeGreaterThan(1);
    expect(fluidShared.texture).not.toBeNull();

    for (const progress of [0.11, 0.3, 0.6, 0.88, 1]) {
      await m.rerender(world(progress));
      expect(await passes(), `only the frame itself is drawn at ${progress}`).toBe(1);
      expect(fluidShared).toEqual({ texture: null, trace: null, mix: 0 });
    }

    await m.rerender(world(0.05));
    expect(await passes()).toBeGreaterThan(1);
    expect(fluidShared.mix).toBe(1);
    await m.unmount();
  });

  it("fades while the works backdrop comes in, so nothing that reads the flow snaps where it stops", async () => {
    expect(evaluateTimeline(0.11, "desktop").world.worksBackdropMix).toBe(1);
    const m = await mountR3f(world(0.07));
    const strength = async (progress: number) => { await m.rerender(world(progress)); await m.frames(1); return fluidShared.mix; };
    expect(await strength(0.07)).toBe(1);
    const half = await strength(0.091);
    expect(half).toBeGreaterThan(0.3);
    expect(half).toBeLessThan(0.7);
    expect(await strength(0.1099)).toBeLessThan(0.001);
    expect(await strength(0.091)).toBe(half);
    await m.unmount();
  });

  it.each([["mobile", "high"], ["desktop", "low"]] as const)("never runs on %s, tier %s", async (mode, tier) => {
    const m = await mountR3f(world(0, mode, tier));
    await m.frames(1);
    expect(fluidShared.texture).toBeNull();
    await m.unmount();
  });

  it("never runs for a person who asked for less motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {} }));
    const m = await mountR3f(world(0));
    await m.frames(1);
    expect(fluidShared.texture).toBeNull();
    await m.unmount();
    vi.unstubAllGlobals();
  });
});
