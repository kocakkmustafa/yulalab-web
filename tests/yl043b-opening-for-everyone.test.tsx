// @vitest-environment jsdom
// YL-043: the 3D opening by keyboard and by screen reader. Real page copy, real journey, real linear document; three.js
// and the probe are mocked. What is drawn (rings, contrast, places) is measured in the browser: e2e/experience-everyone-*.
import { readFileSync } from "node:fs";
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { ExperienceClosingContent, ExperienceOverlay } from "@/components/experience/ExperienceOverlay";
import { applyExperienceTheme } from "@/components/experience/theme";
import { evaluateTimeline } from "@/components/experience/timeline";
import type { ExperienceCopy, ExperienceProduct } from "@/components/experience/types";
import { composite, contrast, MIN_RATIO, parseBlocks, readGlobalsCss, toRgb } from "../scripts/contrast-audit";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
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
vi.mock("@/components/experience/audio", () => {
  let on = false;
  return {
    createAmbientAudio: () => ({
      isEnabled: () => on,
      enable: async () => { on = true; },
      setEnabled: async (next: boolean) => { on = next; },
      cue() {},
      dispose: async () => { on = false; },
    }),
  };
});
vi.mock("@/components/experience/SceneHost", () => ({
  useSceneHostAvailable: () => true,
  useSceneJourney: (journey: typeof ctl.journey) => { ctl.journey = journey; },
}));

import { YulaExperience } from "@/components/experience/YulaExperience";

vi.setConfig({ testTimeout: 60_000 });
const MESSAGES = { tr, en, ar } as const;
type Locale = keyof typeof MESSAGES;
const LOCALES = Object.keys(MESSAGES) as Locale[];
const CSS = readFileSync("src/components/experience/Experience.module.css", "utf8");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  window.scrollTo = vi.fn() as never;
  Element.prototype.scrollIntoView = vi.fn() as never;
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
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

async function pageProps(locale: Locale) {
  ctl.messages = MESSAGES[locale];
  vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
  const page = await LandingPage({ params: Promise.resolve({ locale }) });
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  return parts.find((part) => part.props.copy)!.props as unknown as { copy: ExperienceCopy; products: ExperienceProduct[] };
}
const inPage = (locale: Locale, children: ReactElement) => (
  <NextIntlClientProvider locale={locale} messages={MESSAGES[locale] as never} timeZone="UTC"><ThemeProvider>{children}</ThemeProvider></NextIntlClientProvider>
);

/** What a media query of this opening says in such a window. */
const applies = (query: string, { reduced = false, width = 1280, height = 800 }) => query.split(",").some((part) => {
  if (part.includes("prefers-reduced-motion")) {
    if (part.includes("no-preference") ? reduced : !reduced) return false;
    if (!/width|height/.test(part)) return true;
  }
  const limits = [...part.matchAll(/\((min|max)-(width|height): ?([\d.]+)px\)/g)];
  return limits.length > 0 && limits.every(([, side, axis, px]) => {
    const size = axis === "width" ? width : height;
    return side === "min" ? size >= Number(px) : size <= Number(px);
  });
});

/** A window of this size; reduced motion shows the linear document. */
async function open(locale: Locale, { reduced = false, width = 1280, height = 800 } = {}) {
  window.matchMedia = ((query: string) => ({
    matches: applies(query, { reduced, width, height }),
    media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })) as never;
  const props = await pageProps(locale);
  const view = render(inPage(locale, (
    <>
      <a href="#main-content" className="skip-link">skip</a>
      <main id="main-content" tabIndex={-1}><YulaExperience {...props} /></main>
    </>
  )));
  await flush(200);
  act(() => ctl.journey!.onReady());
  await flush(6_000);
  return { ...view, ...props };
}
/** Everything a Tab reaches, in document order. */
const stops = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("a[href], button, select, summary")]
  .filter((el) => el.tabIndex >= 0 && !el.closest("[inert], [aria-hidden='true']"));

describe.each(LOCALES)("header of the opening (%s)", (locale) => {
  it.each([["3D journey", false], ["linear document", true]] as const)("says what its parts are: %s", async (_label, reduced) => {
    const { container } = await open(locale, { reduced });
    const header = container.querySelector("header")!;
    const { menuOpen, mainNavigation } = MESSAGES[locale].header;
    expect(header.closest("main"), "it stands inside the content, where a banner may not be").toBeTruthy();
    expect(header.hasAttribute("role")).toBe(false);
    expect(header.querySelector("summary")!.getAttribute("aria-label")).toBe(menuOpen);
    expect([...header.querySelectorAll("nav")].map((nav) => nav.getAttribute("aria-label"))).toEqual([mainNavigation, mainNavigation]);
    // On a phone the menu is drawn last in the line: it is also the last stop.
    const summary = header.querySelector("summary")!;
    const controls = [...header.querySelectorAll("button, select")];
    expect(controls.length).toBeGreaterThan(2);
    for (const control of controls) expect(summary.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it.each([["3D journey", false], ["linear document", true]] as const)("the skip link leads past it: %s", async (_label, reduced) => {
    const { container } = await open(locale, { reduced });
    const link = container.querySelector<HTMLAnchorElement>(".skip-link")!;
    link.focus();
    fireEvent.click(link);
    await flush(50);
    const target = document.activeElement as HTMLElement;
    expect(target.closest("[data-yula-experience]")).toBeTruthy();
    expect(target.closest("header")).toBeNull();
    const next = stops(container).find((stop) => target.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING)!;
    expect(next.closest("header")).toBeNull();
    expect(container.querySelector("header")!.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the way out of the movement has a plain name, twice: in the header and as the first stop after it", async () => {
    const { container } = await open(locale);
    const name = MESSAGES[locale].experience.plainPage;
    const button = container.querySelector<HTMLButtonElement>("header [aria-label^='2D']")!;
    expect(button.getAttribute("aria-label")).toBe(`2D — ${name}`);
    expect(button.title).toBe(name);
    const early = stops(container).filter((stop) => !stop.closest("header, .skip-link"))[0]!;
    expect(early.textContent).toBe(name);
    fireEvent.click(early);
    await flush(50);
    expect(container.querySelector("[data-experience-static]")).toBeTruthy();
    expect(document.activeElement?.closest("[data-experience-static]"), "the focus goes along").toBeTruthy();
  });
});

it("the first stop after the header stands above every stage and the header", () => {
  const level = (rule: string) => Number(CSS.match(new RegExp(`\\n\\.${rule} \\{[^}]*?z-index: (\\d+)`))![1]);
  for (const other of ["stellaStage", "experienceHeader"]) expect(level("plainPage"), other).toBeGreaterThan(level(other));
});

describe("a control that disappears hands its focus on", () => {
  it.each(["soundPromptOn", "soundPromptSkip"])("sound question, %s: to the sound button of the header", async (which) => {
    const { container } = await open("en");
    const button = container.querySelector<HTMLButtonElement>(`button[class*="${which}"]`)!;
    button.focus();
    fireEvent.click(button);
    await flush(50);
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("header [data-sound-control]"));
  });

  it("emblem reset: to the emblem", async () => {
    const { container } = await open("en");
    fireEvent.keyDown(container.querySelector("[data-yula-glyph-control]")!, { key: "ArrowRight" });
    const reset = container.querySelector<HTMLButtonElement>("[data-yula-glyph-reset]")!;
    reset.focus();
    fireEvent.click(reset);
    await flush(50);
    expect(reset.isConnected).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("[data-yula-glyph-control]"));
  });
});

const SOURCE = readFileSync("src/components/experience/YulaExperience.tsx", "utf8");

describe("a low window gets the plain page", () => {
  const LOW = [[844, 390], [960, 540], [1280, 559], [390, 600], [320, 568]] as const;
  const HIGH = [[1280, 560], [768, 560], [390, 601], [390, 844]] as const;
  // The card before the scripts: every size rule of its style, and the two rules of the style sheet.
  const firstView = [...SOURCE.slice(SOURCE.indexOf("const FIRST_VIEW_CSS"), SOURCE.indexOf("let traversalPending")).matchAll(/@media ([^{]+)\{/g)]
    .map((found) => found[1]!);
  const plain = [...CSS.matchAll(/@media ([^{]+)\{\n {2}(?:\.loader \{\n {4}display: none|\.journey\[data-mobile-static-default\] \.open3d \{ display: none)/g)]
    .map((found) => found[1]!).filter((query) => query.includes("height"));

  it.each(LOW)("%i x %i: the linear document, also before the scripts", async (width, height) => {
    const { container } = await open("en", { width, height });
    expect(container.querySelector("[data-experience-static]")).toBeTruthy();
    expect(container.querySelector("[data-yula-loader]")).toBeNull();
    expect(firstView.length).toBeGreaterThan(3);
    expect(firstView.filter((query) => applies(query, { width, height }))).toEqual([]);
    expect(plain).toHaveLength(2);
    expect(plain.every((query) => applies(query, { width, height }))).toBe(true);
  });

  it.each(HIGH)("%i x %i: the scene as before", async (width, height) => {
    const { container } = await open("en", { width, height });
    expect(container.querySelector("[data-experience-stage]")).toBeTruthy();
    expect(applies(firstView[0]!, { width, height })).toBe(true);
    expect(plain.some((query) => applies(query, { width, height }))).toBe(false);
  });
});

describe("the keyboard comes back from the page below", () => {
  const comeBack = async (bottom: number, byKeyboard = true) => {
    const { container } = await open("en");
    const journey = container.querySelector<HTMLElement>("[data-yula-experience]")!;
    journey.getBoundingClientRect = () => new DOMRect(0, bottom - 20_000, 1280, 20_000);
    const link = journey.querySelector<HTMLElement>("[data-experience-stage='closing'] a")!;
    const matches = link.matches.bind(link);
    link.matches = (selector: string) => (selector === ":focus-visible" ? byKeyboard : matches(selector));
    const move = vi.fn();
    window.scrollBy = move as never;
    act(() => link.focus());
    return move.mock.calls;
  };

  it("to a control the page below covers: the opening is shown to its end", async () => {
    expect(await comeBack(300)).toEqual([[{ top: 300 - window.innerHeight, behavior: "instant" }]]);
  });
  it("nothing moves while the opening fills the window, nor under a mouse", async () => {
    expect(await comeBack(window.innerHeight)).toEqual([]);
    cleanup();
    expect(await comeBack(300, false)).toEqual([]);
  });
});

describe("the scroll cue stands on the other side in Arabic", () => {
  const wide = "calc(clamp(28px, 3.5vw, 56px) + min(330px, 25vw) + 40px + var(--safe-right))";
  it("beside the copy on a wide window, at the left edge on a phone, its arrow mirrored", () => {
    expect(CSS).toContain(`[dir="rtl"] .scrollCue { right: ${wide}; left: auto; }`);
    expect(CSS).toContain('[dir="rtl"] .scrollCue { right: auto; left: calc(8px + var(--safe-left)); }');
    expect(CSS).toContain('[dir="rtl"] .scrollCue i::after { right: auto; left: 0; transform: rotate(-135deg); }');
  });
  it("the card before the scripts has it at the same place", () => {
    const cue = 'html[dir="rtl"] ${CUE}';
    expect(SOURCE).toContain(`${cue}{right:${wide.replaceAll(", ", ",")};left:auto}`);
    expect(SOURCE).toContain(`${cue}{right:auto;left:calc(8px + var(--safe-left))}`);
  });
});

describe("what stands outside the room's colours", () => {
  it("on a phone the box of the Arabic copy ends before the cue: a tap reaches the cue", () => {
    const cueEnd = 8 + 44;
    const css = CSS.match(/\[dir="rtl"\] \.heroCopy \{ left: calc\((\d+)px/);
    const card = SOURCE.match(/html\[dir="rtl"\] \$\{HERO\}\{left:calc\((\d+)px/);
    expect(Number(css?.[1])).toBeGreaterThan(cueEnd);
    expect(card?.[1], "the card before the scripts").toBe(css?.[1]);
  });
  it("the emblem hint does not use the colours of the room: text and ground are the theme's own pair", () => {
    const rule = CSS.match(/\n\.glyphHint \{ width: fit-content;[^}]*\}/)![0];
    expect(rule).toContain("background: rgb(var(--yula-exp-rgb) / 0.6)");
    expect(rule).toContain("color: var(--yula-exp-fg)");
  });
  it("the phone's product card has a ground of the theme and text of the theme", () => {
    const at = CSS.indexOf("\n  .productPanel { color: var(--yula-exp-fg); --experience-fg: var(--yula-exp-fg);");
    expect(at).toBeGreaterThan(0);
    expect(CSS.slice(0, at).endsWith("@media (max-width: 767px) {")).toBe(true);
  });
});

describe("the lower edge of the product wall", () => {
  it("is the dark theme's ground in every theme, because the text on the wall is light in every theme", () => {
    const dark = readFileSync("src/app/globals.css", "utf8").match(/--yula-exp-rgb: ([\d ]+);/)![1];
    const rules = [...CSS.matchAll(/\.portfolioStage::after \{([^}]*)\}/g)].map((rule) => rule[1]);
    expect(rules.at(-1)).toContain(`rgb(${dark} / .94), rgb(${dark} / .55) 45%, transparent`);
    expect(rules.join()).not.toContain("var(--yula-exp-rgb)");
  });
});

describe("the focus ring on the product wall", () => {
  const ring = CSS.match(/\.portfolioStage \.productLink:focus-visible \{ outline: (\d+)px solid ([^;]+); outline-offset: (-?\d+)px; \}/)!;
  const reach = Number(ring[1]) + Number(ring[3]);
  const room = CSS.match(/@media \(min-width: 768px\) \{\n  \.portfolioStage \.productPanel \{([^}]*)\}\n([^\n]*)/)!;
  const base = CSS.match(/The spatial gallery owns the image[^@]*@media \(min-width: 768px\) \{\n  \.productPanel \{([^}]*)\}/)![1];

  it("stands outside the round pill, in the colour of the room's text", () => {
    expect(Number(ring[1])).toBeGreaterThanOrEqual(3);
    expect(Number(ring[3])).toBeGreaterThanOrEqual(0);
    // Not currentColor: under the mouse the pill turns round its colours, the ground beside it does not.
    expect(ring[2]).toBe("var(--experience-fg)");
  });
  it("has room in the panel that scrolls, and what stands in the panel keeps its place", () => {
    const pad = Number(room[1].match(/padding: (\d+)px;/)![1]);
    expect(pad).toBeGreaterThan(reach);
    // The panel without padding, and the wider one: each side moves out by exactly the padding.
    expect(base).toContain("padding: 0;");
    expect(base).toContain("bottom: calc(48px + var(--safe-bottom));");
    expect(room[1]).toContain(`bottom: calc(${48 - pad}px + var(--safe-bottom));`);
    expect(base).toContain("width: min(520px, 56vw);");
    expect(room[1]).toContain(`width: calc(min(520px, 56vw) + ${2 * pad}px);`);
    expect(base).toContain("max-height: calc(100dvh - 128px);");
    expect(room[1]).toContain(`max-height: calc(100dvh - ${128 - 2 * pad}px);`);
    expect(CSS).toContain("\n  left: clamp(26px, 5.5vw, 100px);\n  width: min(440px, 38vw);");
    expect(room[1]).toContain(`left: calc(clamp(26px, 5.5vw, 100px) - ${pad}px);`);
    expect(CSS).toContain('.productPanel[data-development-media="true"] { left: auto; right: 6vw; top: 50%; bottom: auto; width: min(390px, 33vw);');
    expect(room[2]).toContain(`right: calc(6vw - ${pad}px); bottom: auto; width: calc(min(390px, 33vw) + ${2 * pad}px);`);
  });
  it("has room in the phone's card too", () => {
    const pads = [...CSS.matchAll(/\n  \.productPanel(?:\[data-development-media="true"\])? \{[^}]*?padding: (\d+)px(?: (\d+)px)?;/g)]
      .flatMap((rule) => [rule[1], rule[2] ?? rule[1]]).map(Number);
    expect(pads).toEqual([20, 20, 10, 14]);
    expect(Math.min(...pads)).toBeGreaterThan(reach);
  });
});

describe("a change of stage is said", () => {
  const scrollTo = async (container: HTMLElement, share: number) => {
    const journey = container.querySelector<HTMLElement>("[data-yula-experience]")!;
    const range = 20_000 - window.innerHeight;
    for (const el of [journey, document.documentElement, document.body]) {
      for (const size of ["offsetHeight", "scrollHeight"]) Object.defineProperty(el, size, { value: 20_000, configurable: true });
    }
    journey.getBoundingClientRect = () => new DOMRect(0, -share * range, 1280, 20_000);
    Object.defineProperty(window, "scrollY", { value: share * range, configurable: true, writable: true });
    fireEvent(window, new Event("resize"));
    fireEvent.scroll(window);
    await flush(4_000);
    return journey.dataset.stage;
  };
  afterEach(() => {
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });
    for (const el of [document.documentElement, document.body]) {
      for (const size of ["offsetHeight", "scrollHeight"]) Reflect.deleteProperty(el, size);
    }
  });

  it.each(LOCALES)("politely, once, with the name on the ruler (%s)", async (locale) => {
    const { container, copy } = await open(locale);
    const status = container.querySelector<HTMLElement>("[data-stage-status]")!;
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent, "the first stage is on the page, nothing changed yet").toBe("");
    expect(await scrollTo(container, 0.3)).toBe("portfolio");
    expect(status.textContent).toBe(copy.instruments.works);
    expect(await scrollTo(container, 0)).toBe("hero");
    expect(status.textContent).toBe(copy.instruments.top);
  });
});

describe("colours on the ground that is really there", () => {
  const blocks = parseBlocks(readGlobalsCss());

  it.each([["mission", 0.72], ["vision", 0.783], ["hero", 0], ["portfolio", 0.235], ["stella", 0.935]] as const)("the focus ring at %s reaches 3:1 in both themes", async (stage, progress) => {
    const props = await pageProps("en");
    for (const theme of ["dark", "light"] as const) {
      const frame = applyExperienceTheme(evaluateTimeline(progress, "desktop"), theme);
      expect(frame.stage).toBe(stage);
      const { container, unmount } = render(inPage("en", (
        <ExperienceOverlay {...props} frame={frame} tier="low" soundEnabled={false} onSoundToggle={() => {}} onLinearView={() => {}} />
      )));
      const { style } = container.querySelector<HTMLElement>("header")!.parentElement!;
      const ground = style.getPropertyValue("--experience-ground").split(" ").map(Number) as [number, number, number];
      expect(contrast(toRgb(style.getPropertyValue("--yula-focus") || blocks[theme].focus!), ground), theme).toBeGreaterThanOrEqual(3);
      unmount();
    }
  });

  it("what has a ground of the theme keeps the ring of the theme", () => {
    const own = ".overlay :is(.mobileNavigation nav, .previewDialog) { --yula-focus: ";
    expect(CSS).toContain(`\n${own}${blocks.dark.focus};`);
    expect(CSS).toContain(`\n:global(:root[data-theme="light"]) ${own}${blocks.light.focus};`);
  });

  it("the skip button of the opening card reaches 4.5:1 on black", () => {
    const alpha = Number(CSS.match(/\.loaderSkip \{[^}]*\n {2}color: rgba\(255, 255, 255, ([\d.]+)\)/)![1]);
    expect(contrast(composite([0, 0, 0], [255, 255, 255, alpha]), [0, 0, 0])).toBeGreaterThanOrEqual(MIN_RATIO);
  });
});

it("the year of the site is the year in Istanbul, not of the machine", async () => {
  const zone = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    vi.useRealTimers(); // the clock of this file does not move Date
    vi.setSystemTime(new Date("2026-12-31T21:30:00Z"));
    const { copy } = await pageProps("tr");
    const { container } = render(<ExperienceClosingContent copy={copy} headingId="x" />);
    expect(container.textContent).toContain("© 2027 Yula Lab");
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
