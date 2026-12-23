// @vitest-environment jsdom
// YL-018c: ValuesScreen (the slanted values screen) through a real R3F root.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeshBasicMaterial, ShaderMaterial, Texture, TextureLoader, type Mesh } from "three";
import { ValuesScreen } from "@/components/experience/ValuesScreen";
import { evaluateTimeline } from "@/components/experience/timeline";
import { mountR3f } from "./helpers/r3f-root";

afterEach(() => vi.restoreAllMocks());

const meshes = (scene: { children: unknown[] }) => {
  const out: Mesh[] = [];
  (scene as unknown as { traverse: (f: (o: unknown) => void) => void }).traverse((o) => {
    if ((o as Mesh).isMesh) out.push(o as Mesh);
  });
  return out;
};

describe("ValuesScreen", () => {
  it("draws nothing before its section and nothing after it has left", async () => {
    const before = await mountR3f(<ValuesScreen frame={evaluateTimeline(0.5, "desktop")} mode="desktop" />);
    expect(meshes(before.scene())).toHaveLength(0);
    await before.unmount();
    const after = await mountR3f(<ValuesScreen frame={evaluateTimeline(0.95, "desktop")} mode="desktop" />);
    expect(meshes(after.scene())).toHaveLength(0);
    await after.unmount();
  });

  it("while on screen it lays the face out from the camera pose, and mobile differs from desktop", async () => {
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(((_url: string, onLoad: (t: Texture) => void) => {
      const texture = new Texture();
      onLoad(texture);
      return texture;
    }) as never);
    const faceOf = async (mode: "desktop" | "mobile") => {
      const m = await mountR3f(<ValuesScreen frame={evaluateTimeline(0.88, "desktop")} mode={mode} />);
      await m.frames(2);
      const [body, front] = meshes(m.scene());
      const mat = front.material as ShaderMaterial;
      const pos = Array.from((front.geometry.getAttribute("position") as { array: Float32Array }).array);
      const result = { pos, opacity: mat.uniforms.uOpacity.value, mix: mat.uniforms.uMix.value, bodyOpacity: (body.material as MeshBasicMaterial).opacity };
      await m.unmount();
      return result;
    };
    const desktop = await faceOf("desktop");
    const mobile = await faceOf("mobile");
    expect(desktop.opacity).toBe(1);
    expect(desktop.bodyOpacity).toBe(1);
    expect(desktop.mix).toBe(1);
    expect(desktop.pos.some((v) => v !== 0)).toBe(true);
    expect(desktop.pos).not.toEqual(mobile.pos);
  });

  it("fades the screen during the exit window", async () => {
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(() => new Texture());
    const m = await mountR3f(<ValuesScreen frame={evaluateTimeline(0.9075, "desktop")} mode="desktop" />);
    await m.frames(1);
    const front = meshes(m.scene())[1];
    const opacity = (front.material as ShaderMaterial).uniforms.uOpacity.value as number;
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
    await m.unmount();
  });

  it("applies the picture when it loads, frees it on leaving, and drops one that arrives too late", async () => {
    const callbacks: Array<(t: Texture) => void> = [];
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(((_url: string, onLoad: (t: Texture) => void) => {
      callbacks.push(onLoad);
      return new Texture();
    }) as never);
    const frame = evaluateTimeline(0.88, "desktop");
    const m = await mountR3f(<ValuesScreen frame={frame} mode="desktop" />);
    const tex = new Texture();
    const dispose = vi.spyOn(tex, "dispose");
    callbacks[0](tex);
    const mat = meshes(m.scene())[1].material as ShaderMaterial;
    expect(mat.uniforms.uMap.value).toBe(tex);
    expect(tex.generateMipmaps).toBe(false);
    expect(tex.anisotropy).toBe(8);
    const matDispose = vi.spyOn(mat, "dispose");
    await m.unmount();
    expect(dispose).toHaveBeenCalled();
    expect(matDispose).toHaveBeenCalled();

    const late = new Texture();
    const lateDispose = vi.spyOn(late, "dispose");
    callbacks[0](late);
    expect(lateDispose).toHaveBeenCalled();
    expect(mat.uniforms.uMap.value).toBe(tex);
  });
});
