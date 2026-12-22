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
  const parts = (page as ReactElement<{ children: ReactElement<{ copy?: ExperienceCopy }>[] }>).props.children;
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
});
