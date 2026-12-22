// @vitest-environment jsdom
// YL-018c: ValueDioramas / ServiceCorridorVisual (the four service values on the
// corridor). Without media it draws four built-in panels; with media it draws one
// plane per picture; it follows the visitor's place in the values, hides when the
// section is not on, and frees geometry when it leaves. Real R3F root.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaneGeometry, Texture, type Group, type Mesh, type MeshBasicMaterial, type ShaderMaterial } from "three";
import { evaluateTimeline } from "@/components/experience/timeline";
import type { QualityTier } from "@/components/experience/types";
import { mountR3f } from "./helpers/r3f-root";

const scanProps = vi.hoisted(() => ({ calls: [] as Array<{ width: number; light: boolean }> }));
vi.mock("@/components/experience/PointScan", () => ({
  PointScan: (props: { width: number; light: boolean }) => { scanProps.calls.push(props); return null; },
}));

import { ServiceCorridorVisual, ValueDioramas } from "@/components/experience/ValueDioramas";

afterEach(() => {
  vi.restoreAllMocks();
  scanProps.calls.length = 0;
});

type Frame = ReturnType<typeof evaluateTimeline>;
const frameAt = (progress: number, patch: { world?: Partial<Frame["world"]>; valueFloat?: number } = {}): Frame => {
  const f = evaluateTimeline(progress, "desktop");
  return { ...f, valueFloat: patch.valueFloat ?? f.valueFloat, world: { ...f.world, ...patch.world } };
};
const picture = (path: string, w = 1600, h = 900) => {
  const t = new Texture();
  t.image = { width: w, height: h };
  t.userData.sourcePath = path;
  return t;
};
const allMeshes = (scene: { traverse: (f: (o: unknown) => void) => void }) => {
  const out: Mesh[] = [];
  scene.traverse((o) => { if ((o as Mesh).isMesh) out.push(o as Mesh); });
  return out;
};
const panelOpacities = (scene: Parameters<typeof allMeshes>[0]) =>
  allMeshes(scene)
    .filter((mesh) => (mesh.material as ShaderMaterial).isShaderMaterial)
    .map((mesh) => (mesh.material as ShaderMaterial).uniforms.uOpacity.value as number);

describe("ValueDioramas without pictures", () => {
  it("is hidden outside the service section and shown inside it", async () => {
    const off = await mountR3f(<ValueDioramas frame={frameAt(0.5, { world: { serviceIn: 0, serviceOut: 0 } })} tier="medium" />);
    expect(off.scene().children[0].visible).toBe(false);
    await off.unmount();
    const gone = await mountR3f(<ValueDioramas frame={frameAt(0.9, { world: { serviceIn: 1, serviceOut: 1 } })} tier="medium" />);
    expect(gone.scene().children[0].visible).toBe(false);
    await gone.unmount();
    const on = await mountR3f(<ValueDioramas frame={frameAt(0.9, { world: { serviceIn: 1, serviceOut: 0 } })} tier="medium" />);
    expect(on.scene().children[0].visible).toBe(true);
    await on.unmount();
  });

  it("draws four panels and lights the one the visitor is on", async () => {
    const at = async (valueFloat: number) => {
      const m = await mountR3f(<ValueDioramas frame={frameAt(0.9, { valueFloat, world: { serviceIn: 1, serviceOut: 0 } })} tier="medium" />);
      await m.frames(1);
      const opacities = panelOpacities(m.scene());
      await m.unmount();
      return opacities;
    };
    const first = await at(0);
    const third = await at(2);
    expect(first).toHaveLength(4);
    expect(first.indexOf(Math.max(...first))).toBe(0);
    expect(third.indexOf(Math.max(...third))).toBe(2);
    expect(Math.max(...first)).toBeGreaterThan(0.9);
    expect(Math.min(...first)).toBeLessThan(0.1);
  });

  it("uses a finer panel on a stronger tier and frees the old panel when the tier changes", async () => {
    const segments = async (tier: QualityTier) => {
      const m = await mountR3f(<ValueDioramas frame={frameAt(0.9, { world: { serviceIn: 1, serviceOut: 0 } })} tier={tier} />);
      const panel = allMeshes(m.scene()).find((mesh) => mesh.geometry instanceof PlaneGeometry && (mesh.geometry.parameters.widthSegments ?? 1) > 1)!;
      const result = (panel.geometry as PlaneGeometry).parameters.widthSegments;
      await m.unmount();
      return result;
    };
    expect(await segments("high")).toBe(48);
    expect(await segments("medium")).toBe(32);
    expect(await segments("low")).toBe(18);

    const frame = frameAt(0.9, { world: { serviceIn: 1, serviceOut: 0 } });
    const m = await mountR3f(<ValueDioramas frame={frame} tier="high" />);
    const panel = allMeshes(m.scene()).find((mesh) => mesh.geometry instanceof PlaneGeometry && (mesh.geometry.parameters.widthSegments ?? 1) > 1)!;
    const freed = vi.fn();
    panel.geometry.addEventListener("dispose", freed);
    await m.rerender(<ValueDioramas frame={frame} tier="low" />);
    expect(freed).toHaveBeenCalled();
    await m.unmount();
  });

  it("leaves out the wire frame and the baseline in the portal copy", async () => {
    const frame = frameAt(0.9, { world: { serviceIn: 1, serviceOut: 0 } });
    const full = await mountR3f(<ServiceCorridorVisual frame={frame} tier="medium" opacity={1} />);
    const portal = await mountR3f(<ServiceCorridorVisual frame={frame} tier="medium" opacity={1} withDioramas={false} />);
    const wires = (scene: Parameters<typeof allMeshes>[0]) => allMeshes(scene).filter((mesh) => (mesh.material as MeshBasicMaterial).wireframe === true).length;
    expect(wires(full.scene())).toBeGreaterThanOrEqual(4);
    expect(wires(portal.scene())).toBe(0);
    expect(allMeshes(portal.scene()).length).toBeLessThan(allMeshes(full.scene()).length);
    await full.unmount();
    await portal.unmount();
  });
});

describe("ValueDioramas with pictures", () => {
  const pics = [picture("/a.png"), picture("/b.png"), picture("/c.png"), picture("/d.png")];
  const frame = (valueFloat: number) => frameAt(0.9, { valueFloat, world: { serviceIn: 1, serviceOut: 0 } });

  it("draws one plane per picture, keeps the source on it, and shows only the ones near the visitor", async () => {
    const m = await mountR3f(<ServiceCorridorVisual frame={frame(0)} tier="medium" opacity={1} mediaTextures={pics} />);
    await m.frames(1);
    const groups = m.scene().children[0].children as Group[];
    expect(groups).toHaveLength(4);
    expect(groups.map((g) => g.userData.sourceMedia)).toEqual(["/a.png", "/b.png", "/c.png", "/d.png"]);
    // mediaFloat 0: planes 0..3 are 0..3 away; the 3.2 limit keeps all of them, the focused one is the brightest.
    const opacity = groups.map((g) => ((g.children[0] as Mesh).material as MeshBasicMaterial).opacity);
    expect(opacity.indexOf(Math.max(...opacity))).toBe(0);
    expect(opacity[0]).toBeGreaterThan(0.9);
    await m.unmount();
  });

  it("hides planes that are more than about three places away", async () => {
    const six = [...pics, picture("/e.png"), picture("/f.png")];
    const m = await mountR3f(<ServiceCorridorVisual frame={frame(0)} tier="medium" opacity={1} mediaTextures={six} />);
    await m.frames(1);
    const groups = m.scene().children[0].children as Group[];
    expect(groups.map((g) => g.visible)).toEqual([true, true, true, true, false, false]);
    await m.unmount();
  });

  it("hides every plane when the section is off, and the last one scans its own picture only outside the portal", async () => {
    const off = await mountR3f(<ServiceCorridorVisual frame={frame(0)} tier="medium" opacity={0} mediaTextures={pics} />);
    await off.frames(1);
    expect(off.scene().children[0].visible).toBe(false);
    for (const g of off.scene().children[0].children as Group[]) expect(g.visible).toBe(false);
    await off.unmount();

    scanProps.calls.length = 0;
    const live = await mountR3f(<ServiceCorridorVisual frame={frame(3)} tier="medium" opacity={1} mediaTextures={pics} />);
    expect(scanProps.calls.length).toBeGreaterThanOrEqual(1);
    expect(scanProps.calls.at(-1)!.width).toBeCloseTo(3.25 * (1600 / 900), 5);
    await live.unmount();
    scanProps.calls.length = 0;
    const portal = await mountR3f(<ServiceCorridorVisual frame={frame(3)} tier="medium" opacity={1} withDioramas={false} mediaTextures={pics} />);
    expect(scanProps.calls).toHaveLength(0);
    await portal.unmount();
  });
});
