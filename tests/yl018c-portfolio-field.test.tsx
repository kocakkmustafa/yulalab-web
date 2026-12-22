// @vitest-environment jsdom
// YL-018c: PortfolioField (the works cards). What a visitor notices: pictures
// arrive one card at a time, a picture that fails to load is replaced by a
// branded card and the scene still reports "settled", and leaving the page frees
// the textures. Real R3F root, TextureLoader mocked at the network boundary.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { Texture, TextureLoader, type Mesh, type MeshBasicMaterial } from "three";
import { PortfolioField } from "@/components/experience/PortfolioField";
import { SCENE_PRODUCT_COUNT, evaluateTimeline } from "@/components/experience/timeline";
import type { ExperienceProduct } from "@/components/experience/types";
import { mountR3f } from "./helpers/r3f-root";

type Req = { url: string; ok: (t: Texture) => void; fail: () => void };
let requests: Req[] = [];

beforeEach(() => {
  requests = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(TextureLoader.prototype, "load").mockImplementation(((url: string, ok: (t: Texture) => void, _p: unknown, fail: () => void) => {
    requests.push({ url, ok, fail });
  }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const product = (slug: string, extra: Partial<ExperienceProduct> = {}): ExperienceProduct => ({
  slug, name: slug, monogram: slug[0].toUpperCase(), lifecycle: "live", category: "c", tagline: "t", short: "s",
  href: `/p/${slug}`, ctaLabel: "open", lifecycleLabel: "live",
  colors: { primary: "#112233", secondary: "#334455", accent: "#ff00aa", background: "#000000" },
  screenshots: [], claims: [], updatedAt: "2026-12-01", ...extra,
});
const shot = (path: string) => ({ path, sourceBuild: "b1" }) as never;
const picture = (w = 800, h = 400) => { const t = new Texture(); t.image = { width: w, height: h }; return t; };
const advanceMs = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const frame = evaluateTimeline(0.2, "desktop");
const faceMaps = (scene: { traverse: (f: (o: unknown) => void) => void }) => {
  const maps: unknown[] = [];
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh && (mesh.material as MeshBasicMaterial).type === "MeshBasicMaterial") maps.push((mesh.material as MeshBasicMaterial).map);
  });
  return maps;
};

describe("PortfolioField loading", () => {
  const products = [
    product("a", { screenshots: [shot("/projects/a/1.png")] }),
    product("b", { screenshots: [shot("/projects/b/1.png")] }),
    product("c", { screenshots: [shot("/projects/c/1.png")] }),
  ];

  it("at the hero requests no picture in the first 0.9 s, then one card at a time, 100 ms apart, in order", async () => {
    const m = await mountR3f(<PortfolioField products={products} frame={evaluateTimeline(0, "desktop")} mode="desktop" tier="high" />);
    await advanceMs(850);
    expect(requests).toHaveLength(0);
    await advanceMs(100);
    expect(requests.map((r) => r.url)).toEqual(["/projects/a/1.png"]);
    await advanceMs(100);
    expect(requests.map((r) => r.url)).toEqual(["/projects/a/1.png", "/projects/b/1.png"]);
    await advanceMs(100);
    expect(requests.map((r) => r.url)).toEqual(["/projects/a/1.png", "/projects/b/1.png", "/projects/c/1.png"]);
    await m.unmount();
  });

  it("starts with the card in view when the visitor lands inside the works", async () => {
    const m = await mountR3f(<PortfolioField products={products} frame={frame} mode="desktop" tier="high" />);
    await advanceMs(50);
    expect(requests.length).toBeGreaterThanOrEqual(1);
    expect(requests[0].url).toContain("/projects/a/1.png");
    await m.unmount();
  });

  it("shows the picture when it loads and reports settled once every picture is in", async () => {
    const settled = vi.fn();
    const m = await mountR3f(<PortfolioField products={[products[0]]} frame={frame} mode="desktop" tier="high" onAssetsSettled={settled} />);
    await advanceMs(1000);
    expect(requests).toHaveLength(1);
    expect(settled).not.toHaveBeenCalled();
    const tex = picture(800, 400);
    await act(async () => requests[0].ok(tex));
    expect(faceMaps(m.scene())).toContain(tex);
    expect(tex.anisotropy).toBe(8);
    expect(settled).toHaveBeenCalledTimes(1);
    await m.unmount();
  });

  it("replaces a picture that fails to load with the branded card and still lets the scene go on", async () => {
    const settled = vi.fn();
    const m = await mountR3f(<PortfolioField products={[products[0]]} frame={frame} mode="desktop" tier="high" onAssetsSettled={settled} />);
    await advanceMs(1000);
    expect(settled).not.toHaveBeenCalled();
    await act(async () => requests[0].fail());
    const maps = faceMaps(m.scene());
    expect(maps.length).toBeGreaterThan(0);
    expect(maps.every((map) => (map as { isCanvasTexture?: boolean }).isCanvasTexture === true)).toBe(true);
    expect(settled).toHaveBeenCalledTimes(1);
    await m.unmount();
  });

  it("reports settled at once when no card has a picture to wait for", async () => {
    const settled = vi.fn();
    const m = await mountR3f(<PortfolioField products={[product("x"), product("y")]} frame={frame} mode="desktop" tier="high" onAssetsSettled={settled} />);
    await advanceMs(50);
    expect(requests).toHaveLength(0);
    expect(settled).toHaveBeenCalledTimes(1);
    await m.unmount();
  });

  it("frees a loaded picture when the page leaves, and one that arrives after that", async () => {
    const m = await mountR3f(<PortfolioField products={[products[0]]} frame={frame} mode="desktop" tier="high" />);
    await advanceMs(1000);
    const tex = picture();
    await act(async () => requests[0].ok(tex));
    const disposed = vi.spyOn(tex, "dispose");
    await m.unmount();
    expect(disposed).toHaveBeenCalled();
    const late = picture();
    const lateDisposed = vi.spyOn(late, "dispose");
    requests[0].ok(late);
    expect(lateDisposed).toHaveBeenCalled();
  });

  it("builds the shader programs once after the last picture, and a failing compile never breaks the page", async () => {
    const m = await mountR3f(<PortfolioField products={products} frame={frame} mode="desktop" tier="high" />);
    const gl = m.store.getState().gl as unknown as { compileAsync: ReturnType<typeof vi.fn> };
    gl.compileAsync.mockImplementation(() => { throw new Error("isReady of undefined"); });
    await advanceMs(1500);
    expect(gl.compileAsync).toHaveBeenCalledTimes(1);
    expect(m.scene().children[0].visible).toBe(true); // visibility is restored after the failed compile
    await advanceMs(3000);
    expect(gl.compileAsync).toHaveBeenCalledTimes(1);
    await m.unmount();
  });
});

describe("PortfolioField layout", () => {
  it("hides the whole field before its section and shows it inside", async () => {
    const out = await mountR3f(<PortfolioField products={[product("a")]} frame={evaluateTimeline(0, "desktop")} mode="desktop" tier="low" />);
    expect(out.scene().children[0].visible).toBe(false);
    await out.unmount();
    const inside = await mountR3f(<PortfolioField products={[product("a")]} frame={frame} mode="desktop" tier="low" />);
    expect(inside.scene().children[0].visible).toBe(true);
    expect(inside.scene().children[0].userData.skipRefractCapture).toBe(true);
    await inside.unmount();
  });

  it("makes at most one card per scene product, classed by the media it has", async () => {
    const many = Array.from({ length: SCENE_PRODUCT_COUNT + 2 }, (_, i) =>
      product(`p${i}`, i === 0 ? { screenshots: [shot("/s.png")] } : i === 1 ? { developmentPreviews: [shot("/d.png")] } : {}));
    const m = await mountR3f(<PortfolioField products={many} frame={frame} mode="desktop" tier="medium" />);
    const cards = m.scene().children[0].children;
    expect(cards).toHaveLength(SCENE_PRODUCT_COUNT);
    expect(cards[0].userData.mediaClass).toBe("publication");
    expect(cards[1].userData.mediaClass).toBe("dated-development");
    expect(cards[2].userData.mediaClass).toBe("identity");
    await m.unmount();
  });

  it("draws LifeOS and research products without any picture", async () => {
    const m = await mountR3f(
      <PortfolioField products={[product("lifeos"), product("r1", { lifecycle: "research" }), product("r2", { lifecycle: "research" })]} frame={frame} mode="mobile" tier="low" />,
      { width: 390, height: 844, top: 0, left: 0 },
    );
    const cards = m.scene().children[0].children;
    expect(cards.length).toBe(3);
    const count = (o: { traverse: (f: () => void) => void }) => { let n = 0; o.traverse(() => { n += 1; }); return n; };
    const plain = await mountR3f(<PortfolioField products={[product("zz")]} frame={frame} mode="mobile" tier="low" />, { width: 390, height: 844, top: 0, left: 0 });
    const plainCount = count(plain.scene().children[0].children[0]);
    // LifeOS adds its core and research adds the wireframe next to the branded face.
    expect(count(cards[0])).toBeGreaterThan(plainCount);
    expect(count(cards[1])).toBeGreaterThan(plainCount);
    expect(requests).toHaveLength(0);
    await plain.unmount();
    await m.unmount();
  });
});
