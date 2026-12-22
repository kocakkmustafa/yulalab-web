// Test helper (YL-018c): a real @react-three/fiber root in jsdom with a fake
// renderer, driven by hand (`frameloop: "never"`). Lets tests run a component's
// real hooks and useFrame loop without WebGL.
import type { ReactNode } from "react";
import { act } from "react";
import { advance, createRoot, extend, unmountComponentAtNode } from "@react-three/fiber";
import * as THREE from "three";
import type { Scene } from "three";
import { afterEach, vi } from "vitest";

// Under vitest the fiber bundle resolves its own CJS copy of three, so its
// catalogue is empty for our ESM three: register it by hand.
extend(THREE as never);

export function fakeRenderer(canvas: HTMLCanvasElement) {
  return {
    domElement: canvas,
    render: vi.fn(),
    autoClear: true,
    clear: vi.fn(),
    getRenderTarget: () => null,
    setRenderTarget: vi.fn(),
    getClearAlpha: () => 1,
    setSize() {},
    setPixelRatio() {},
    getDrawingBufferSize: (v: { set: (a: number, b: number) => void }) => v.set(1440, 900),
    getPixelRatio: () => 1,
    setClearColor() {},
    getClearColor: (target: { set?: (v: number) => void }) => target,
    dispose: vi.fn(),
    compileAsync: vi.fn(() => Promise.resolve()),
    initTexture: vi.fn(),
    forceContextLoss: vi.fn(),
    capabilities: { getMaxAnisotropy: () => 16, isWebGL2: true },
    getContext: () => ({ getExtension: (name: string) => (name === "EXT_color_buffer_float" ? {} : null) }),
    renderLists: { dispose() {} },
    shadowMap: { enabled: false, type: 0, needsUpdate: false, autoUpdate: true },
    xr: { enabled: false, isPresenting: false, addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} },
    outputColorSpace: "",
    toneMapping: 0,
    transmissionResolutionScale: 1,
  };
}

const mounted = new Set<HTMLCanvasElement>();
// A failed test must not leave its root (and frame loop) alive for the next one.
afterEach(async () => {
  for (const canvas of mounted) unmountComponentAtNode(canvas);
  mounted.clear();
});

export async function mountR3f(
  element: ReactNode,
  size = { width: 1440, height: 900, top: 0, left: 0 },
  tweak?: (renderer: ReturnType<typeof fakeRenderer>) => void,
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const canvas = document.createElement("canvas");
  const root = createRoot(canvas);
  mounted.add(canvas);
  await act(async () => {
    await root.configure({ gl: () => {
        const renderer = fakeRenderer(canvas);
        tweak?.(renderer);
        return renderer as never;
      }, size, frameloop: "never" });
  });
  let store!: ReturnType<typeof root.render>;
  await act(async () => {
    store = root.render(element);
  });
  let clock = 0;
  const scene = () => store.getState().scene as Scene;
  return {
    scene,
    store,
    /** Run `count` frames, `stepMs` apart on the root's clock. */
    frames: async (count = 1, stepMs = 16) => {
      await act(async () => {
        for (let i = 0; i < count; i += 1) {
          clock += stepMs;
          advance(clock / 1000, true); // fiber's clock is in seconds
        }
      });
    },
    rerender: async (next: ReactNode) => {
      await act(async () => {
        root.render(next);
      });
    },
    unmount: async () => {
      await act(async () => {
        unmountComponentAtNode(canvas);
      });
    },
  };
}
