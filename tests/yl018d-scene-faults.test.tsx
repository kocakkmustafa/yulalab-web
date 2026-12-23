// @vitest-environment jsdom
// YL-018d: five faults of the opening scene, each through a real R3F root with a
// fake renderer. Pictures are answered by hand at the TextureLoader boundary.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { DataTexture, Texture, TextureLoader, WebGLRenderTarget, type Group, type Mesh, type MeshBasicMaterial, type ShaderMaterial } from "three";
import { GridRoom } from "@/components/experience/GridRoom";
import { MouseFluid, fluidShared } from "@/components/experience/MouseFluid";
import { PortfolioField } from "@/components/experience/PortfolioField";
import { ServiceCorridorVisual } from "@/components/experience/ValueDioramas";
import { ValuesScreen } from "@/components/experience/ValuesScreen";
import { evaluateTimeline } from "@/components/experience/timeline";
import type { ExperienceProduct } from "@/components/experience/types";
import { mountR3f } from "./helpers/r3f-root";

vi.mock("@/components/experience/wordmark-sdf-load", () => ({ loadWordmarkSdf: () => Promise.resolve(null) }));

type Req = { url: string; ok: (t: Texture) => void; fail: () => void };
let requests: Req[] = [];

beforeEach(() => {
  requests = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(TextureLoader.prototype, "load").mockImplementation(((url: string, ok: Req["ok"], _p: unknown, fail?: Req["fail"]) => {
    // Without an error handler a failed picture is silence, as in the browser.
    requests.push({ url, ok, fail: fail ?? (() => {}) });
  }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(fluidShared, { texture: null, trace: null, mix: 0 });
});

const advanceMs = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const picture = (width = 800, height = 400) => { const t = new Texture(); t.image = { width, height }; return t; };
const meshes = (scene: { traverse: (f: (o: unknown) => void) => void }) => {
  const out: Mesh[] = [];
  scene.traverse((o) => { if ((o as Mesh).isMesh) out.push(o as Mesh); });
  return out;
};
const freed = (resource: { addEventListener: (type: "dispose", f: () => void) => void }) => {
  const spy = vi.fn();
  resource.addEventListener("dispose", spy);
  return spy;
};

describe("PortfolioField: ready when the cards load one after another", () => {
  const shot = (path: string) => ({ path, sourceBuild: "b1" }) as never;
  const product = (slug: string, extra: Partial<ExperienceProduct>): ExperienceProduct => ({
    slug, name: slug, monogram: "M", lifecycle: "live", category: "c", tagline: "t", short: "s", href: `/p/${slug}`,
    ctaLabel: "open", lifecycleLabel: "live", screenshots: [], claims: [], updatedAt: "2026-12-01",
    colors: { primary: "#112233", secondary: "#334455", accent: "#ff00aa", background: "#000000" }, ...extra,
  });
  const frame = evaluateTimeline(0.2, "desktop");
  const field = (products: ExperienceProduct[], settled: () => void) => (
    <PortfolioField products={products} frame={frame} mode="desktop" tier="high" onAssetsSettled={settled} />
  );
  const answer = (from: number, to?: number) => act(async () => { requests.slice(from, to).forEach((r) => r.ok(picture())); });

  it("reports settled when a slow first card overlaps the request of the later ones", async () => {
    const settled = vi.fn();
    const products = ["a", "b", "c", "d", "e"].map((slug) => product(slug, { screenshots: [shot(`/${slug}/1.png`), shot(`/${slug}/2.png`)] }));
    const m = await mountR3f(field(products, settled));
    await advanceMs(50);
    const early = requests.length;
    expect(early).toBeGreaterThan(1);
    expect(early).toBeLessThan(10);
    await answer(1); // everything in view but one picture
    expect(settled).not.toHaveBeenCalled();
    await advanceMs(2000); // the remaining cards ask for theirs
    expect(requests).toHaveLength(10);
    await answer(0, 1);
    expect(settled).not.toHaveBeenCalled(); // the later cards are still on their way
    await answer(early);
    expect(settled).toHaveBeenCalledTimes(1);
    await m.unmount();
  });

  it("does not count a card's old picture for its new one", async () => {
    const settled = vi.fn();
    const m = await mountR3f(field([product("a", { developmentPreviews: [shot("/old.png")] })], settled));
    await answer(0);
    expect(settled).toHaveBeenCalledTimes(1);
    await m.rerender(field([product("a", { developmentPreviews: [shot("/new.png")] })], settled));
    expect(requests.map((r) => r.url)).toEqual(["/old.png", "/new.png"]);
    expect(settled).toHaveBeenCalledTimes(1);
    await answer(1);
    expect(settled).toHaveBeenCalledTimes(2);
    await m.unmount();
  });
});

describe("ValuesScreen: no picture yet, or none at all", () => {
  it("shows its own colour bands while the picture is on its way, then the picture, in a new frame", async () => {
    const m = await mountR3f(<ValuesScreen frame={evaluateTimeline(0.88, "desktop")} mode="desktop" />);
    const invalidate = vi.fn();
    await act(async () => { m.store.setState({ invalidate }); });
    const uniforms = (meshes(m.scene())[1].material as ShaderMaterial).uniforms;
    await m.frames(2);
    expect(uniforms.uMix.value).toBe(0); // 0 = colour bands only
    expect(uniforms.uOpacity.value).toBe(1);
    invalidate.mockClear();
    await act(async () => requests.at(-1)!.ok(picture()));
    expect(invalidate).toHaveBeenCalled();
    await m.frames(1);
    expect(uniforms.uMix.value).toBe(1); // 1 = picture only
    await m.unmount();
  });

  it("keeps the screen's own colour bands instead of an empty dark picture", async () => {
    const m = await mountR3f(<ValuesScreen frame={evaluateTimeline(0.88, "desktop")} mode="desktop" />);
    const uniforms = (meshes(m.scene())[1].material as ShaderMaterial).uniforms;
    await m.frames(1);
    await act(async () => requests.at(-1)!.fail());
    await m.frames(1);
    expect(uniforms.uMix.value).toBe(0); // 0 = colour bands only
    expect(uniforms.uOpacity.value).toBe(1);
    await m.unmount();
  });
});

describe("MouseFluid: graphics memory", () => {
  it("frees every render target when it is switched off, and starts again when switched on", async () => {
    const targets = new Set<WebGLRenderTarget>();
    const m = await mountR3f(<MouseFluid active />);
    const gl = m.store.getState().gl as unknown as { setRenderTarget: ReturnType<typeof vi.fn> };
    await m.frames(2);
    for (const [target] of gl.setRenderTarget.mock.calls) if (target instanceof WebGLRenderTarget) targets.add(target);
    expect(targets.size).toBeGreaterThanOrEqual(6);
    const spies = [...targets].map(freed);
    const first = fluidShared.texture;

    await m.rerender(<MouseFluid active={false} />);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(fluidShared).toEqual({ texture: null, trace: null, mix: 0 });
    await m.frames(2);
    expect(fluidShared.texture).toBeNull();

    await m.rerender(<MouseFluid active />);
    await m.frames(1);
    expect(fluidShared.texture).not.toBeNull();
    expect(fluidShared.texture).not.toBe(first);
    expect(fluidShared.mix).toBe(1);
    await m.unmount();
    expect(fluidShared.texture).toBeNull();
  });
});

describe("GridRoom: a language change", () => {
  it("frees only the wall title that changed; leaving frees the rest", async () => {
    const room = (works: string) => <GridRoom frame={evaluateTimeline(0.3, "desktop")} tier="high" wallTitles={{ works, service: "SERVICE" }} />;
    const m = await mountR3f(room("WORKS"));
    const all = meshes(m.scene());
    const wordmark = all.map((mesh) => (mesh.material as MeshBasicMaterial).map).find((map) => map instanceof DataTexture)!;
    const blade = all.map((mesh) => mesh.material as ShaderMaterial).find((material) => material.uniforms?.uRise)!;
    const wall = all[0].material as ShaderMaterial;
    const kept = [wordmark, blade, wall.uniforms.uServiceTitle.value as Texture].map(freed);
    const replaced = [wall, wall.uniforms.uWorksTitle.value as Texture].map(freed);

    await m.rerender(room("ARBEITEN"));
    expect(meshes(m.scene())[0].material).not.toBe(wall);
    for (const spy of replaced) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of kept) expect(spy).not.toHaveBeenCalled();

    await m.unmount();
    for (const spy of kept) expect(spy).toHaveBeenCalled();
  });
});

describe("ServiceCorridorVisual: an empty picture", () => {
  it.each([["no image", null], ["an image without size", { width: 0, height: 0 }]])("leaves out the panel with %s and keeps the others", async (_label, image) => {
    const good = picture();
    good.userData.sourcePath = "/good.png";
    const empty = new Texture();
    empty.image = image as never;
    const frame = evaluateTimeline(0.75, "desktop");
    const m = await mountR3f(<ServiceCorridorVisual frame={frame} tier="medium" opacity={1} mediaTextures={[good, empty]} />);
    await m.frames(1);
    const panels = m.scene().children[0].children as Group[];
    expect(panels.map((panel) => panel.userData.sourceMedia)).toEqual(["/good.png"]);
    await m.unmount();
  });
});
