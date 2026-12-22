// @vitest-environment jsdom
// YL-018c: the opening clock, the backdrop pass the iris samples, and the iris
// overlay, through a real R3F root (fake renderer, frames driven by hand).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mesh, ShaderMaterial } from "three";
import {
  OPENING_DOLLY_END_SECONDS,
  OpeningDirector,
  OpeningIris,
  SceneBackgroundPass,
  openingShared,
  sceneBackgroundShared,
} from "@/components/experience/opening";
import { mountR3f } from "./helpers/r3f-root";

const settled = { rawTime: OPENING_DOLLY_END_SECONDS, progress: 1, eased: 1, glyphOpacity: 1, scale: 1 };
beforeEach(() => Object.assign(openingShared, settled));
afterEach(() => vi.restoreAllMocks());

describe("OpeningDirector", () => {
  it("holds everything closed until the scene opens, then plays the clock once to its end", async () => {
    const m = await mountR3f(<OpeningDirector sceneOpened={false} />);
    await m.frames(3);
    expect(openingShared.rawTime).toBe(0);
    expect(openingShared.progress).toBe(0);
    expect(openingShared.glyphOpacity).toBe(0);
    expect(openingShared.scale).toBeCloseTo(0.05, 5);

    await m.rerender(<OpeningDirector sceneOpened />);
    // Frames 100 ms apart: one step is capped at 1/20 s, so a slow frame cannot skip the opening.
    await m.frames(1, 100);
    expect(openingShared.rawTime).toBeCloseTo(0.05, 5);
    expect(openingShared.eased).toBe(0);

    await m.frames(30, 100);
    expect(openingShared.rawTime).toBeCloseTo(1.55, 5);
    expect(openingShared.progress).toBeGreaterThan(0);
    expect(openingShared.progress).toBeLessThan(1);
    expect(openingShared.eased).toBeGreaterThan(0);
    expect(openingShared.eased).toBeLessThan(1);
    await m.frames(40, 100);
    expect(openingShared.rawTime).toBe(OPENING_DOLLY_END_SECONDS);
    expect(openingShared.progress).toBe(1);
    expect(openingShared.eased).toBe(1);
    expect(openingShared.glyphOpacity).toBe(1);
    expect(openingShared.scale).toBe(1);
    await m.unmount();
  });

  it("a scene that is already open never replays the opening", async () => {
    Object.assign(openingShared, { rawTime: 0.4, progress: 0.2, eased: 0.2, glyphOpacity: 0.1, scale: 0.3 });
    const m = await mountR3f(<OpeningDirector sceneOpened />);
    expect(openingShared.rawTime).toBe(OPENING_DOLLY_END_SECONDS);
    expect(openingShared.eased).toBe(1);
    Object.assign(openingShared, { rawTime: 1, eased: 0.5, scale: 0.7 });
    await m.frames(2, 100);
    expect(openingShared.rawTime).toBe(OPENING_DOLLY_END_SECONDS);
    expect(openingShared.eased).toBe(1);
    expect(openingShared.scale).toBe(1);
    await m.unmount();
  });
});

describe("SceneBackgroundPass", () => {
  it("renders the scene into the backdrop with the iris hidden, then restores every renderer setting", async () => {
    const m = await mountR3f(<SceneBackgroundPass active />);
    const gl = m.store.getState().gl as unknown as {
      render: ReturnType<typeof vi.fn>; setRenderTarget: ReturnType<typeof vi.fn>;
      autoClear: boolean; shadowMap: { enabled: boolean }; xr: { enabled: boolean };
    };
    gl.autoClear = false;
    gl.shadowMap.enabled = true;
    gl.xr.enabled = true;
    const scene = m.scene();
    const iris = scene.add as unknown as (o: unknown) => void;
    const probe = Object.assign(new (await import("three")).Object3D(), { userData: { skipRefractCapture: true } });
    iris.call(scene, probe);
    let visibleDuringRender: boolean | null = null;
    let xrDuringRender: boolean | null = null;
    let backdropRenders = 0;
    gl.setRenderTarget.mockImplementation((t: unknown) => { backdrop = t !== null; });
    let backdrop = false;
    gl.render.mockImplementation(() => {
      if (!backdrop) return;
      backdropRenders += 1;
      visibleDuringRender = probe.visible;
      xrDuringRender = gl.xr.enabled;
    });
    await m.frames(1);
    expect(backdropRenders).toBe(1);
    expect(visibleDuringRender).toBe(false);
    expect(xrDuringRender).toBe(false);
    expect(probe.visible).toBe(true);
    expect(gl.autoClear).toBe(false);
    expect(gl.shadowMap.enabled).toBe(true);
    expect(gl.xr.enabled).toBe(true);
    expect(gl.setRenderTarget).toHaveBeenLastCalledWith(null);
    await m.unmount();
  });

  it("puts the iris and the settings back even when the backdrop render throws", async () => {
    const m = await mountR3f(<SceneBackgroundPass active />);
    const gl = m.store.getState().gl as unknown as { render: ReturnType<typeof vi.fn>; setRenderTarget: ReturnType<typeof vi.fn>; shadowMap: { enabled: boolean }; xr: { enabled: boolean } };
    gl.shadowMap.enabled = true;
    gl.xr.enabled = true;
    const probe = Object.assign(new (await import("three")).Object3D(), { userData: { skipRefractCapture: true } });
    m.scene().add(probe);
    let backdrop = false;
    (gl as unknown as { setRenderTarget: ReturnType<typeof vi.fn> }).setRenderTarget.mockImplementation((t: unknown) => { backdrop = t !== null; });
    gl.render.mockImplementation(() => { if (backdrop) throw new Error("context lost"); });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(m.frames(1)).rejects.toThrow("context lost");
    gl.render.mockImplementation(() => {});
    expect(probe.visible).toBe(true);
    expect(gl.shadowMap.enabled).toBe(true);
    expect(gl.xr.enabled).toBe(true);
    expect(gl.setRenderTarget).toHaveBeenLastCalledWith(null);
    await m.unmount();
  });

  it("skips the pass when inactive and the opening is over", async () => {
    const m = await mountR3f(<SceneBackgroundPass active={false} />);
    const gl = m.store.getState().gl as unknown as { setRenderTarget: ReturnType<typeof vi.fn> };
    await m.frames(2);
    expect(gl.setRenderTarget).not.toHaveBeenCalled();
    openingShared.eased = 0.4;
    await m.frames(1);
    expect(gl.setRenderTarget).toHaveBeenCalled();
    await m.unmount();
  });

  it("publishes its texture and withdraws it when the component leaves", async () => {
    const m = await mountR3f(<SceneBackgroundPass active />);
    const tex = sceneBackgroundShared.texture;
    expect(tex).not.toBeNull();
    await m.unmount();
    expect(sceneBackgroundShared.texture).toBeNull();
  });
});

describe("OpeningIris", () => {
  it("is shown only while the opening runs and feeds the shader the clock, the backdrop and the aspect", async () => {
    const m = await mountR3f(<OpeningIris />, { width: 1000, height: 500, top: 0, left: 0 });
    const mesh = () => {
      let found: Mesh | undefined;
      m.scene().traverse((o) => { if ((o as Mesh).isMesh) found = o as Mesh; });
      return found!;
    };
    await m.frames(1);
    expect(mesh().visible).toBe(false);

    openingShared.eased = 0.5;
    await m.frames(1);
    const uniforms = (mesh().material as ShaderMaterial).uniforms;
    expect(mesh().visible).toBe(true);
    expect(uniforms.uLoaded.value).toBe(0.5);
    expect(uniforms.uAspect.value).toBe(2);
    expect(mesh().userData.skipRefractCapture).toBe(true);

    openingShared.eased = 1;
    await m.frames(1);
    expect(mesh().visible).toBe(false);
    await m.unmount();
  });
});
