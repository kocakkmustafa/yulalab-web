// @vitest-environment jsdom
// YL-018b: navigation inside YulaExperience: deep links (`#scene-*`,
// `#experience-*`), scroll restore after the opening card, and the focus target
// of the switch to the linear view. Children, three.js and the probe are mocked
// at the boundary; no pixels are asserted. The 3D opener (`open3d`) is disabled
// by MOBILE_STATIC_DEFAULT = false and is not reachable.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const ctl = vi.hoisted(() => ({
  caps: { available: true, software: false, tier: "high" } as {
    available: boolean; software: boolean; tier: "high" | "medium" | "low";
  },
  sceneHost: true,
  themeReady: true,
  progress: 0,
  capture: { enabled: false, progress: 0, tier: null as null | "high" | "medium" | "low", loader: false, loaderProgress: 0 },
  journey: null as null | { onReady: () => void },
  overlayProps: null as null | { onLinearView: () => void },
}));

vi.mock("@/components/theme/ThemeProvider", () => ({
  useTheme: () => ({ resolved: "dark", ready: ctl.themeReady }),
}));
vi.mock("@/components/experience/quality", () => ({
  detectExperienceCapabilities: () => ctl.caps,
}));
vi.mock("@/components/experience/useExperienceProgress", () => ({
  useExperienceProgress: () => ({ progress: ctl.progress, capture: ctl.capture, scrollRange: 1000 }),
}));
vi.mock("@/components/experience/useSmoothScroll", () => ({ useSmoothScroll: () => {} }));
vi.mock("@/components/experience/SceneHost", () => ({
  useSceneHostAvailable: () => ctl.sceneHost,
  useSceneJourney: (journey: typeof ctl.journey) => { ctl.journey = journey; },
}));
vi.mock("@/components/experience/audio", () => ({
  createAmbientAudio: () => ({
    isEnabled: () => false, enable: async () => {}, setEnabled: async () => {}, dispose: () => {}, cue: () => {},
  }),
}));
vi.mock("@/components/experience/ExperienceOverlay", () => ({
  ExperienceOverlay: (props: { onLinearView: () => void }) => {
    ctl.overlayProps = props;
    return <div data-testid="overlay" />;
  },
}));
// Focusability (tabIndex) of the real linear sections is the StaticExperience's own contract; the
// stand-in only supplies the ids the focus hand-over targets.
vi.mock("@/components/experience/StaticExperience", () => ({
  StaticExperience: () => (
    <div data-testid="static">
      {["experience-hero", "experience-product-a", "experience-product-b", "experience-manifesto", "experience-vision"].map((id) => (
        <section key={id} id={id} tabIndex={-1} />
      ))}
    </div>
  ),
}));
vi.mock("@/components/experience/ExperienceLoader", () => ({
  ExperienceLoader: () => <div data-testid="loader" />,
}));
vi.mock("@/components/experience/SoundPrompt", () => ({
  SoundPrompt: () => <div data-testid="sound-prompt" />,
}));

import { YulaExperience } from "@/components/experience/YulaExperience";
import { evaluateTimeline } from "@/components/experience/timeline";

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
  { slug: "b", claims: [{}], screenshots: [] },
] as never;

/** A real timeline progress that lies in `stage` (and on product `index` while in the works). */
function progressIn(stage: string, index?: number): number {
  for (let step = 0; step <= 4000; step += 1) {
    const frame = evaluateTimeline(step / 4000, "desktop");
    if (frame.stage === stage && (index === undefined || frame.productIndex === index)) return step / 4000;
  }
  throw new Error(`no progress in ${stage}`);
}

function mockMedia(matching: string[]) {
  window.matchMedia = ((query: string) => ({
    matches: matching.includes(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never;
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  ctl.caps = { available: true, software: false, tier: "high" };
  ctl.sceneHost = true;
  ctl.themeReady = true;
  ctl.progress = 0;
  ctl.capture = { enabled: false, progress: 0, tier: null, loader: false, loaderProgress: 0 };
  ctl.journey = null;
  mockMedia([]);
  window.scrollTo = vi.fn() as never;
  Element.prototype.scrollIntoView = scrollIntoView as never;
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
});

// React commits state set inside timers only when act() ends, so effects that
// react to a transition (the opening card leaving) need the clock in small steps.
const flush = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)); });
};
/** The opening card passes and the canvas reports ready: the journey is live. */
async function openJourney() {
  await flush(200);
  act(() => ctl.journey!.onReady());
  await flush(5_000);
}
const scrolledTo = () => scrollIntoView.mock.contexts as Element[];

describe("YulaExperience deep links after the opening card", () => {
  it("honours a known scene hash once the card leaves, not before", async () => {
    window.history.replaceState(null, "", "/#scene-3-products");
    const target = document.createElement("section");
    target.id = "scene-3-products";
    document.body.appendChild(target);
    render(<YulaExperience products={products} copy={copy} />);
    await flush(200);
    // the card pins the page to the top while it is shown
    expect(scrollIntoView).not.toHaveBeenCalled();
    act(() => ctl.journey!.onReady());
    await flush(5_000);
    expect(scrolledTo()).toEqual([target]);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "instant" });
  });

  it("ignores a hash that is not one of the seven scene ids", async () => {
    window.history.replaceState(null, "", "/#scene-9-unknown");
    const stray = document.createElement("section");
    stray.id = "scene-9-unknown";
    document.body.appendChild(stray);
    render(<YulaExperience products={products} copy={copy} />);
    await openJourney();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("does not throw on a malformed hash", async () => {
    window.history.replaceState(null, "", "/#%E0%A4%A");
    render(<YulaExperience products={products} copy={copy} />);
    await expect(openJourney()).resolves.toBeUndefined();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("lands on an #experience-* anchor of the linear document when the opening gives up", async () => {
    window.history.replaceState(null, "", "/#experience-manifesto");
    const { getByTestId } = render(<YulaExperience products={products} copy={copy} />);
    // the canvas never becomes ready: the card times out and the linear document is shown
    await flush(10_500);
    expect(getByTestId("static")).toBeTruthy();
    expect(scrolledTo().map((el) => el.id)).toEqual(["experience-manifesto"]);
  });

  it("keeps asking for the restored scroll position a bounded number of times", async () => {
    // The browser had restored 240 when the card pinned the page; afterwards the short page sits at 0.
    let reads = 0;
    Object.defineProperty(window, "scrollY", { get: () => (reads++ === 0 ? 240 : 0), configurable: true });
    render(<YulaExperience products={products} copy={copy} />);
    await flush(10_500);
    const scrollTo = window.scrollTo as unknown as ReturnType<typeof vi.fn>;
    const restores = () => scrollTo.mock.calls.filter((call) => call[0] === 0 && call[1] === 240);
    // the test page cannot reach the spot, so it retries, bounded
    expect(restores().length).toBeGreaterThan(5);
    expect(restores().length).toBeLessThanOrEqual(41);
    const settled = restores().length;
    await flush(2_000);
    expect(restores()).toHaveLength(settled);
  });

  it("also honours a scene hash without an opening card (reduced motion), leaving the page unlocked", async () => {
    mockMedia(["(prefers-reduced-motion: reduce)"]);
    window.history.replaceState(null, "", "/#scene-3-products");
    const target = document.createElement("section");
    target.id = "scene-3-products";
    document.body.appendChild(target);
    render(<YulaExperience products={products} copy={copy} />);
    await flush(500);
    expect(document.documentElement.style.overflow).toBe("");
    expect(scrolledTo()).toEqual([target]);
  });
});

describe("YulaExperience switch to the linear view", () => {
  const cases: Array<[string, () => number, string]> = [
    ["hero", () => progressIn("hero"), "experience-hero"],
    ["a work", () => progressIn("portfolio", 1), "experience-product-b"],
    ["the mission", () => progressIn("mission"), "experience-manifesto"],
    ["the vision", () => progressIn("vision"), "experience-vision"],
  ];
  it.each(cases)("moves the visitor and focus to the content they were reading (%s)", async (_label, progress, id) => {
    ctl.progress = progress();
    const { container } = render(<YulaExperience products={products} copy={copy} />);
    await openJourney();
    scrollIntoView.mockClear();
    act(() => ctl.overlayProps!.onLinearView());
    await flush(50);
    const target = container.querySelector<HTMLElement>(`#${id}`)!;
    expect(target).toBeTruthy();
    expect(scrolledTo()).toEqual([target]);
    expect(document.activeElement).toBe(target);
  });

  it("does not steal focus on a fallback to the linear document", async () => {
    ctl.caps = { available: false, software: false, tier: "low" };
    render(<YulaExperience products={products} copy={copy} />);
    await flush(50);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });
});
