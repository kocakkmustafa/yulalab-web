// @vitest-environment jsdom
// YL-018c: the mouse fluid. When the GPU cannot do it, nothing is allocated and
// the page keeps working; when it can, the pointer drives the solver and
// leaving the page frees everything.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FLUID_PARAMS, FluidSim, MouseFluid, fluidShared } from "@/components/experience/MouseFluid";
import { mountR3f } from "./helpers/r3f-root";

afterEach(() => {
  vi.restoreAllMocks();
  fluidShared.texture = null;
  fluidShared.trace = null;
  fluidShared.mix = 0;
});

type R = { render: ReturnType<typeof vi.fn>; autoClear: boolean; shadowMap: { autoUpdate: boolean }; setRenderTarget: ReturnType<typeof vi.fn> };
const noFloat = (r: { getContext: () => unknown }) => { r.getContext = () => ({ getExtension: () => null }); };
const move = (x: number, y: number) => window.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y }));

describe("MouseFluid", () => {
  it("allocates nothing and shows nothing when the GPU cannot render to float targets", async () => {
    const add = vi.spyOn(window, "addEventListener");
    const m = await mountR3f(<MouseFluid active />, undefined, noFloat);
    await m.frames(3);
    expect(add.mock.calls.filter(([type]) => type === "mousemove")).toHaveLength(0);
    expect(fluidShared.texture).toBeNull();
    expect(fluidShared.mix).toBe(0);
    // Only the frame's own render ran: no solver passes.
    expect((m.store.getState().gl as unknown as R).render).toHaveBeenCalledTimes(3);
    await m.unmount();
  });

  it("stays idle while inactive and drops the shared mix to zero", async () => {
    fluidShared.mix = 1;
    const m = await mountR3f(<MouseFluid active={false} />);
    await m.frames(2);
    expect(fluidShared.mix).toBe(0);
    expect(fluidShared.texture).toBeNull();
    await m.unmount();
  });

  it("follows the pointer: runs the solver passes, publishes the textures and restores the renderer", async () => {
    const m = await mountR3f(<MouseFluid active />);
    const gl = m.store.getState().gl as unknown as R;
    gl.autoClear = true;
    move(100, 100);
    await m.frames(1, 16);
    move(900, 600);
    gl.render.mockClear();
    gl.setRenderTarget.mockClear();
    await m.frames(1, 16);
    // splat + curl + vorticity + divergence + pressure iterations + gradient + advect + trace, then the frame's own render
    const solver = 1 + 1 + 1 + 1 + FLUID_PARAMS.iterations + 1 + 1 + 1;
    expect(gl.render.mock.calls.length).toBe(solver + 1);
    expect(fluidShared.texture).not.toBeNull();
    expect(fluidShared.trace).not.toBeNull();
    expect(fluidShared.mix).toBe(1);
    expect(gl.autoClear).toBe(true);
    expect(gl.shadowMap.autoUpdate).toBe(true);
    await m.unmount();
  });

  it("stops listening and clears the shared state when the page leaves", async () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const m = await mountR3f(<MouseFluid active />);
    await m.frames(2);
    expect(fluidShared.texture).not.toBeNull();
    await m.unmount();
    const added = add.mock.calls.find(([type]) => type === "mousemove")![1];
    expect(remove.mock.calls.some(([type, fn]) => type === "mousemove" && fn === added)).toBe(true);
    expect(fluidShared.texture).toBeNull();
    expect(fluidShared.trace).toBeNull();
    expect(fluidShared.mix).toBe(0);
  });
});

describe("FluidSim", () => {
  const renderer = () => ({
    getRenderTarget: () => "prev", setRenderTarget: vi.fn(), render: vi.fn(), autoClear: true, shadowMap: { autoUpdate: true },
  });

  it("runs one splat pass fewer without a pointer, and puts the renderer back", () => {
    const sim = new FluidSim(2);
    const a = renderer();
    sim.step(a as never, 1 / 60, 2, null);
    const b = renderer();
    sim.step(b as never, 1 / 60, 2, { x: 0.5, y: 0.5, vx: 1, vy: 1, radius: 0.05 });
    expect(b.render.mock.calls.length).toBe(a.render.mock.calls.length + 1);
    expect(b.setRenderTarget).toHaveBeenLastCalledWith("prev");
    expect(b.autoClear).toBe(true);
    expect(b.shadowMap.autoUpdate).toBe(true);
    sim.dispose();
  });

  it("sizes the grid by the aspect ratio but never below 32 rows", () => {
    const wide = new FluidSim(100);
    expect((wide.texture as unknown as { image: { height: number } }).image.height).toBe(32);
    const square = new FluidSim(1);
    expect((square.texture as unknown as { image: { height: number } }).image.height).toBe(FLUID_PARAMS.grid);
    wide.dispose();
    square.dispose();
  });
});
