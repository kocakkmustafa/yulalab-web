// @vitest-environment jsdom
// YL-018d: after a choice in the journey's menu the keyboard focus is on the
// chosen section, in the 3D journey and in the linear document. Real page copy,
// real header, real linear document; three.js and the probe are mocked.
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import type { ExperienceCopy, ExperienceProduct } from "@/components/experience/types";
import ar from "../messages/ar.json";
import tr from "../messages/tr.json";

const ctl = vi.hoisted(() => ({ journey: null as null | { onReady: () => void }, messages: {} as object }));
type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children) }));
vi.mock("@/i18n/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: vi.fn() }),
  Link: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale, namespace = "experience" }: { locale: string; namespace?: string }) =>
    createTranslator({ locale, messages: ctl.messages, namespace } as Parameters<typeof createTranslator>[0]),
}));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));
vi.mock("@/components/experience/quality", () => ({
  detectExperienceCapabilities: () => ({ available: true, software: false, tier: "high" }),
}));
vi.mock("@/components/experience/useSmoothScroll", () => ({ useSmoothScroll: () => {} }));
vi.mock("@/components/experience/SceneHost", () => ({
  useSceneHostAvailable: () => true,
  useSceneJourney: (journey: typeof ctl.journey) => { ctl.journey = journey; },
}));

import { YulaExperience } from "@/components/experience/YulaExperience";

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  window.scrollTo = vi.fn() as never;
  Element.prototype.scrollIntoView = vi.fn() as never;
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const flush = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)); });
};

async function open(locale: "tr" | "ar", reducedMotion: boolean) {
  const messages = locale === "tr" ? tr : ar;
  ctl.messages = messages;
  window.matchMedia = ((query: string) => ({
    matches: reducedMotion && query.includes("prefers-reduced-motion"), media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })) as never;
  vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
  const page = await LandingPage({ params: Promise.resolve({ locale }) });
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  const props = parts.find((part) => part.props.copy)!.props as unknown as { copy: ExperienceCopy; products: ExperienceProduct[] };
  const view = render(
    <NextIntlClientProvider locale={locale} messages={messages as never} timeZone="UTC">
      <ThemeProvider><YulaExperience {...props} /></ThemeProvider>
    </NextIntlClientProvider>,
  );
  await flush(200);
  act(() => ctl.journey!.onReady());
  await flush(6_000);
  return { ...view, copy: props.copy };
}

const choices = [
  ["experience-portfolio", "projects"],
  ["experience-manifesto", "manifesto"],
  ["experience-proof", "transparency"],
] as const;

describe.each(["tr", "ar"] as const)("journey menu focus (%s)", (locale) => {
  it.each([["3D journey", false], ["linear document, reduced motion", true]] as const)("lands on the chosen section: %s", async (_label, reduced) => {
    const { container, copy } = await open(locale, reduced);
    expect(Boolean(container.querySelector("[data-experience-static]"))).toBe(reduced);
    const menu = container.querySelector("details")!;
    for (const [id, label] of choices) {
      menu.open = true;
      const link = menu.querySelector<HTMLAnchorElement>(`a[href="#${id}"]`)!;
      link.focus();
      fireEvent.click(link);
      await flush(50);
      expect(menu.open).toBe(false);
      expect(document.activeElement?.id).toBe(id);
      // The 3D target has no content of its own: it must say which section it is.
      if (!reduced) expect(document.activeElement?.getAttribute("aria-label")).toBe(copy.navigation[label]);
    }
  });

  // YL-043: the menu line of a wide window and the main link of the opening do the same.
  it.each([["3D journey", false], ["linear document, reduced motion", true]] as const)("the desktop menu lands on the chosen section: %s", async (_label, reduced) => {
    const { container } = await open(locale, reduced);
    const nav = container.querySelector<HTMLElement>("[data-yula-experience] header > nav")!;
    for (const [id] of choices) {
      const link = nav.querySelector<HTMLAnchorElement>(`a[href="#${id}"]`)!;
      link.focus();
      fireEvent.click(link, { metaKey: true }); // opens elsewhere: the focus stays
      await flush(50);
      expect(document.activeElement).toBe(link);
      fireEvent.click(link);
      await flush(50);
      expect(document.activeElement?.id).toBe(id);
    }
  });

  it("the main link of the 3D opening lands on the products", async () => {
    const { container } = await open(locale, false);
    const link = container.querySelector<HTMLAnchorElement>('[data-experience-stage="hero"] a[href="#experience-portfolio"]')!;
    link.focus();
    fireEvent.click(link);
    await flush(50);
    expect(document.activeElement?.id).toBe("experience-portfolio");
  });

  it("from a chosen section the next Tab goes into the stage that is shown, not back to the header", async () => {
    const { container } = await open(locale, false);
    const target = container.querySelector<HTMLElement>("#experience-portfolio")!;
    target.focus();
    expect(fireEvent.keyDown(target, { key: "Tab", shiftKey: true })).toBe(true); // backwards is the browser's
    expect(document.activeElement).toBe(target);
    expect(fireEvent.keyDown(target, { key: "Tab" })).toBe(false);
    expect(document.activeElement?.closest("[data-experience-stage]")?.getAttribute("data-active")).toBe("true");
    const link = document.activeElement as HTMLElement;
    expect(fireEvent.keyDown(link, { key: "Tab" })).toBe(true); // elsewhere nothing is taken over
  });

  it("a control that cannot take the focus does not swallow the Tab key", async () => {
    const { container } = await open(locale, false);
    const target = container.querySelector<HTMLElement>("#experience-portfolio")!;
    const controls = [...container.querySelectorAll<HTMLElement>('[data-experience-stage][data-active="true"] :is(a[href], button)')];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) control.focus = () => {}; // as the browser does with display: none
    target.focus();
    expect(fireEvent.keyDown(target, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(target);
  });

  it("every section of the linear document says its own heading", async () => {
    const { container } = await open(locale, true);
    const sections = [...container.querySelectorAll<HTMLElement>("[data-experience-static] > section")].slice(1);
    expect(sections.length).toBeGreaterThanOrEqual(6);
    for (const section of sections) {
      const heading = document.getElementById(section.getAttribute("aria-labelledby") ?? "");
      expect(heading?.textContent?.trim(), section.id).toBeTruthy();
      expect(section.contains(heading), section.id).toBe(true);
    }
  });
});
