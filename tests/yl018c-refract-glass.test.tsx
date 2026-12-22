// @vitest-environment jsdom
// YL-018c: RefractGlass copy-of-the-frame step, driven through the mesh's real
// onBeforeRender with a fake renderer.
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoxGeometry, WebGLRenderTarget, type Mesh, type ShaderMaterial } from "three";
import { RefractGlass } from "@/components/experience/RefractGlass";
import { fluidShared } from "@/components/experience/MouseFluid";
import { openingShared } from "@/components/experience/opening";
import { mountR3f } from "./helpers/r3f-root";

afterEach(() => {
  vi.restoreAllMocks();
  fluidShared.texture = null;
  fluidShared.mix = 0;
  openingShared.glyphOpacity = 1;
});

function drawer(opts: { target?: unknown; webgl2?: boolean; w?: number; h?: number } = {}) {
  const gl: Record<string, unknown> = {
    DRAW_FRAMEBUFFER_BINDING: 1, READ_FRAMEBUFFER: 2, DRAW_FRAMEBUFFER: 3, COLOR_BUFFER_BIT: 4, LINEAR: 5,
    getParameter: vi.fn(() => "dest"),
    bindFramebuffer: vi.fn(),
  };
  if (opts.webgl2 !== false) gl.blitFramebuffer = vi.fn();
  const size = { w: opts.w ?? 800, h: opts.h ?? 600 };
  const renderer = {
    getRenderTarget: () => opts.target ?? null,
    getContext: () => gl,
    getDrawingBufferSize: (v: { set: (a: number, b: number) => void }) => v.set(size.w, size.h),
    setRenderTarget: vi.fn(),
  };
  return { gl, renderer, size };
}

async function mount(props: Partial<Parameters<typeof RefractGlass>[0]> = {}) {
  const m = await mountR3f(<RefractGlass geometry={new BoxGeometry()} opacity={0.8} visible {...props} />);
  let mesh!: Mesh;
  m.scene().traverse((o) => { if ((o as Mesh).isMesh) mesh = o as Mesh; });
  return { m, mesh, mat: mesh.material as ShaderMaterial };
}
const run = (mesh: Mesh, renderer: unknown) => (mesh.onBeforeRender as unknown as (r: unknown) => void)(renderer);

describe("RefractGlass", () => {
  it("copies the drawn frame 1:1 into a texture and restores the default framebuffer", async () => {
    const { m, mesh, mat } = await mount();
    const d = drawer();
    run(mesh, d.renderer);
    expect(d.gl.blitFramebuffer).toHaveBeenCalledWith(0, 0, 800, 600, 0, 0, 800, 600, 4, 5);
    expect(mat.uniforms.uBackground.value).not.toBeNull();
    expect(mat.uniforms.uResolution.value.x).toBe(800);
    expect(mat.uniforms.uResolution.value.y).toBe(600);
    expect(d.renderer.setRenderTarget).toHaveBeenLastCalledWith(null);
    expect(d.gl.bindFramebuffer).toHaveBeenLastCalledWith(3, null);
    await m.unmount();
  });

  it("leaves the frame alone for offscreen passes and for a context without blit", async () => {
    const { m, mesh, mat } = await mount();
    const off = drawer({ target: {} });
    run(mesh, off.renderer);
    expect(off.gl.blitFramebuffer).not.toHaveBeenCalled();
    expect(off.renderer.setRenderTarget).not.toHaveBeenCalled();
    const old = drawer({ webgl2: false });
    run(mesh, old.renderer);
    expect(old.renderer.setRenderTarget).not.toHaveBeenCalled();
    expect(mat.uniforms.uBackground.value).toBeNull();
    await m.unmount();
  });

  it("makes a new texture and frees the old one when the drawing buffer changes size", async () => {
    const { m, mesh, mat } = await mount();
    const d = drawer();
    run(mesh, d.renderer);
    const first = mat.uniforms.uBackground.value;
    run(mesh, d.renderer);
    expect(mat.uniforms.uBackground.value).toBe(first);
    const disposed = vi.spyOn(WebGLRenderTarget.prototype, "dispose");
    d.size.w = 1000;
    run(mesh, d.renderer);
    expect(disposed).toHaveBeenCalled();
    expect(mat.uniforms.uBackground.value).not.toBe(first);
    expect(mat.uniforms.uResolution.value.x).toBe(1000);
    await m.unmount();
  });

  it("fades with the opening in the hero only, and takes the fluid only when there is one", async () => {
    openingShared.glyphOpacity = 0.5;
    fluidShared.mix = 0.7; // no texture: the mix must still read 0
    const hero = await mount({ inHero: true, opacity: 0.8 });
    run(hero.mesh, drawer().renderer);
    expect(hero.mat.uniforms.uOpacity.value).toBeCloseTo(0.4, 5);
    expect(hero.mat.uniforms.uFluidMix.value).toBe(0);
    await hero.m.unmount();

    const other = await mount({ inHero: false, opacity: 0.8 });
    fluidShared.texture = {} as never;
    fluidShared.mix = 0.7;
    run(other.mesh, drawer().renderer);
    expect(other.mat.uniforms.uOpacity.value).toBeCloseTo(0.8, 5);
    expect(other.mat.uniforms.uFluidMix.value).toBe(0.7);
    await other.m.unmount();
  });

  it("writes depth only while mostly opaque, and frees texture and material on leaving", async () => {
    const { m, mesh, mat } = await mount({ opacity: 0.5 });
    expect(mat.depthWrite).toBe(false);
    await m.rerender(<RefractGlass geometry={mesh.geometry} opacity={0.9} visible={false} />);
    expect(mat.depthWrite).toBe(true);
    expect(mesh.visible).toBe(false);
    run(mesh, drawer().renderer);
    expect(mat.uniforms.uBackground.value).not.toBeNull();
    const targetDisposed = vi.spyOn(WebGLRenderTarget.prototype, "dispose");
    const matDisposed = vi.spyOn(mat, "dispose");
    await m.unmount();
    expect(matDisposed).toHaveBeenCalled();
    expect(targetDisposed).toHaveBeenCalledTimes(1);
  });
});
