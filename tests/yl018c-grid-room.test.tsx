// @vitest-environment jsdom
// YL-018c: GridRoom (the room, its wall titles, the works ground picture and the
// HERO wordmark). What matters to a visitor: the titles come in their language,
// a wordmark file that does not load leaves the page working, the works ground
// follows the selected card, and leaving frees the textures. Real R3F root.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { DataTexture, Texture, type CylinderGeometry, type Mesh, type ShaderMaterial } from "three";
import { evaluateTimeline } from "@/components/experience/timeline";
import { fluidShared } from "@/components/experience/MouseFluid";
import { WORDMARK_SDF_SIZE } from "@/components/experience/wordmark-sdf-meta";
import { mountR3f } from "./helpers/r3f-root";

const sdf = vi.hoisted(() => ({ bytes: null as Uint8Array | null, calls: 0 }));
vi.mock("@/components/experience/wordmark-sdf-load", () => ({
  loadWordmarkSdf: () => { sdf.calls += 1; return Promise.resolve(sdf.bytes); },
}));

import { GridRoom } from "@/components/experience/GridRoom";

const labels: string[] = [];
beforeEach(() => {
  labels.length = 0;
  sdf.bytes = null;
  sdf.calls = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
    clearRect() {}, fillText: (text: string) => labels.push(text), fillStyle: "", font: "", textBaseline: "", textAlign: "",
  })) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  fluidShared.texture = null;
  fluidShared.trace = null;
  fluidShared.mix = 0;
});

type Frame = ReturnType<typeof evaluateTimeline>;
const base = evaluateTimeline(0.3, "desktop");
const withWorld = (frame: Frame, world: Partial<Frame["world"]>, rest: Partial<Frame> = {}): Frame => ({ ...frame, ...rest, world: { ...frame.world, ...world } });
const meshes = (scene: { traverse: (f: (o: unknown) => void) => void }) => {
  const out: Mesh[] = [];
  scene.traverse((o) => { if ((o as Mesh).isMesh) out.push(o as Mesh); });
  return out;
};
const room = (scene: Parameters<typeof meshes>[0]) => meshes(scene)[0];
const uniforms = (scene: Parameters<typeof meshes>[0]) => (room(scene).material as ShaderMaterial).uniforms;
const tex = () => new Texture();

describe("GridRoom titles and wordmark", () => {
  it("paints the wall titles in English by default and in the visitor's language when given", async () => {
    const en = await mountR3f(<GridRoom frame={base} tier="high" />);
    expect(labels).toEqual(expect.arrayContaining(["WORKS", "SERVICE"]));
    await en.unmount();
    labels.length = 0;
    const tr = await mountR3f(<GridRoom frame={base} tier="high" wallTitles={{ works: "ÇALIŞMALAR", service: "HİZMET" }} />);
    expect(labels).toEqual(expect.arrayContaining(["ÇALIŞMALAR", "HİZMET"]));
    expect(labels).not.toContain("WORKS");
    await tr.unmount();
  });

  it("copies the wordmark file into the texture, flipped, when it loads", async () => {
    const { width, height } = WORDMARK_SDF_SIZE;
    const bytes = new Uint8Array(width * height);
    bytes.fill(200, 0, width); // first row of the file
    sdf.bytes = bytes;
    const m = await mountR3f(<GridRoom frame={base} tier="high" />);
    await act(async () => { await Promise.resolve(); });
    const wordmark = meshes(m.scene()).map((mesh) => (mesh.material as { map?: Texture }).map).find((map) => map instanceof DataTexture) as DataTexture;
    const data = wordmark.image.data as Uint8Array;
    expect(data[0]).toBe(0);
    expect(data[(height - 1) * width]).toBe(200);
    await m.unmount();
  });

  it("keeps a blank wordmark and carries on when the file does not load", async () => {
    sdf.bytes = null;
    const m = await mountR3f(<GridRoom frame={base} tier="high" />);
    await act(async () => { await Promise.resolve(); });
    expect(sdf.calls).toBe(1);
    const wordmark = meshes(m.scene()).map((mesh) => (mesh.material as { map?: Texture }).map).find((map) => map instanceof DataTexture) as DataTexture;
    expect((wordmark.image.data as Uint8Array).every((v) => v === 0)).toBe(true);
    await m.frames(2);
    expect(room(m.scene()).visible).toBe(true);
    await m.unmount();
  });
});

describe("GridRoom room geometry and uniforms", () => {
  it("uses a coarser wall on lighter tiers", async () => {
    const seg = async (tier: "high" | "medium" | "low") => {
      const m = await mountR3f(<GridRoom frame={base} tier={tier} />);
      const g = room(m.scene()).geometry as CylinderGeometry;
      const result = [g.parameters.radialSegments, g.parameters.heightSegments];
      await m.unmount();
      return result;
    };
    expect(await seg("high")).toEqual([112, 24]);
    expect(await seg("medium")).toEqual([72, 24]);
    expect(await seg("low")).toEqual([40, 12]);
  });

  it("shows the SERVICE title only through the dark-return window, and the blade only while it rises", async () => {
    const at = async (progress: number, world: Partial<Frame["world"]> = {}) => {
      const frame = withWorld(evaluateTimeline(progress, "desktop"), world);
      const m = await mountR3f(<GridRoom frame={frame} tier="medium" />);
      await m.frames(1);
      const mix = uniforms(m.scene()).uServiceTitleMix.value as number;
      const all = meshes(m.scene());
      const blade = all[all.length - 1];
      const result = { mix, bladeVisible: blade.visible };
      await m.unmount();
      return result;
    };
    expect((await at(0.5)).mix).toBe(0);
    expect((await at(0.8)).mix).toBeGreaterThan(0.99);
    expect((await at(0.9)).mix).toBe(0);
    expect((await at(0.5, { bladeProgress: 0.5 })).bladeVisible).toBe(true);
    expect((await at(0.5, { bladeProgress: 0 })).bladeVisible).toBe(false);
    expect((await at(0.9, { bladeProgress: 0.5 })).bladeVisible).toBe(false);
  });

  it("feeds the mouse flow to the ground only while the fluid has a texture", async () => {
    const m = await mountR3f(<GridRoom frame={base} tier="medium" />);
    await m.frames(1);
    expect(uniforms(m.scene()).uFluidMix.value).toBe(0);
    fluidShared.texture = tex();
    fluidShared.mix = 0.6;
    await m.frames(1);
    expect(uniforms(m.scene()).uFluidMix.value).toBe(0.6);
    expect(uniforms(m.scene()).uFluid.value).toBe(fluidShared.texture);
    await m.unmount();
  });

  it("fades the room out into the closing drawing", async () => {
    const open = await mountR3f(<GridRoom frame={withWorld(base, { roomOpacity: 1, closingDraw: 0, whiteMix: 0, worksBackdropMix: 0 })} tier="medium" />);
    await open.frames(1);
    expect(uniforms(open.scene()).uOpacity.value).toBe(1);
    await open.unmount();
    const closing = await mountR3f(<GridRoom frame={withWorld(base, { roomOpacity: 1, closingDraw: 0.7, whiteMix: 0, worksBackdropMix: 0 })} tier="medium" />);
    await closing.frames(1);
    expect(uniforms(closing.scene()).uOpacity.value).toBeCloseTo(0, 5);
    await closing.unmount();
  });
});

describe("GridRoom works ground picture", () => {
  const cards = [tex(), tex(), tex()];
  const worksFrame = (productFloat: number) => withWorld(base, { worksBackdropMix: 1 }, { productFloat });

  it("shows the selected card's picture, and blends from the old one over 2 s when the selection changes", async () => {
    const m = await mountR3f(<GridRoom frame={worksFrame(0)} tier="medium" worksTextures={cards} />);
    await m.frames(1);
    const u = () => uniforms(m.scene());
    expect(u().uWorksTexA.value).toBe(cards[0]);
    expect(u().uWorksMix.value).toBe(1);

    await m.rerender(<GridRoom frame={worksFrame(2)} tier="medium" worksTextures={cards} />);
    await m.frames(1, 16);
    expect(u().uWorksTexA.value).toBe(cards[2]);
    expect(u().uWorksTexB.value).toBe(cards[0]);
    const early = u().uWorksAnim.value as number;
    expect(early).toBeLessThan(0.5);
    await m.frames(1, 1000);
    const mid = u().uWorksAnim.value as number;
    expect(mid).toBeGreaterThan(early);
    expect(mid).toBeLessThan(1);
    await m.frames(1, 1500);
    expect(u().uWorksAnim.value).toBeCloseTo(1, 5);
    await m.unmount();
  });

  // YL-085 (question 58): dark until the picture is in, then the same 2 s blend; the list is filled in place.
  const dark = () => new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);

  it("stands dark while the picture hangs, and fades it in when it comes", async () => {
    const ground = dark();
    const list: Texture[] = [ground, ground];
    const m = await mountR3f(<GridRoom frame={worksFrame(0)} tier="medium" worksTextures={list} />);
    await m.frames(1);
    const u = () => uniforms(m.scene());
    expect(u().uWorksTexA.value).toBe(ground);
    expect(u().uWorksMix.value).toBe(1);
    const picture = tex();
    list[0] = picture;
    await m.frames(1, 16);
    expect(u().uWorksTexA.value).toBe(picture);
    expect(u().uWorksTexB.value, "it comes out of the dark").toBe(ground);
    expect(u().uWorksAnim.value).toBeLessThan(0.05);
    await m.frames(1, 2100);
    expect(u().uWorksAnim.value).toBeCloseTo(1, 5);
    expect(u().uWorksTexB.value).toBe(picture);
    await m.unmount();
  });

  it("lets a running blend end before a picture that came during it is put in", async () => {
    const ground = dark();
    const list: Texture[] = [tex(), ground, ground];
    const m = await mountR3f(<GridRoom frame={worksFrame(0)} tier="medium" worksTextures={list} />);
    await m.frames(1);
    const u = () => uniforms(m.scene());
    await m.rerender(<GridRoom frame={worksFrame(1)} tier="medium" worksTextures={list} />);
    await m.frames(1, 16);
    const picture = tex();
    list[1] = picture;
    await m.frames(1, 300);
    expect(u().uWorksTexA.value, "not in one step in the middle of the blend").toBe(ground);
    expect(u().uWorksTexB.value).toBe(list[0]);
    await m.frames(1, 2000);
    expect(u().uWorksTexA.value).toBe(picture);
    expect(u().uWorksTexB.value).toBe(ground);
    expect(u().uWorksAnim.value).toBeLessThan(0.05);
    // The visitor goes on while that fade runs: the side that goes keeps what it showed.
    await m.rerender(<GridRoom frame={worksFrame(2)} tier="medium" worksTextures={list} />);
    await m.frames(1, 16);
    expect(u().uWorksTexA.value).toBe(ground);
    expect(u().uWorksTexB.value).toBe(picture);
    await m.unmount();
  });

  it("leaves the side that goes as it is when its own picture comes during the blend", async () => {
    const ground = dark();
    const list: Texture[] = [ground, tex()];
    const m = await mountR3f(<GridRoom frame={worksFrame(0)} tier="medium" worksTextures={list} />);
    await m.frames(1);
    await m.rerender(<GridRoom frame={worksFrame(1)} tier="medium" worksTextures={list} />);
    await m.frames(1, 16);
    list[0] = tex();
    await m.frames(1, 100);
    expect(uniforms(m.scene()).uWorksTexA.value).toBe(list[1]);
    expect(uniforms(m.scene()).uWorksTexB.value).toBe(ground);
    await m.unmount();
  });

  it("puts a picture in at once while the wall is not seen: nothing blends later", async () => {
    const list: Texture[] = [dark()];
    const away = withWorld(base, { worksBackdropMix: 0 }, { productFloat: 0 });
    const m = await mountR3f(<GridRoom frame={away} tier="medium" worksTextures={list} />);
    await m.frames(1);
    const picture = tex();
    list[0] = picture;
    await m.frames(1, 16);
    expect(uniforms(m.scene()).uWorksTexA.value).toBe(picture);
    await m.rerender(<GridRoom frame={worksFrame(0)} tier="medium" worksTextures={list} />);
    await m.frames(1, 16);
    expect(uniforms(m.scene()).uWorksTexB.value).toBe(picture);
    expect(uniforms(m.scene()).uWorksAnim.value).toBeCloseTo(1, 5);
    await m.unmount();
  });

  it("shows no works picture while a card's picture has not arrived, and none without cards", async () => {
    const m = await mountR3f(<GridRoom frame={worksFrame(0)} tier="medium" worksTextures={[null, null]} />);
    await m.frames(1);
    expect(uniforms(m.scene()).uWorksTexA.value).toBeNull();
    expect(uniforms(m.scene()).uWorksMix.value).toBe(0);
    await m.unmount();
    const none = await mountR3f(<GridRoom frame={worksFrame(0)} tier="medium" />);
    await none.frames(1);
    expect(uniforms(none.scene()).uWorksMix.value).toBe(0);
    await none.unmount();
  });
});

describe("GridRoom cleanup", () => {
  it("frees its materials and textures when the page leaves", async () => {
    const m = await mountR3f(<GridRoom frame={base} tier="medium" />);
    const material = room(m.scene()).material as ShaderMaterial;
    const materialDispose = vi.spyOn(material, "dispose");
    const textureDispose = vi.spyOn(Texture.prototype, "dispose");
    await m.unmount();
    expect(materialDispose).toHaveBeenCalled();
    // yula wordmark, works title, service title
    expect(textureDispose.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
