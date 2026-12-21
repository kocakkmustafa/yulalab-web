// @vitest-environment jsdom
// YL-018a: loading, WebGL capability and reduced-motion / low-power paths of
// YulaExperience. Children, three.js and the probe are mocked at the boundary;
// no pixels are asserted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

const ctl = vi.hoisted(() => ({
  caps: { available: true, software: false, tier: "high" } as {
    available: boolean; software: boolean; tier: "high" | "medium" | "low";
  },
  sceneHost: true,
  themeReady: true,
  capture: { enabled: false, progress: 0, tier: null as null | "high" | "medium" | "low", loader: false, loaderProgress: 0 },
  journey: null as null | { requested: boolean; visible: boolean; onReady: () => void; onContextLost: () => void; onTierChange: (t: "high" | "medium" | "low") => void; sceneOpened: boolean; tier: string },
  audio: { enabled: false, enable: vi.fn(), setEnabled: vi.fn(), dispose: vi.fn(), cue: vi.fn() },
  smooth: vi.fn(),
  overlayProps: null as null | { onLinearView: () => void },
  loaderProps: null as null | { progress: number; onSkip?: () => void },
}));

vi.mock("@/components/theme/ThemeProvider", () => ({
  useTheme: () => ({ resolved: "dark", ready: ctl.themeReady }),
}));
vi.mock("@/components/experience/quality", () => ({
  detectExperienceCapabilities: () => ctl.caps,
}));
vi.mock("@/components/experience/useExperienceProgress", () => ({
  useExperienceProgress: () => ({ progress: 0, capture: ctl.capture, scrollRange: 1000 }),
}));
vi.mock("@/components/experience/useSmoothScroll", () => ({
  useSmoothScroll: (enabled: boolean) => ctl.smooth(enabled),
}));
vi.mock("@/components/experience/SceneHost", () => ({
  useSceneHostAvailable: () => ctl.sceneHost,
  useSceneJourney: (journey: typeof ctl.journey) => { ctl.journey = journey; },
}));
vi.mock("@/components/experience/audio", () => ({
  createAmbientAudio: () => ({
    isEnabled: () => ctl.audio.enabled,
    enable: async () => { ctl.audio.enabled = true; ctl.audio.enable(); },
    setEnabled: async (v: boolean) => { ctl.audio.enabled = v; ctl.audio.setEnabled(v); },
    dispose: ctl.audio.dispose,
    cue: ctl.audio.cue,
  }),
}));
vi.mock("@/components/experience/ExperienceOverlay", () => ({
  ExperienceOverlay: (props: { onLinearView: () => void }) => {
    ctl.overlayProps = props;
    return <div data-testid="overlay" />;
  },
}));
vi.mock("@/components/experience/StaticExperience", () => ({
  StaticExperience: (props: { onOpen3d?: () => void; open3dFailed?: boolean; onSoundToggle: () => void }) => (
    <div data-testid="static" data-failed={String(props.open3dFailed)}>
      <button type="button" data-testid="sound" onClick={props.onSoundToggle} />
    </div>
  ),
}));
vi.mock("@/components/experience/ExperienceLoader", () => ({
  ExperienceLoader: (props: { progress: number; onSkip?: () => void }) => {
    ctl.loaderProps = props;
    return <div data-testid="loader" data-progress={props.progress.toFixed(3)} />;
  },
}));
vi.mock("@/components/experience/SoundPrompt", () => ({
  SoundPrompt: () => <div data-testid="sound-prompt" />,
}));

import { YulaExperience } from "@/components/experience/YulaExperience";

// Fake-timer runs advance thousands of animation frames; a loaded CI runner needs room.
vi.setConfig({ testTimeout: 30_000 });

const copy = {
  locale: "en",
  loader: ["a", "b", "c", "d"],
  hero: { title: "Yula Lab" },
  instruments: { works: "works", wallService: "service" },
  navigation: { soundPrompt: "p", soundOn: "on", soundSkip: "skip" },
  ui: { open3dFailed: "failed", open3dOpened: "opened", glyphLabel: "g", glyphHelp: "h" },
} as never;

const products = [
  { slug: "a", claims: [{}], screenshots: [] },
  { slug: "b", claims: [], screenshots: [] },
] as never;

function mockMedia(matching: string[]) {
  window.matchMedia = ((query: string) => ({
    matches: matching.includes(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never;
}

const noopRaf = (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  ctl.caps = { available: true, software: false, tier: "high" };
  ctl.sceneHost = true;
  ctl.themeReady = true;
  ctl.capture = { enabled: false, progress: 0, tier: null, loader: false, loaderProgress: 0 };
  ctl.journey = null;
  ctl.audio.enabled = false;
  ctl.loaderProps = null;
  mockMedia([]);
  window.scrollTo = vi.fn() as never;
  window.history.replaceState(null, "", "/");
  void noopRaf;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const root = (c: HTMLElement) => c.querySelector<HTMLElement>("[data-yula-experience]")!;
const flush = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe("YulaExperience without usable WebGL", () => {
  it("falls back to the linear document and says so when the probe finds no WebGL", async () => {
    ctl.caps = { available: false, software: false, tier: "low" };
    const { container, queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(queryByTestId("static")).toBeTruthy();
    expect(queryByTestId("loader")).toBeNull();
    expect(root(container).dataset.experienceFallback).toBe("true");
    expect(root(container).dataset.experienceReady).toBe("true");
    expect(ctl.journey?.requested).toBe(false);
  });

  it("treats a software renderer as unavailable and the missing scene host likewise", async () => {
    ctl.caps = { available: true, software: true, tier: "low" };
    const first = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(first.queryByTestId("static")).toBeTruthy();
    first.unmount();

    ctl.caps = { available: true, software: false, tier: "high" };
    ctl.sceneHost = false;
    const second = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(second.queryByTestId("static")).toBeTruthy();
  });

  it("allows a software renderer only for a capture frame and honours the capture tier", async () => {
    ctl.caps = { available: true, software: true, tier: "low" };
    ctl.capture = { enabled: true, progress: 0.3, tier: "medium", loader: false, loaderProgress: 0 };
    const { container, queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(queryByTestId("overlay")).toBeTruthy();
    expect(root(container).dataset.tier).toBe("medium");
    expect(ctl.journey?.requested).toBe(true);
    // a capture frame pins the tier: a later downgrade request is ignored
    act(() => ctl.journey!.onTierChange("low"));
    expect(root(container).dataset.tier).toBe("medium");
  });

  it("keeps a capture frame with the loader visible at the requested loader progress", async () => {
    ctl.capture = { enabled: true, progress: 0, tier: null, loader: true, loaderProgress: 0.4 };
    const { queryByTestId, container } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(queryByTestId("loader")?.getAttribute("data-progress")).toBe("0.400");
    expect(ctl.loaderProps?.onSkip).toBeUndefined();
    expect(root(container).dataset.experienceReady).toBe("true");
  });
});

describe("YulaExperience reduced motion and compact viewport", () => {
  it("skips the opening and shows the linear document under reduced motion", async () => {
    mockMedia(["(prefers-reduced-motion: reduce)"]);
    const { container, queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(queryByTestId("static")).toBeTruthy();
    expect(queryByTestId("loader")).toBeNull();
    // reduced motion is a choice, not a failure: no fallback marker
    expect(root(container).dataset.experienceFallback).toBeUndefined();
    expect(ctl.smooth).not.toHaveBeenCalledWith(true);
  });

  it("shows the linear document on a short phone viewport", async () => {
    mockMedia(["(max-width: 767px) and (max-height: 600px)", "(max-width: 767px)"]);
    const { queryByTestId, container } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(queryByTestId("static")).toBeTruthy();
    expect(queryByTestId("loader")).toBeNull();
    expect(root(container).dataset.openingStage).toBe("settled");
  });
});

describe("YulaExperience opening card and scene hand-off", () => {
  it("shows the loader, requests the scene behind it and releases it once the canvas is ready", async () => {
    const { container, queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(20);
    expect(queryByTestId("loader")).toBeTruthy();
    expect(root(container).dataset.openingStage).toBe("loading");
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(ctl.journey?.requested).toBe(false);

    await flush(120);
    expect(ctl.journey?.requested).toBe(true);
    expect(root(container).dataset.tier).toBe("high");

    // the card draws for 3.2 s and holds at 0.9 until the canvas reports ready
    await flush(3_500);
    expect(Number(queryByTestId("loader")?.getAttribute("data-progress"))).toBeCloseTo(0.9, 2);

    act(() => ctl.journey!.onReady());
    await flush(600);
    expect(queryByTestId("loader")).toBeNull();
    expect(root(container).dataset.experienceReady).toBe("true");
    expect(root(container).dataset.openingStage).toBe("entering");
    expect(document.documentElement.style.overflow).toBe("");
    expect(queryByTestId("sound-prompt")).toBeTruthy();
    expect(ctl.smooth).toHaveBeenLastCalledWith(true);
  });

  it("fast-forwards the drawing phase when the visitor skips, but still waits for the canvas", async () => {
    const { queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(200);
    act(() => ctl.loaderProps!.onSkip!());
    await flush(100);
    expect(Number(queryByTestId("loader")?.getAttribute("data-progress"))).toBeCloseTo(0.9, 2);
    expect(queryByTestId("loader")).toBeTruthy();
  });

  it("gives up on a canvas that never becomes ready and shows the linear document", async () => {
    const { container, queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(9_500);
    expect(queryByTestId("loader")).toBeNull();
    expect(queryByTestId("static")).toBeTruthy();
    expect(root(container).dataset.experienceFallback).toBe("true");
  });

  it("falls back when the rendering context is lost, and only ever downgrades the tier", async () => {
    const { container, queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(200);
    act(() => ctl.journey!.onTierChange("medium"));
    expect(root(container).dataset.tier).toBe("medium");
    act(() => ctl.journey!.onTierChange("high"));
    expect(root(container).dataset.tier).toBe("medium");
    act(() => ctl.journey!.onContextLost());
    await flush(50);
    expect(queryByTestId("static")).toBeTruthy();
    expect(queryByTestId("loader")).toBeNull();
  });

  it("does not wait behind the card when the theme is not ready", async () => {
    ctl.themeReady = false;
    render(<YulaExperience products={products} copy={copy} />);
    await flush(200);
    expect(ctl.journey?.requested).toBe(false);
  });

  it("closes the card immediately on a return to the journey from history", async () => {
    window.history.replaceState(
      { __yulaJourneyV1: { pathname: "/", scrollY: 120, documentStartedAt: performance.timeOrigin, entryId: "e1" } },
      "",
    );
    window.scrollTo = vi.fn() as never;
    const { queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(100);
    expect(queryByTestId("loader")).toBeNull();
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 120, behavior: "instant" });
  });

  it("ignores hidden-tab time so it cannot consume the canvas time-out", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(1_500);
    expect(queryByTestId("loader")).toBeTruthy();
    expect(Number(queryByTestId("loader")?.getAttribute("data-progress"))).toBe(0);
    visibility.mockRestore();
  });
});

describe("YulaExperience static document behaviours", () => {
  it("lets the visitor switch to the linear view from the journey", async () => {
    const { queryByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(200);
    act(() => ctl.journey!.onReady());
    await flush(4_000);
    expect(queryByTestId("overlay")).toBeTruthy();
    act(() => ctl.overlayProps!.onLinearView());
    await flush(50);
    expect(queryByTestId("static")).toBeTruthy();
    expect(queryByTestId("overlay")).toBeNull();
  });

  it("toggles ambient sound from the static view, on then off", async () => {
    ctl.caps = { available: false, software: false, tier: "low" };
    const { getByTestId } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    await act(async () => { fireEvent.click(getByTestId("sound")); });
    expect(ctl.audio.enable).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(getByTestId("sound")); });
    expect(ctl.audio.setEnabled).toHaveBeenCalledWith(false);
  });

  it("disposes the sound controller on unmount", async () => {
    ctl.caps = { available: false, software: false, tier: "low" };
    const { getByTestId, unmount } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    await act(async () => { fireEvent.click(getByTestId("sound")); });
    unmount();
    expect(ctl.audio.dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps the linear scroll position for Back only and tolerates blocked storage", async () => {
    ctl.caps = { available: false, software: false, tier: "low" };
    const { unmount } = render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    const el = document.createElement("div");
    el.setAttribute("data-yula-static", "");
    document.body.appendChild(el);
    Object.defineProperty(window, "scrollY", { value: 240, configurable: true });
    window.dispatchEvent(new Event("scroll"));
    unmount();
    expect(window.sessionStorage.getItem("yula.linear-scroll.v1")).toContain("240");

    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const again = render(<YulaExperience products={products} copy={copy} />);
    window.dispatchEvent(new Event("scroll"));
    expect(() => again.unmount()).not.toThrow();
    set.mockRestore();
    el.remove();
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  });
});
