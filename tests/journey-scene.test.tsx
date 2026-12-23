// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { middleOf, SceneLayer } from "@/components/journey/SceneLayer";
import { sceneAllowed } from "@/components/journey/scene";
import { ScrollScene } from "@/components/journey/ScrollScene";

/** YL-106 (WEB-022): the scroll scene, behind NEXT_PUBLIC_JOURNEY_SCENE. The browser part: e2e/journey-scene.spec.ts. */
const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** A window whose media answers and device can be set. */
function told(on: string[], navigator: object = {}): Window {
  return { matchMedia: (query: string) => ({ matches: on.some((name) => query.includes(name)) }), navigator } as unknown as Window;
}

describe("sceneAllowed", () => {
  it.each([
    ["a browser that tells nothing", [], {}],
    ["a strong device", [], { deviceMemory: 8, hardwareConcurrency: 8, connection: { saveData: false, effectiveType: "4g" } }],
  ])("allows %s", (_, on, navigator) => expect(sceneAllowed(told(on, navigator))).toBe(true));

  it.each([
    ["less movement", ["prefers-reduced-motion"], {}],
    ["less data", ["prefers-reduced-data"], {}],
    ["own colours", ["forced-colors"], {}],
    ["data saving", [], { connection: { saveData: true } }],
    ["a slow connection", [], { connection: { effectiveType: "3g" } }],
    ["a very slow connection", [], { connection: { effectiveType: "slow-2g" } }],
    ["little memory", [], { deviceMemory: 2 }],
    ["few cores", [], { hardwareConcurrency: 2 }],
  ])("refuses %s", (_, on, navigator) => expect(sceneAllowed(told(on, navigator))).toBe(false));
});

describe("in the page", () => {
  let host: HTMLElement;
  let mounted: Root;
  let quiet: { matches: boolean; change?: () => void };
  const layer = () => host.querySelector("[data-journey-scene]");
  const settle = () => act(async () => { await vi.dynamicImportSettled(); });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    quiet = { matches: false };
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() { return query.includes("reduced-motion") && quiet.matches; },
      addEventListener: (_: string, fn: () => void) => { quiet.change = fn; },
      removeEventListener: () => { quiet.change = undefined; },
    }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(8); // Whatever machine runs this.
    host = document.body.appendChild(document.createElement("div"));
    mounted = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => mounted.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("comes after the first view, is hidden from readers and has nothing to click", async () => {
    await act(async () => mounted.render(<ScrollScene />));
    expect(layer()).toBeNull();
    window.dispatchEvent(new Event("wheel"));
    await settle();
    expect(layer()?.getAttribute("aria-hidden")).toBe("true");
    expect((layer() as HTMLElement).style.pointerEvents).toBe("none");
    expect(layer()!.textContent).toBe("");
    expect(layer()!.querySelector("a, button, [tabindex]")).toBeNull();
  });

  it("is not fetched while the page itself is still loading, whatever the visitor does", async () => {
    const state = vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    await act(async () => mounted.render(<ScrollScene />));
    window.dispatchEvent(new Event("wheel"));
    await settle();
    expect(layer()).toBeNull();
    state.mockReturnValue("complete");
    window.dispatchEvent(new Event("load"));
    window.dispatchEvent(new Event("wheel"));
    await settle();
    expect(layer()).not.toBeNull();
  });

  it("does not come with less movement, and goes when that is asked for later", async () => {
    quiet.matches = true;
    await act(async () => mounted.render(<ScrollScene />));
    window.dispatchEvent(new Event("wheel"));
    await settle();
    expect(layer()).toBeNull();
    quiet.matches = false;
    await act(async () => quiet.change!());
    window.dispatchEvent(new Event("wheel"));
    await settle();
    expect(layer()).not.toBeNull();
    quiet.matches = true;
    await act(async () => quiet.change!());
    expect(layer()).toBeNull();
  });

  it("draws once per change, in the colour of the product in the middle, and stops with the page", async () => {
    const strokes: [string, number][] = [];
    const ctx = { setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { strokes.push([this.strokeStyle, this.globalAlpha]); }, strokeStyle: "", globalAlpha: 1, lineWidth: 1 };
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx as unknown as null);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => frames.push(fn));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const row = document.body.appendChild(document.createElement("div"));
    row.dataset.journeyRow = "lifeos";
    row.style.setProperty("--brand-fg", "#123456");
    row.getBoundingClientRect = () => ({ top: window.innerHeight / 2 - 100, height: 200 }) as DOMRect;
    await act(async () => mounted.render(<SceneLayer />));
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(strokes).toHaveLength(2);
    expect(strokes[1]).toEqual(["#123456", 0.16]);
    expect(frames).toHaveLength(1); // No loop of its own.
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(2);
    await act(async () => mounted.render(null));
    window.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(2);
    row.remove();
  });
});

it("is walled off: outside the flow, and its content can neither move the page nor make it longer", () => {
  const html = renderToStaticMarkup(<SceneLayer />);
  expect(html).toMatch(/^<div aria-hidden="true" data-journey-scene="" style="position:absolute;inset:0;contain:layout paint;/);
});

it("a row gives its colour only near the middle", () => {
  expect(middleOf(300, 200, 800)).toBe(1);
  expect(middleOf(400, 200, 800)).toBe(0.5);
  expect(middleOf(900, 200, 800)).toBe(0);
  expect(middleOf(0, 0, 0)).toBe(0);
});

it("the switch is fixed at build, and the scene is asked for only behind both switches", () => {
  expect(read("next.config.mjs")).toContain('NEXT_PUBLIC_JOURNEY_SCENE: process.env.NEXT_PUBLIC_JOURNEY_SCENE === "1" ? "1" : "0"');
  const page = read("src/app/[locale]/projects/page.tsx");
  const inside = page.slice(page.indexOf('NEXT_PUBLIC_JOURNEY_PAGES === "1"'), page.indexOf("return <ProjectsIndex />"));
  expect(inside).toContain('process.env.NEXT_PUBLIC_JOURNEY_SCENE === "1" ? await import("@/components/journey/ScrollScene") : null');
  expect(page.match(/ScrollScene"/g)).toHaveLength(1);
  // The drawing itself is only ever asked for later.
  expect(read("src/components/journey/ScrollScene.tsx")).not.toMatch(/^import .*SceneLayer/m);
});
