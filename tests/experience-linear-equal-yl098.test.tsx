// @vitest-environment jsdom
// YL-098: the 3D opening moves by itself with the page, and the linear page is its equal for a person who gets no
// scene (less motion, no WebGL, no script, their own choice). Both are drawn here from the real texts, in every
// language: each heading, paragraph and link of the journey must also stand on the linear page. What the linear
// page leaves out on purpose is named below, with the reason; anything new that is missing fails.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { ExperienceOverlay } from "@/components/experience/ExperienceOverlay";
import { StaticExperience } from "@/components/experience/StaticExperience";
import { evaluateTimeline } from "@/components/experience/timeline";
import type { ExperienceCopy, ExperienceProduct } from "@/components/experience/types";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { localePath, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";

const catalogue = (locale: string) =>
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as AbstractIntlMessages;

type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children) }));
vi.mock("@/i18n/navigation", async () => {
  const { useLocale } = await import("next-intl");
  const { localePath } = await import("@/i18n/locales");
  return {
    usePathname: () => "/",
    useRouter: () => ({ replace: vi.fn() }),
    Link: function Link({ href, children, ...props }: AnchorProps) {
      return createElement("a", { ...props, href: localePath(useLocale() as Locale, href) }, children);
    },
  };
});
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale, namespace = "experience" }: { locale: string; namespace?: string }) =>
    createTranslator({ locale, messages: catalogue(locale), namespace } as Parameters<typeof createTranslator>[0]),
}));
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: () => null }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));
vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanup);

async function load(locale: Locale) {
  vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
  const page = await LandingPage({ params: Promise.resolve({ locale }) });
  vi.unstubAllEnvs();
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  return parts.find((part) => part.props.copy)!.props as unknown as { copy: ExperienceCopy; products: ExperienceProduct[] };
}

const plain = (text: string | null) => (text ?? "").replace(/[↗↘]/g, "").replace(/\s+/g, " ").trim();
/** Texts and links of one part of the page. */
function parts(root: ParentNode) {
  const seen = [...root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, p, dt, dd, li, a, [class*='productMeta'] span, [data-lifecycle]")];
  return {
    texts: new Set(seen.filter((el) => el.tagName !== "A").map((el) => plain(el.textContent)).filter(Boolean)),
    links: new Set(seen.filter((el) => el.tagName === "A").map((el) => `${el.getAttribute("href")} ${plain(el.textContent)}`)),
  };
}

describe.each(SUPPORTED_LOCALES)("the linear page says what the journey says (%s)", (locale) => {
  it("every heading, paragraph and link", async () => {
    const { copy, products } = await load(locale);
    const draw = (children: ReactElement) => render(
      <NextIntlClientProvider locale={locale} messages={catalogue(locale)} timeZone="UTC"><ThemeProvider>{children}</ThemeProvider></NextIntlClientProvider>,
    ).container;
    const noop = () => {};
    const journey = draw(<ExperienceOverlay copy={copy} products={products} frame={evaluateTimeline(0, "desktop")} tier="high" soundEnabled={false} onSoundToggle={noop} onLinearView={noop} />);
    const linear = draw(<StaticExperience copy={copy} products={products} soundEnabled={false} onSoundToggle={noop} />);
    const stages = [...journey.querySelectorAll<HTMLElement>("[data-experience-stage]")];
    // The crossing holds no text.
    expect(stages.map((s) => s.dataset.experienceStage)).toEqual(["hero", "portfolio", "proof", "crossing", "mission", "vision", "values", "stella", "closing"]);

    const [a, b] = [stages.map(parts), parts(linear)];
    const texts = new Set(a.flatMap((p) => [...p.texts]));
    const links = new Set(a.flatMap((p) => [...p.links]));
    expect(texts.size).toBeGreaterThan(30);
    // Left out on purpose: the caption of pictures that only the scene shows, and the link to all projects, which
    // stands below on the same page in both cases (next test).
    expect({ texts: [...texts].filter((t) => !b.texts.has(t)), links: [...links].filter((l) => !b.links.has(l)) })
      .toEqual({ texts: [copy.ui.previewNote], links: [`${localePath(locale, "/projects")} ${copy.portfolio.allProjects}`] });
  });
});

it("the link to all projects stands in the scenes below the journey, drawn with and without 3D", () => {
  const source = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../src", file), "utf8");
  expect(source("app/[locale]/page.tsx").match(/<HomeScenes /g)).toHaveLength(2);
  expect(source("components/landing/HomeScenes.tsx")).toContain("<Scene3Products ");
  expect(source("components/landing/Scene3Products.tsx")).toContain('href={localePath(locale, "/projects")}');
});
