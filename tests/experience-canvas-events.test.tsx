// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _roots,
  createRoot,
  events as createPointerEvents,
  reconciler,
  unmountComponentAtNode,
} from "@react-three/fiber";

// Spy on the library's unmount while keeping its real behaviour, so the same
// module instance serves both the guard under test and the live root below.
vi.mock("@react-three/fiber", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@react-three/fiber")>();
  return { ...actual, unmountComponentAtNode: vi.fn(actual.unmountComponentAtNode) };
});

import { createGuardedPointerEvents } from "@/components/experience/ExperienceCanvas";

type Store = Parameters<typeof createPointerEvents>[0];

const unmountSpy = vi.mocked(unmountComponentAtNode);

/** Just enough of an R3F store for the event manager's connect/disconnect. */
function fakeStore(canvas: HTMLCanvasElement) {
  const state: Record<string, unknown> & { set: (patch: unknown) => void } = {
    gl: { domElement: canvas },
    internal: {},
    set(patch) {
      Object.assign(state, typeof patch === "function" ? (patch as (s: unknown) => object)(state) : patch);
    },
  };
  return { state, store: { getState: () => state } as unknown as Store };
}

/** `isRenderer` only needs `render`; everything else is what configure() touches. */
function fakeRenderer(canvas: HTMLCanvasElement) {
  return {
    domElement: canvas,
    render() {},
    setSize() {},
    setPixelRatio() {},
    getPixelRatio: () => 1,
    setClearColor() {},
    dispose() {},
    forceContextLoss: vi.fn(),
    renderLists: { dispose() {} },
    shadowMap: { enabled: false, type: 0, needsUpdate: false },
    xr: {
      enabled: false,
      isPresenting: false,
      addEventListener() {},
      removeEventListener() {},
      setAnimationLoop() {},
    },
    outputColorSpace: "",
    toneMapping: 0,
    transmissionResolutionScale: 1,
  };
}

describe("guarded pointer events: live (healthy) target", () => {
  it("connects the same listeners, passive flags and target as the library default", () => {
    const record = (factory: typeof createPointerEvents) => {
      const target = document.createElement("div");
      const spy = vi.spyOn(target, "addEventListener");
      const { state, store } = fakeStore(document.createElement("canvas"));
      state.events = factory(store);
      (state.events as { connect: (t: HTMLElement) => void }).connect(target);
      return {
        calls: spy.mock.calls.map(([name, , options]) => [name, options]),
        connected: (state.events as { connected?: unknown }).connected === target,
      };
    };

    const plain = record(createPointerEvents);
    const guarded = record(createGuardedPointerEvents);

    expect(plain.calls.length).toBeGreaterThan(0);
    expect(guarded.calls).toEqual(plain.calls);
    expect(guarded.connected).toBe(true);
    expect(unmountSpy).not.toHaveBeenCalled();
  });

  it("keeps the library's handlers, compute and priority", () => {
    const { store } = fakeStore(document.createElement("canvas"));
    const plain = createPointerEvents(store);
    const guarded = createGuardedPointerEvents(store);
    expect(Object.keys(guarded.handlers ?? {})).toEqual(Object.keys(plain.handlers ?? {}));
    expect(guarded.priority).toBe(plain.priority);
    expect(guarded.enabled).toBe(plain.enabled);
    expect(typeof guarded.compute).toBe("function");
    expect(guarded.disconnect).toBeTypeOf("function");
  });
});

describe("guarded pointer events: stale root whose wrapper div is gone", () => {
  beforeEach(() => unmountSpy.mockClear());

  it("does not throw on a null target and unmounts that same root", () => {
    const canvas = document.createElement("canvas");
    const { state, store } = fakeStore(canvas);
    const guarded = createGuardedPointerEvents(store);
    state.events = guarded;

    expect(() => guarded.connect?.(null as unknown as HTMLElement)).not.toThrow();
    expect(unmountSpy).toHaveBeenCalledTimes(1);
    expect(unmountSpy).toHaveBeenCalledWith(canvas);
    expect((state.events as { connected?: unknown }).connected).toBeUndefined();
  });

  it("the library default throws on the same null target (what the page error was)", () => {
    const { state, store } = fakeStore(document.createElement("canvas"));
    const plain = createPointerEvents(store);
    state.events = plain;
    expect(() => plain.connect?.(null as unknown as HTMLElement)).toThrow(/addEventListener/);
  });
});

describe("stale run() after the live unmount (real R3F root, jsdom)", () => {
  const pageErrors: string[] = [];
  const onWindowError = (event: ErrorEvent) => {
    pageErrors.push(event.message);
    event.preventDefault();
  };

  beforeEach(() => {
    pageErrors.length = 0;
    unmountSpy.mockClear();
    window.addEventListener("error", onWindowError);
  });
  afterEach(() => {
    window.removeEventListener("error", onWindowError);
    vi.restoreAllMocks();
  });

  const settle = (ms = 60) => new Promise<void>((done) => setTimeout(done, ms));

  /**
   * `afterLiveUnmountMs` is how long the stale run() waits after the live
   * unmount: the default (60) is inside the library's 500 ms disposal window,
   * 650 is after it (the `_roots` entry is already deleted).
   */
  async function replayRace(events: typeof createPointerEvents, afterLiveUnmountMs = 60) {
    const canvas = document.createElement("canvas");
    const wrapper = document.createElement("div");
    const renderer = fakeRenderer(canvas);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const mounted = vi.fn();
    const cleaned = vi.fn();
    const userOnCreated = vi.fn((gl: ReturnType<typeof fakeRenderer>) => {
      // Same statements as ExperienceCanvas' own onCreated.
      gl.outputColorSpace = "srgb";
      gl.toneMapping = 4;
      gl.shadowMap.type = 1;
      gl.transmissionResolutionScale = 0.5;
    });
    function Probe() {
      useEffect(() => {
        mounted();
        return cleaned;
      }, []);
      return null;
    }
    const configure = (target: HTMLElement | null) => ({
      gl: () => renderer as never,
      events,
      size: { width: 100, height: 100, top: 0, left: 0 },
      frameloop: "demand" as const,
      // <Canvas>' own wrapper: connect(divRef.current), then the user callback.
      onCreated: (state: { events: { connect?: (t: HTMLElement) => void }; gl: unknown }) => {
        state.events.connect?.(target as HTMLElement);
        userOnCreated(state.gl as ReturnType<typeof fakeRenderer>);
      },
    });

    // 1. The live root is created against a real wrapper div.
    const root = createRoot(canvas);
    await root.configure(configure(wrapper));
    root.render(<Probe />);
    await settle();
    expect(mounted).toHaveBeenCalledTimes(1);

    // 2. The host removes the canvas: <Canvas>' unmount effect.
    unmountComponentAtNode(canvas);
    await settle(afterLiveUnmountMs);
    expect(cleaned).toHaveBeenCalledTimes(1);

    // 3. The stale run() resumes: configure + render against the removed div.
    await root.configure(configure(null));
    root.render(<Probe />);
    await settle();

    return { canvas, renderer, mounted, cleaned, userOnCreated, consoleError };
  }

  it("raises no page error and leaves no orphan tree mounted", async () => {
    const { mounted, cleaned, userOnCreated, consoleError, renderer } = await replayRace(
      createGuardedPointerEvents,
    );

    expect(pageErrors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    // The orphan Provider mounted its scene (second mount) ...
    expect(mounted).toHaveBeenCalledTimes(2);
    // ... and was unmounted again: no scene component stays mounted.
    expect(cleaned).toHaveBeenCalledTimes(2);
    // The user's onCreated now runs on the orphan; it only assigns renderer fields.
    expect(userOnCreated).toHaveBeenCalledTimes(2);
    expect(renderer.transmissionResolutionScale).toBe(0.5);
    expect(unmountSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("with the library default the same race is a reported error", async () => {
    const { consoleError, cleaned } = await replayRace(createPointerEvents);
    // The library reports through reportError (a page error in browsers);
    // jsdom lacks it, so R3F falls back to console.error.
    const reported = [...pageErrors, ...consoleError.mock.calls.map((call) => String(call[0]))];
    expect(reported.join("\n")).toMatch(/addEventListener/);
    // The throw is what tore the orphan down: it is unmounted as well.
    expect(cleaned).toHaveBeenCalledTimes(2);
  });

  it("silencing connect alone would leave the orphan tree mounted (why unmounting is required)", async () => {
    const silenced: typeof createPointerEvents = (store) => {
      const manager = createPointerEvents(store);
      return { ...manager, connect: (target) => void (target && manager.connect?.(target)) };
    };
    const { mounted, cleaned, consoleError } = await replayRace(silenced);
    expect(pageErrors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(mounted).toHaveBeenCalledTimes(2);
    expect(cleaned).toHaveBeenCalledTimes(1); // the stale root is still mounted
  });

  it("disposes twice without throwing when both 500 ms timers run", async () => {
    const { renderer, consoleError } = await replayRace(createGuardedPointerEvents);
    await settle(650);
    expect(renderer.forceContextLoss).toHaveBeenCalledTimes(2);
    expect(pageErrors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  describe("late stale run(): more than 500 ms after the live unmount", () => {
    /** The previous guard: unmounts through the library registry only. */
    const registryOnlyGuard: typeof createPointerEvents = (store) => {
      const manager = createPointerEvents(store);
      return {
        ...manager,
        connect: (target) => {
          if (!target) {
            unmountComponentAtNode(store.getState().gl.domElement);
            return;
          }
          manager.connect?.(target);
        },
      };
    };

    it("the registry-only guard leaves the orphan tree mounted (the risk)", async () => {
      const { mounted, cleaned, consoleError } = await replayRace(registryOnlyGuard, 650);
      expect(pageErrors).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
      expect(mounted).toHaveBeenCalledTimes(2);
      expect(cleaned).toHaveBeenCalledTimes(1); // _roots entry already gone: the unmount was a no-op
    });

    it("the guard releases the orphan through the captured root fiber", async () => {
      const { canvas, mounted, cleaned, consoleError, renderer } = await replayRace(
        createGuardedPointerEvents,
        650,
      );
      expect(pageErrors).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
      expect(mounted).toHaveBeenCalledTimes(2);
      expect(cleaned).toHaveBeenCalledTimes(2); // no orphan scene stays mounted
      expect(_roots.has(canvas)).toBe(false);
      // The library's disposal ran once, for the live unmount; the orphan adds no second timer.
      await settle(650);
      expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
      expect(pageErrors).toEqual([]);
    });
  });
});

describe("@react-three/fiber internals the guard relies on (red when the library changes)", () => {
  const PINNED = "9.7.0";

  it(`is the pinned ${PINNED}: re-validate createGuardedPointerEvents before bumping`, () => {
    const installed = JSON.parse(
      readFileSync(resolve(process.cwd(), "node_modules/@react-three/fiber/package.json"), "utf8"),
    ) as { version: string };
    const declared = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(declared.dependencies["@react-three/fiber"]).toBe(PINNED);
    expect(installed.version).toBe(PINNED);
  });

  it("exposes the root registry and reconciler the late path uses", () => {
    expect(_roots).toBeInstanceOf(Map);
    expect(reconciler.updateContainer).toBeTypeOf("function");
  });

  it("registers the root fiber on createRoot and drops it 500 ms after unmount", async () => {
    const canvas = document.createElement("canvas");
    const renderer = fakeRenderer(canvas);
    const root = createRoot(canvas);
    await root.configure({
      gl: () => renderer as never,
      size: { width: 100, height: 100, top: 0, left: 0 },
      frameloop: "demand",
    });
    const entry = _roots.get(canvas);
    expect(entry?.fiber).toBeTruthy();
    expect(entry?.store.getState().gl.domElement).toBe(canvas);

    unmountComponentAtNode(canvas);
    expect(_roots.has(canvas)).toBe(true); // still registered inside the window
    await new Promise<void>((done) => setTimeout(done, 650));
    expect(_roots.has(canvas)).toBe(false); // gone after it: why the fiber is captured
  });
});

describe("ExperienceCanvas wiring", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/components/experience/ExperienceCanvas.tsx"),
    "utf8",
  );

  it("hands the guarded manager to <Canvas> and keeps the default event source", () => {
    expect(source).toContain("events={createGuardedPointerEvents}");
    expect(source).not.toContain("eventSource");
  });
});
