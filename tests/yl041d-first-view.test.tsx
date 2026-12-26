// @vitest-environment jsdom
// YL-041d: title and main link stand on the opening card from the server HTML on. Real page copy, real hero, real
// linear document and card; three.js and the probe are mocked. Positions and pixels: e2e/experience-first-view.spec.ts.
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { YulaExperience } from "@/components/experience/YulaExperience";
import tr from "../messages/tr.json";

const ctl = vi.hoisted(() => ({ journey: null as null | { onReady: () => void; onContextLost: () => void }, webgl: true }));
type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children) }));
vi.mock("@/i18n/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: vi.fn() }),
  Link: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", async () => {
  const messages = (await import("../messages/tr.json")).default;
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
      createTranslator({ locale, messages, namespace } as never),
  };
});
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));
vi.mock("@/components/experience/quality", () => ({
  detectExperienceCapabilities: () => ({ available: ctl.webgl, software: false, tier: "high" }),
}));
vi.mock("@/components/experience/useSmoothScroll", () => ({ useSmoothScroll: () => {} }));
vi.mock("@/components/experience/SceneHost", () => ({
  useSceneHostAvailable: () => true,
  useSceneJourney: (journey: typeof ctl.journey) => { ctl.journey = journey; },
}));

vi.setConfig({ testTimeout: 60_000 });

const LINK = 'a[href="#experience-portfolio"]';
const HERO_LINK = `[data-experience-stage="hero"] ${LINK}`;
let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
  window.scrollTo = vi.fn() as never;
  Element.prototype.scrollIntoView = vi.fn() as never;
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })) as never;
  window.history.replaceState(null, "", "/");
  ctl.webgl = true;
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)); });
};

async function serverPage() {
  const page = await LandingPage({ params: Promise.resolve({ locale: "tr" }) });
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: unknown; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  const app = (
    <NextIntlClientProvider locale="tr" messages={tr as never} timeZone="UTC">
      <ThemeProvider>{createElement(YulaExperience, parts.find((part) => part.props.copy)!.props as never)}</ThemeProvider>
    </NextIntlClientProvider>
  );
  const html = renderToString(app);
  host.innerHTML = html;
  // A browser that runs scripts keeps the content of <noscript> as text.
  host.querySelectorAll("noscript").forEach((el) => { el.textContent = ""; });
  return { html, hydrate: () => act(async () => { root = hydrateRoot(host, app); }) };
}
const experience = () => host.querySelector<HTMLElement>("[data-yula-experience]")!;
const viewport = () => host.querySelector('[data-experience-stage="hero"]')!.closest("[data-yula-experience] > div")!;

describe("first view on the opening card", () => {
  it("server HTML: one title, the main link and the card, and nothing hides the linear document inline", async () => {
    const { html } = await serverPage();
    expect(experience().dataset.firstView).toBe("server");
    expect(host.querySelectorAll("h1")).toHaveLength(1);
    expect(host.querySelector(`#experience-hero ${LINK}`)).toBeTruthy();
    expect(host.querySelector("[data-yula-loader]")).toBeTruthy();
    const linear = host.querySelector<HTMLElement>("[data-yula-static]")!;
    expect(linear.getAttribute("style")).toBeNull();
    expect(linear.hasAttribute("inert") || linear.hasAttribute("aria-hidden")).toBe(false);
    // The rules reach the browser unescaped and step aside when <noscript> is live.
    expect(html).toContain('[data-first-view="server"]:not(:has(> noscript > style, #experience-portfolio:target)) #experience-hero');
  });

  it("while the card runs and the 3D file never comes: one title, a reachable main link, then the linear document", async () => {
    const errors = vi.spyOn(console, "error");
    const { hydrate } = await serverPage();
    await hydrate();
    await flush(3_000);
    expect(errors).not.toHaveBeenCalled();
    expect(experience().dataset.firstView).toBe("card");
    expect(host.querySelector("[data-yula-loader]")).toBeTruthy();
    expect(host.querySelectorAll("h1")).toHaveLength(1);
    expect(host.querySelector(HERO_LINK)!.closest("[inert], [aria-hidden='true']")).toBeNull();
    const link = host.querySelector<HTMLAnchorElement>(HERO_LINK)!;
    link.focus();
    await flush(8_000);
    expect(experience().dataset.experienceFallback).toBe("true");
    expect(experience().dataset.firstView).toBeUndefined();
    expect(host.querySelectorAll("h1")).toHaveLength(1);
    expect(document.activeElement).toBe(host.querySelector(`#experience-hero ${LINK}`));
  });

  it.each([true, false])("keeps the focus of the main link through hydration (WebGL: %s)", async (webgl) => {
    ctl.webgl = webgl;
    const { hydrate } = await serverPage();
    host.querySelector<HTMLAnchorElement>(`#experience-hero ${LINK}`)!.focus();
    await hydrate();
    await flush(50);
    expect(document.activeElement).toBe(host.querySelector(webgl ? HERO_LINK : `#experience-hero ${LINK}`));
  });

  it("a click on the card's main link shortens the card and lands on the section with the focus", async () => {
    const { hydrate } = await serverPage();
    await hydrate();
    await flush(500);
    const link = host.querySelector<HTMLAnchorElement>(HERO_LINK)!;
    link.focus();
    expect(fireEvent.click(link, { metaKey: true }), "a new-tab click stays the browser's").toBe(true);
    expect(fireEvent.click(link)).toBe(false);
    expect(window.location.hash).toBe("#experience-portfolio");
    await flush(50);
    expect(Number(host.querySelector<HTMLElement>("[data-yula-loader]")!.dataset.loaderProgress)).toBeCloseTo(0.9, 2);
    act(() => ctl.journey!.onReady());
    await flush(500);
    expect(host.querySelector("[data-yula-loader]")).toBeNull();
    expect(viewport().hasAttribute("inert")).toBe(false);
    expect(document.activeElement?.id).toBe("experience-portfolio");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("the main link tapped before hydration: the card is shortened and opens at the section", async () => {
    const { hydrate } = await serverPage();
    window.history.replaceState(null, "", "/#experience-portfolio");
    await hydrate();
    await flush(500);
    expect(Number(host.querySelector<HTMLElement>("[data-yula-loader]")!.dataset.loaderProgress)).toBeCloseTo(0.9, 2);
    act(() => ctl.journey!.onReady());
    await flush(500);
    expect(host.querySelector("[data-yula-loader]")).toBeNull();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("the renderer fails while the card runs: no committed state hides the title or has a card over it", async () => {
    const { hydrate } = await serverPage();
    await hydrate();
    await flush(500);
    host.querySelector<HTMLAnchorElement>(HERO_LINK)!.focus();
    const bad: string[] = [];
    const observer = new MutationObserver(() => {
      const linear = host.querySelector<HTMLElement>("[data-yula-static]");
      if (linear && (linear.style.display === "none" || linear.hasAttribute("inert") || host.querySelector("[data-yula-loader]"))) {
        bad.push(linear.outerHTML.slice(0, 120));
      }
    });
    observer.observe(host, { childList: true, subtree: true, attributes: true });
    await act(async () => { ctl.journey!.onContextLost(); });
    await flush(50);
    observer.disconnect();
    expect(bad).toEqual([]);
    expect(host.querySelectorAll("h1")).toHaveLength(1);
    expect(document.activeElement).toBe(host.querySelector(`#experience-hero ${LINK}`));
  });

  it("the skip button's focus goes to the journey when the card leaves", async () => {
    const { hydrate } = await serverPage();
    await hydrate();
    await flush(500);
    const skip = host.querySelector<HTMLButtonElement>("[data-yula-loader-skip]")!;
    skip.focus();
    fireEvent.click(skip);
    act(() => ctl.journey!.onReady());
    await flush(500);
    expect(document.activeElement).toBe(experience());
  });

  it("a capture frame of the card stays inert and hidden", async () => {
    window.history.replaceState(null, "", "/?capture=1&progress=0&loader=1&loaderProgress=0.4");
    const { hydrate } = await serverPage();
    await hydrate();
    await flush(50);
    expect(experience().dataset.firstView).toBeUndefined();
    expect(viewport().hasAttribute("inert")).toBe(true);
    expect(viewport().getAttribute("aria-hidden")).toBe("true");
  });

  it.each([["", 700], ["#experience-proof", 700], ["", 0]])("opened without 3D before hydration (%j, at %i px): React keeps the page and the place", async (hash, y) => {
    const { hydrate } = await serverPage();
    // The probe would say yes now: the answer the visitor already sees wins.
    ctl.webgl = true;
    window.history.replaceState(null, "", `/${hash}`);
    vi.stubGlobal("scrollY", y);
    experience().dataset.firstView = "none";
    const shown = [...host.querySelectorAll("[data-yula-static], [data-yula-static] *")];
    await hydrate();
    await flush(1_000);
    // The page is not built a second time: that was one task of 66 ms right after the paint, and an early tap waited for it.
    expect(shown.length).toBeGreaterThan(50);
    expect(shown.filter((node) => !node.isConnected && node.closest("noscript") === null).map((node) => node.outerHTML.slice(0, 80))).toEqual([]);
    expect(experience().dataset.firstView).toBeUndefined();
    expect(experience().dataset.experienceFallback).toBe("true");
    expect(host.querySelector("[data-yula-static] h1")).toBeTruthy();
    expect(host.querySelector("[data-yula-loader]")).toBeNull();
    expect(window.scrollTo).not.toHaveBeenCalled();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(document.documentElement.style.overflow).not.toBe("hidden");
  });
});
