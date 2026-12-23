// @vitest-environment jsdom
// YL-043: the journey asks for no product screens, and nothing stands where their old row was (0.835 to 0.84).
// The world is real; its rooms are left out, so whatever is drawn or asked for here comes from the world itself.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextureLoader, type Mesh } from "three";
import { ExperienceWorld } from "@/components/experience/ExperienceWorld";
import type { ExperienceMode, ExperienceProduct, QualityTier } from "@/components/experience/types";
import { mountR3f } from "./helpers/r3f-root";

vi.mock("@/components/experience/GridRoom", () => ({ GridRoom: () => null }));
vi.mock("@/components/experience/PortfolioField", () => ({ PortfolioField: () => null }));
vi.mock("@/components/experience/VisionServicePortal", () => ({ VisionServicePortal: () => null }));
vi.mock("@/components/experience/ValuesScreen", () => ({ ValuesScreen: () => null }));
vi.mock("@/components/experience/LightformerEnvironment", () => ({ LightformerEnvironment: () => null }));
vi.mock("@/components/experience/opening", async (original) => ({ ...(await original<object>()), OpeningDirector: () => null, OpeningIris: () => null, SceneBackgroundPass: () => null }));

const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal("Image", class { onload = null; onerror = null; set src(value: string) { asked.push(value); } });
  vi.spyOn(TextureLoader.prototype, "load").mockImplementation(((url: string) => { asked.push(url); }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ICON = "/projects/gravita/icon.png";
const products = [{ slug: "gravita", href: "/en/projects/gravita", screenshots: [], claims: [], icon: ICON }] as unknown as ExperienceProduct[];
const world = (progress: number, mode: ExperienceMode, tier: QualityTier) => (
  <ExperienceWorld products={products} progress={progress} mode={mode} tier={tier} onAssetsSettled={() => {}} />
);

describe("product screens in the journey", () => {
  it.each([["desktop", "high"], ["desktop", "low"], ["mobile", "medium"]] as const)("none is asked for or drawn on the whole way, %s, tier %s", async (mode, tier) => {
    const m = await mountR3f(world(0.12, mode, tier));
    for (const progress of [0.3, 0.6, 0.7, 0.705, 0.8, 0.834, 0.8355, 0.837, 0.839, 0.8399, 0.84, 0.86, 0.9, 0.96, 1]) {
      await m.rerender(world(progress, mode, tier));
      await m.frames(1);
      const drawn: Mesh[] = [];
      m.scene().traverse((object: unknown) => { if ((object as Mesh).isMesh) drawn.push(object as Mesh); });
      expect(drawn, `at ${progress}`).toHaveLength(0);
    }
    await m.unmount();
    // The icon of the works card is still asked for, so the list above is not empty by accident.
    expect(asked.some((url) => url.includes("icon.png"))).toBe(true);
    expect(asked.filter((url) => !url.includes("icon.png"))).toEqual([]);
  });

  it("no file of the scene names one", () => {
    const folder = path.resolve(import.meta.dirname, "../src/components/experience");
    const naming = readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(tsx?|css)$/.test(file) && /\/preview-(native|onboarding|written)/.test(readFileSync(path.join(folder, file), "utf8")));
    expect(naming).toEqual([]);
  });
});
