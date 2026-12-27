// @vitest-environment jsdom
// YL-043: small things of the 3D opening. Real page copy, real journey, real linear document; three.js and the probe are
// mocked. The wider rules for keyboard and screen reader: yl043b-opening-for-everyone.test.tsx.
import { readFileSync } from "node:fs";
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import type { ExperienceCopy, ExperienceProduct } from "@/components/experience/types";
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
const MESSAGES = { tr, en } as const;
type Locale = keyof typeof MESSAGES;
const CSS = readFileSync("src/components/experience/Experience.module.css", "utf8");

/** The window of the test. `resize` turns it like a phone and tells the media queries. */
const view = { width: 1280, height: 800, reduced: false };
const listeners = new Set<() => void>();
const applies = (query: string) => query.split(",").some((part) => {
  if (part.includes("prefers-reduced-motion")) return part.includes("no-preference") !== view.reduced;
  if (part.includes("hover")) return view.width >= 768;
  const limits = [...part.matchAll(/\((min|max)-(width|height): ?([\d.]+)px\)/g)];
  return limits.length > 0 && limits.every(([, side, axis, px]) => {
    const size = axis === "width" ? view.width : view.height;
    return side === "min" ? size >= Number(px) : size <= Number(px);
  });
});
const resize = (width: number, height: number) => act(() => {
  Object.assign(view, { width, height });
  listeners.forEach((listener) => listener());
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  Object.assign(view, { width: 1280, height: 800, reduced: false });
  window.matchMedia = ((query: string) => ({
    get matches() { return applies(query); },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    addListener() {}, removeListener() {},
  })) as never;
  window.scrollTo = vi.fn() as never;
  Element.prototype.scrollIntoView = vi.fn() as never;
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  listeners.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const flush = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)); });
};
const inPage = (locale: Locale, children: ReactElement) => (
  <NextIntlClientProvider locale={locale} messages={MESSAGES[locale] as never} timeZone="UTC"><ThemeProvider>{children}</ThemeProvider></NextIntlClientProvider>
);
async function pageOf(locale: Locale) {
  ctl.messages = MESSAGES[locale];
  vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
  const page = await LandingPage({ params: Promise.resolve({ locale }) });
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  const props = parts.find((part) => part.props.copy)!.props as unknown as { copy: ExperienceCopy; products: ExperienceProduct[] };
  return { props, tree: inPage(locale, (
    <>
      <a href="#main-content" className="skip-link">skip</a>
      <div data-below=""><a href="#above">above</a></div>
      <main id="main-content" tabIndex={-1}>
        <YulaExperience {...props} />
        <section data-below=""><a href="#below">below</a></section>
      </main>
      <footer data-below=""><a href="#footer">footer</a></footer>
    </>
  )) };
}

/** The page with its opening card, as a visitor meets it. */
async function openCard(locale: Locale = "en", after = 200) {
  const { props, tree } = await pageOf(locale);
  const shown = render(tree);
  await flush(after);
  const journey = shown.container.querySelector<HTMLElement>("[data-yula-experience]")!;
  const find = <T extends HTMLElement>(selector: string) => shown.container.querySelector<T>(selector)!;
  return { ...shown, ...props, journey, find };
}
const drawn = () => act(() => ctl.journey!.onReady());
/** The same page after the card has left. */
async function open(locale: Locale = "en") {
  const page = await openCard(locale);
  drawn();
  await flush(6_000);
  return page;
}

it("the opening shows its card first, then the scene", async () => {
  const { journey } = await openCard();
  expect(journey.dataset.loaderVisible).toBe("true");
  drawn();
  await flush(6_000);
  expect([journey.dataset.loaderVisible, journey.dataset.openingStage]).toEqual(["false", "entering"]);
});

it("in Arabic the scroll cue stands above the sound question while that is shown", () => {
  const rule = CSS.match(/@media \(min-width: (\d+)px\) and \(max-width: (\d+)px\) \{\n  \[dir="rtl"\] \.viewport:has\(\.soundPrompt\) \.scrollCue \{ bottom: calc\((\d+)px/)!;
  const [from, to, bottom] = rule.slice(1).map(Number);
  expect(from, "below that the question is a band under the cue").toBe(1400);
  expect(CSS).toContain("@media (max-width: 1399px) {\n  .soundPrompt {");
  expect(to, "wide enough that the two no longer meet").toBeGreaterThanOrEqual(1700);
  expect(bottom, "the question ends 80 px above the edge").toBeGreaterThan(80);
});

it("on a phone the scroll cue stands above the sound question too, only while that is shown", () => {
  // Measured in the browser: the highest band of all languages is 58 px. From 768 px it is one row: yl043c-sound-question.
  const rules = [...CSS.matchAll(/\.viewport:has\(\.soundPrompt\) \.scrollCue \{ bottom: calc\((\d+)px/g)].map((match) => Number(match[1]));
  expect(rules, "Arabic on a wide window, and the phone").toHaveLength(2);
  const start = "@media (max-width: 767px) {\n  .viewport:has(.soundPrompt) .scrollCue { bottom: calc(";
  expect(CSS.split(start)).toHaveLength(2);
  expect(parseInt(CSS.split(start)[1]!, 10)).toBeGreaterThanOrEqual(58 + 8);
});

it("the emblem and its reset come before the scroll cue for the keyboard, as they stand on the page", async () => {
  const { find } = await open();
  fireEvent.keyDown(find("[data-yula-glyph-control]"), { key: "ArrowRight" });
  const places = [find("header a"), find("[data-yula-glyph-control]"), find("[data-yula-glyph-reset]"), find("[class*='scrollCue']")];
  places.reduce((before, after) => {
    expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    return after;
  });
  expect(CSS.match(/\n\.glyphControl \{[^}]*?z-index: (-?\d+)/)![1], "it covers nothing of the overlay").toBe("-1");
});

describe("the rest of the page", () => {
  const covered = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-below]")].map((element) => element.hasAttribute("inert"));
  it("takes no Tab while the card covers it, and takes it again afterwards", async () => {
    const { container, journey } = await openCard();
    expect(covered(container)).toEqual([true, true, true]);
    expect(container.querySelector(".skip-link")!.hasAttribute("inert")).toBe(false);
    drawn();
    await flush(6_000);
    expect(journey.dataset.loaderVisible).toBe("false");
    expect(covered(container)).toEqual([false, false, false]);
  });
  it("is open at once on the plain page, and after the page with the card is gone", async () => {
    view.reduced = true;
    const plain = await openCard();
    expect(plain.find("[data-experience-static]")).toBeTruthy();
    expect(covered(plain.container)).toEqual([false, false, false]);
    cleanup();
    view.reduced = false;
    const card = await openCard();
    const below = [...card.container.querySelectorAll<HTMLElement>("[data-below]")];
    act(() => { view.reduced = true; listeners.forEach((listener) => listener()); });
    await flush(200);
    expect(below.map((element) => element.hasAttribute("inert"))).toEqual([false, false, false]);
  });
  it("leaves the measurement question open: it lies above the card", async () => {
    const { props } = await pageOf("en");
    const { container } = render(inPage("en", (
      <>
        <section data-below="" data-measurement-panel="ask"><button>No</button></section>
        <main><YulaExperience {...props} /><section data-below=""><a href="#a">a</a></section></main>
      </>
    )));
    await flush(200);
    expect(covered(container)).toEqual([false, true]);
  });
  it("keeps what somebody else has closed, and never closes the place of the focus", async () => {
    const { props } = await pageOf("en");
    const { container } = render(inPage("en", (
      <main>
        <YulaExperience {...props} />
        <section data-below="" inert><a href="#a">a</a></section>
        <section data-below=""><button autoFocus>b</button></section>
      </main>
    )));
    await flush(200);
    expect(covered(container)).toEqual([true, false]);
    drawn();
    await flush(6_000);
    expect(covered(container)).toEqual([true, false]);
  });
});

describe("the emblem", () => {
  it("turns to one end by click, then back to the other", async () => {
    const { find } = await open();
    const turns = [0];
    for (let click = 0; click < 24; click += 1) {
      fireEvent.click(find("[data-yula-glyph-control]"));
      turns.push((ctl.journey as unknown as { glyphRotation: number[] }).glyphRotation[1]);
    }
    expect(turns[1]).toBeCloseTo(0.12);
    expect(Math.max(...turns)).toBe(0.65);
    expect(Math.min(...turns)).toBe(-0.65);
    turns.slice(1).forEach((turn, index) => expect(turn, `click ${index + 1} does something`).not.toBe(turns[index]));
  });
  it("its fold button has 24 x 24 px to hit, and nothing beside it moves", () => {
    const rule = CSS.match(/\.glyphFold \{[^}]*\}/)![0];
    const padding = rule.match(/padding: (\d+)px (\d+)px (\d+)px;/)!.slice(1).map(Number);
    const margin = rule.match(/margin: -(\d+)px -(\d+)px -(\d+)px;/)!.slice(1).map(Number);
    const bars = [...CSS.matchAll(/\.glyphFold i \{([^}]*)\}/g)][0]![1];
    const [width, height] = ["width", "height"].map((side) => Number(bars.match(new RegExp(`(?:^|[^-])${side}: (\\d+)px`))![1]));
    expect(margin).toEqual(padding);
    expect(2 * width + Number(rule.match(/gap: (\d+)px/)![1]) + 2 * padding[1]).toBeGreaterThanOrEqual(24);
    expect(height + padding[0] + padding[2]).toBeGreaterThanOrEqual(24);
  });
});

it("on a tablet the sound button is the round one of the phone: same size, word only for screen readers, bars that show on and off", () => {
  const rounds = [...CSS.matchAll(/\n {2}\.soundButton \{([^}]*font-size: 0;[^}]*)\}/g)].map(([, body]) => body!.trim().split(/;\s*/).filter(Boolean).sort());
  expect(rounds, "phone and tablet").toHaveLength(2);
  const [phone, tablet] = rounds as [string[], string[]];
  // The height of 44 px is the button's own at every width.
  expect(CSS).toMatch(/\n\.soundButton \{[^}]*min-height: 44px;/);
  expect(tablet).toEqual(phone.filter((line) => line !== "min-height: 44px"));
  expect(CSS).toMatch(/@media \(min-width: 768px\) and \(max-width: 899\.98px\) \{\n {2}\.soundButton \{/);
  const off = Number(CSS.match(/\n\.soundBars i \{[^}]*height: (\d+)px/)![1]);
  const on = [1, 2, 3].map((bar) => Number(CSS.match(new RegExp(`\\n\\.soundButton\\[data-sound-enabled="true"\\] \\.soundBars i:nth-child\\(${bar}\\) \\{\\s*height: (\\d+)px`))![1]));
  expect(Math.min(...on)).toBeGreaterThan(off);
});

it("the opening card says one sentence, however long it takes", async () => {
  const { find, copy } = await openCard("en", 20);
  const said = new Set<string>();
  for (let step = 0; step < 90 && find("[data-yula-loader]"); step += 1) {
    said.add(find("[data-yula-loader] [role='status'] [class*='srOnly']").textContent!);
    if (step === 40) drawn();
    await flush(50);
  }
  expect([...said], "empty at first: a live region says what comes into it").toEqual(["", copy.loader[0]]);
});

it("the pulsing dot comes to rest within five seconds, fully drawn", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const [, seconds, times] = css.match(/\n\.scene1-pulse \{ animation: scene1-pulse ([\d.]+)s ease-in-out (\d+); \}/)!;
  expect(Number(seconds) * Number(times)).toBeLessThanOrEqual(5);
  expect(css, "it ends where it rests: no jump").toMatch(/@keyframes scene1-pulse \{\s*0%, 100% \{ opacity: 1; \}/);
});

describe("after a change of language", () => {
  async function change(byKeyboard: boolean) {
    const { find, container } = await open("en");
    const list = find<HTMLSelectElement>("header label select");
    const matches = list.matches.bind(list);
    list.matches = (selector: string) => (selector === ":focus-visible" ? byKeyboard : matches(selector));
    list.focus();
    if (byKeyboard) fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.change(list, { target: { value: "tr" } });
    if (byKeyboard) fireEvent.keyDown(list, { key: "Enter" });
    expect(container.contains(document.activeElement)).toBe(true);
    cleanup();
    expect(document.activeElement).toBe(document.body);
    window.history.replaceState(null, "", "/tr");
    const next = await openCard("tr");
    expect(next.journey.dataset.loaderVisible).toBe("true");
    expect(document.activeElement, "nothing behind the card has the focus").toBe(document.body);
    drawn();
    await flush(6_000);
    return next;
  }
  it("chosen by keyboard: the focus is on the language list again", async () => {
    const { find } = await change(true);
    expect(document.activeElement).toBe(find("header label select"));
    // Once only: the next page is not touched.
    cleanup();
    await open("tr");
    expect(document.activeElement).toBe(document.body);
  });
  it("chosen by mouse: no focus ring appears by itself", async () => {
    await change(false);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a choice in the menu", () => {
  const scrollTo = async (journey: HTMLElement, share: number) => {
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
  it("is said once, by its target; scrolling there later is said as before", async () => {
    const { journey, find, copy } = await open();
    const status = find("[data-stage-status]");
    act(() => find("#experience-portfolio").focus());
    expect(await scrollTo(journey, 0.3)).toBe("portfolio");
    expect(status.textContent).toBe("");
    expect(await scrollTo(journey, 0)).toBe("hero");
    expect(status.textContent).toBe(copy.instruments.top);
    expect(await scrollTo(journey, 0.3)).toBe("portfolio");
    expect(status.textContent).toBe(copy.instruments.works);
  });
});

it("without scripts a second skip link leads past the header of the opening", async () => {
  const { tree } = await pageOf("en");
  const page = new DOMParser().parseFromString(renderToString(tree), "text/html");
  const link = page.querySelector<HTMLAnchorElement>("noscript .skip-link")!;
  const target = page.querySelector(link.getAttribute("href")!)!;
  const header = page.querySelector("header")!;
  expect(link.textContent).toBe(en.header.skipToContent);
  expect(link.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(header.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(target.getAttribute("tabindex")).toBe("-1");
  expect(link.closest("noscript")!.parentElement!.closest("noscript")).toBeNull();
});

describe("a phone held sideways and back", () => {
  it("after the opening: no second card, no second entrance", async () => {
    Object.assign(view, { width: 390, height: 844 });
    const { journey, find } = await open();
    resize(844, 390);
    await flush(200);
    expect(find("[data-experience-static]")).toBeTruthy();
    resize(390, 844);
    for (let step = 0; step < 8; step += 1) {
      await flush(50);
      expect(find("[data-yula-loader]")).toBeNull();
      expect([journey.dataset.loaderVisible, journey.dataset.openingStage]).toEqual(["false", "settled"]);
    }
  });
  it.each([["not drawn yet", false], ["drawn", true]])("during the card, scene %s: it goes on where it was", async (_label, ready) => {
    Object.assign(view, { width: 390, height: 844 });
    const { journey } = await openCard();
    if (ready) drawn();
    await flush(2_000);
    resize(844, 390);
    await flush(200);
    expect(journey.dataset.loaderVisible).toBe("false");
    resize(390, 844);
    await flush(100);
    expect(journey.dataset.loaderVisible, "the card is not over").toBe("true");
    drawn();
    await flush(2_200);
    expect(journey.dataset.loaderVisible).toBe("false");
  });
});

describe("the language list says how it opens a language", () => {
  it("in every language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const { header } = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as { header: { languageHint?: string } };
      expect(header.languageHint, locale).toMatch(/Enter|Invio|Entrée|Eingabetaste/);
    }
  });
  it("where there is a keyboard, and not on a phone", async () => {
    const list = (await open()).find("header label select");
    expect(document.getElementById(list.getAttribute("aria-describedby")!)!.textContent).toBe(en.header.languageHint);
    cleanup();
    Object.assign(view, { width: 390, height: 844 });
    const phone = await open();
    for (const select of phone.container.querySelectorAll("label select")) expect(select.hasAttribute("aria-describedby")).toBe(false);
  });
});

describe("the header during its entrance", () => {
  const entering = async () => {
    const page = await openCard();
    drawn();
    for (let step = 0; step < 120 && page.journey.dataset.openingStage !== "entering"; step += 1) await flush(50);
    expect(page.journey.dataset.openingStage).toBe("entering");
    return page;
  };
  const reach = (link: HTMLElement, byKeyboard: boolean) => {
    const matches = link.matches.bind(link);
    link.matches = (selector: string) => (selector === ":focus-visible" ? byKeyboard : matches(selector));
    act(() => link.focus());
  };
  it("is shown at once when the keyboard reaches it", async () => {
    const { journey, find } = await entering();
    expect(journey.dataset.controlsShown).toBeUndefined();
    reach(find("header a"), true);
    expect(journey.dataset.controlsShown).toBe("true");
    expect(CSS).toMatch(/\[data-opening-stage="entering"\]\[data-controls-shown="true"\] :is\(\.experienceHeader, \.soundButton, \.glyphControl\) \{\n  animation: none;/);
  });
  it("comes in as before for everybody else", async () => {
    const { journey, find } = await entering();
    reach(find("header a"), false);
    await flush(3_000);
    expect(journey.dataset.controlsShown).toBeUndefined();
  });
});
