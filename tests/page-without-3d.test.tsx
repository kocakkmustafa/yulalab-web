// @vitest-environment jsdom
// YL-041: without usable 3D the full page opens right after the first paint. The inline script must give the same answer
// as the scene's own check. Paint, sizes and hydration in a real browser: e2e/experience-first-view.spec.ts.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import { detectExperienceCapabilities } from "@/components/experience/quality";
import { PageWithout3d } from "@/components/landing/PageWithout3d";
import { PAGE_WITHOUT_3D_SCRIPT } from "@/lib/page-without-3d";

vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", async () => {
  const messages = (await import("../messages/tr.json")).default;
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
      createTranslator({ locale, messages, namespace } as never),
  };
});
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: () => null }));

const RENDERER = 1;
const UNMASKED = 2;
let lost = 0;
let asked = 0;
let reduced = false;

type Card = { name?: string; masked?: string; noInfo?: boolean; throws?: "context" | "name" } | null;
function graphics(card: Card) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => {
    asked += 1;
    if (card?.throws === "context") throw new Error("blocked");
    if (!card) return null;
    return {
      RENDERER,
      getExtension: (name: string) => {
        if (name === "WEBGL_lose_context") return { loseContext: () => { lost += 1; } };
        return card.noInfo ? null : { UNMASKED_RENDERER_WEBGL: UNMASKED };
      },
      getParameter: (which: number) => {
        if (card.throws === "name") throw new Error("lost");
        return which === UNMASKED ? card.name : card.masked;
      },
    };
  }) as never);
}

const root = () => document.querySelector<HTMLElement>("#root")!;
const run = () => { new Function(PAGE_WITHOUT_3D_SCRIPT)(); };
const afterFirstFrame = () => vi.advanceTimersByTime(50);

beforeEach(() => {
  lost = 0;
  asked = 0;
  reduced = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  window.matchMedia = ((query: string) => ({ matches: query.includes("reduce") && reduced, media: query })) as never;
  window.history.replaceState(null, "", "/");
  delete (window as { __yulaCan3d?: boolean }).__yulaCan3d;
  document.body.innerHTML = '<div id="root" data-first-view="server"><div data-yula-loader="true"></div></div>';
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("full page for a visitor without 3D", () => {
  const cases: [string, Card, boolean][] = [
    ["a graphics card", { name: "ANGLE (Apple, Apple M3, OpenGL 4.1)" }, true],
    ["a phone", { name: "Adreno (TM) 740" }, true],
    ["no name extension, a card behind it", { noInfo: true, masked: "Mozilla" }, true],
    ["no name extension, software behind it", { noInfo: true, masked: "llvmpipe (LLVM 15)" }, false],
    ["SwiftShader", { name: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)" }, false],
    ["llvmpipe", { name: "llvmpipe (LLVM 17.0.6, 256 bits)" }, false],
    ["software rasterizer", { name: "Software Rasterizer" }, false],
    ["Mesa OffScreen", { name: "Mesa OffScreen" }, false],
    ["no WebGL 2", null, false],
    ["a browser that blocks WebGL", { throws: "context" }, false],
    ["a context that is lost at once", { throws: "name" }, false],
  ];
  it.each(cases)("%s: the same answer as the scene's own check", (_, card, can) => {
    graphics(card);
    const own = detectExperienceCapabilities();
    expect(own.available && !own.software).toBe(can);
    lost = 0;
    run();
    afterFirstFrame();
    expect(root().dataset.firstView).toBe(can ? "server" : "none");
    expect((window as { __yulaCan3d?: boolean }).__yulaCan3d, "the answer for the scene's own check").toBe(can);
    expect(lost, "the test context is given back").toBe(card && card.throws !== "context" ? 1 : 0);
  });

  it("the script's yes serves every check of the scene on this page: no second context", () => {
    graphics({ name: "Adreno (TM) 740" });
    run();
    afterFirstFrame();
    expect(asked).toBe(1);
    // YulaExperience.tsx and SceneHost.tsx both ask.
    expect(detectExperienceCapabilities()).toMatchObject({ available: true, software: false });
    expect(detectExperienceCapabilities()).toMatchObject({ available: true, software: false });
    expect(asked).toBe(1);
    expect(lost).toBe(1);
  });

  it("nothing is asked before the first frame", () => {
    graphics(null);
    run();
    expect(asked).toBe(0);
    expect(root().dataset.firstView).toBe("server");
    afterFirstFrame();
    expect(asked).toBe(1);
  });

  it("React was faster: its state is left alone and no context is made", () => {
    graphics(null);
    run();
    root().dataset.firstView = "card";
    afterFirstFrame();
    expect(root().dataset.firstView).toBe("card");
    expect(asked).toBe(0);
  });

  it("reduced motion and capture frames keep their own way", () => {
    graphics(null);
    reduced = true;
    run();
    afterFirstFrame();
    reduced = false;
    window.history.replaceState(null, "", "/?progress=0.2&capture=1");
    run();
    afterFirstFrame();
    expect(asked).toBe(0);
    expect(root().dataset.firstView).toBe("server");
  });

  it.each([["an ordinary visit", "navigate", 1], ["Back", "back_forward", 0]])("a section named in the address, %s", (_, type, times) => {
    graphics(null);
    document.body.insertAdjacentHTML("beforeend", '<section id="scene-3-products"></section>');
    const scroll = vi.fn();
    document.getElementById("scene-3-products")!.scrollIntoView = scroll;
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type }] as never);
    window.history.replaceState(null, "", "/#scene-3-products");
    run();
    afterFirstFrame();
    expect(root().dataset.firstView).toBe("none");
    expect(scroll).toHaveBeenCalledTimes(times as number);
  });

  it("the card is hidden by the answer, and only by it", () => {
    const rule = /^\[data-first-view="none"\][^{]*\{[^}]*\}$/m.exec(readFileSync("src/app/globals.css", "utf8"));
    expect(rule, "the rule in globals.css").not.toBeNull();
    document.head.innerHTML = `<style>${rule![0]}</style>`;
    const card = document.querySelector("[data-yula-loader]")!;
    expect(getComputedStyle(card).display).not.toBe("none");
    root().dataset.firstView = "none";
    expect(getComputedStyle(card).display).toBe("none");
    document.head.innerHTML = "";
  });

  it("the script reaches the page unescaped", () => {
    vi.stubGlobal("window", undefined); // where the HTML is written there is none
    const html = renderToStaticMarkup(<PageWithout3d />);
    vi.unstubAllGlobals();
    expect(html).toContain(`<script>${PAGE_WITHOUT_3D_SCRIPT}</script>`);
    expect(PAGE_WITHOUT_3D_SCRIPT).not.toMatch(/<\/|<!--/);
  });

  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: unknown; children?: Part }>;
  it.each([["1", true], ["", false]])("home page, 3D switch %j: script behind the opening: %s", async (flag, there) => {
    vi.useRealTimers();
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", flag);
    const { default: LandingPage } = await import("@/app/[locale]/page");
    const page = (await LandingPage({ params: Promise.resolve({ locale: "tr" }) })) as ReactElement<{ children: Part[] }>;
    const parts = page.props.children;
    const at = parts.findIndex((part) => part.type === PageWithout3d);
    expect(at > -1).toBe(there);
    if (there) expect(at, "after the opening, which it looks for").toBe(parts.findIndex((part) => (part.props.children ?? part).props.copy) + 1);
  });
});
