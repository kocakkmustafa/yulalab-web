// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TrackView } from "@/components/common/TrackView";
import { MeasurementChoice } from "@/components/layout/MeasurementChoice";
import "@/components/layout/MeasurementChoicePanel";
import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { CHOICE_COOKIES, choiceCookies, type Answer, type Purpose } from "@/lib/measurement-choice";

/** YL-079, YL-103: the question in the browser. The server half is tests/visit-opt-out.test.ts. */
const en = MEASUREMENT_TEXTS.en;
const sent: string[] = [];
const posted: string[] = [];
let answers = true;

const set = (target: object, key: string, value: unknown) => Object.defineProperty(target, key, { configurable: true, value });
const forget = () => { for (const name of [...Object.values(CHOICE_COOKIES), "yula_uncounted"]) document.cookie = `${name}=; path=/; max-age=0`; };
const both: Purpose[] = ["visits", "speed"];

/** Renders the page and waits for the file of the question. */
const page = async (purposes: Purpose[] = both) => {
  const view = render(
    <>
      <MeasurementChoice purposes={purposes} locale="en" />
      <main id="main-content" tabIndex={-1}><TrackView event="home_view" /></main>
      <a href="/api/events/opt-out?lang=en" data-measurement-choice="">footer</a>
    </>,
  );
  await act(async () => { await import("@/components/layout/MeasurementChoicePanel"); });
  return view;
};
const panel = () => document.querySelector<HTMLElement>("[data-measurement-panel]");
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name, hidden: true })); }); };

beforeEach(() => {
  sent.length = 0;
  posted.length = 0;
  answers = true;
  forget();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/en?utm_source=links");
  vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
  vi.stubGlobal("BroadcastChannel", undefined);
  set(navigator, "sendBeacon", (url: string) => (sent.push(url), true));
  // Stands in for the server: stores what it was sent, as Set-Cookie would.
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: URLSearchParams; method: string; redirect: string }) => {
    posted.push(`${init.method} ${url} ${init.body} ${init.redirect}`);
    if (answers) for (const [purpose, answer] of init.body) document.cookie = `${CHOICE_COOKIES[purpose as Purpose]}=${answer}; path=/`;
    return new Response(null);
  }));
});
afterEach(() => {
  cleanup();
  set(navigator, "globalPrivacyControl", undefined);
  set(navigator, "doNotTrack", null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("before the choice", () => {
  it("asks, and until the answer nothing is stored, sent or taken from the address", async () => {
    await page();
    expect(panel()?.dataset.measurementPanel).toBe("asking");
    expect(screen.getByRole("region", { name: en.titleBoth })).toBe(panel());
    expect(document.cookie).toBe("");
    expect(window.sessionStorage).toHaveLength(0);
    expect(window.localStorage).toHaveLength(0);
    expect([sent, posted]).toEqual([[], []]);
  });

  it("does not take the focus, does not block the page and ticks nothing in advance", async () => {
    await page();
    expect(document.activeElement).toBe(document.body);
    expect(panel()?.getAttribute("aria-modal")).toBeNull();
    expect(document.querySelector("dialog, [inert], input, [aria-pressed=true]")).toBeNull();
  });

  it.each([
    ["a link under the panel", { top: 700, bottom: 730 }, 1],
    ["a link partly under it", { top: 480, bottom: 510 }, 1],
    ["a link above it", { top: 300, bottom: 330 }, 0],
    ["a link scrolled out of sight", { top: 900, bottom: 930 }, 0],
    ["something taller than the room", { top: 100, bottom: 760 }, 0],
  ])("%s that already has the focus: brought above it %#", async (_, at, times) => {
    vi.stubGlobal("innerHeight", 800);
    const style = vi.spyOn(window, "getComputedStyle").mockReturnValue({ position: "fixed" } as CSSStyleDeclaration);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const { top, bottom } = this.matches("[data-measurement-panel]") ? { top: 500, bottom: 800 } : at;
      return { top, bottom, height: bottom - top } as DOMRect;
    });
    const link = document.body.appendChild(document.createElement("button"));
    link.scrollIntoView = vi.fn();
    link.focus();
    await page();
    expect(link.scrollIntoView).toHaveBeenCalledTimes(times);
    expect(document.activeElement).toBe(link);
    link.remove();
    style.mockRestore();
    rect.mockRestore();
  });

  it("makes no as easy as yes: next to each other, no first, same look, one press each", async () => {
    await page();
    const pairs = [[en.noBoth, en.yesBoth], [`${en.visits}: ${en.no}`, `${en.visits}: ${en.yes}`], [`${en.speed}: ${en.no}`, `${en.speed}: ${en.yes}`]];
    for (const [no, yes] of pairs) {
      const [a, b] = [no, yes].map((name) => screen.getByRole("button", { name, hidden: true }));
      expect(a.nextElementSibling).toBe(b);
      expect(a.className).toBe(b.className);
      expect(a.tagName).toBe(b.tagName);
    }
  });

  it.each([["globalPrivacyControl", true], ["doNotTrack", "1"]])("%s is a no: no question, nothing stored", async (key, value) => {
    set(navigator, key, value);
    window.sessionStorage.setItem("yula.session", "a1".repeat(16));
    await page();
    expect(panel()).toBeNull();
    expect(window.sessionStorage).toHaveLength(0);
    fireEvent.click(screen.getByText("footer"));
    expect(panel()?.textContent).toContain(en.signal);
    expect(within(panel()!).getAllByRole("button").map((b) => b.textContent)).toEqual([en.close]);
    expect(sent).toEqual([]);
  });
});

describe("somebody who was taken out before there was a question", async () => {
  beforeEach(() => { document.cookie = "yula_uncounted=1; path=/"; });

  it("is not asked about the count again, is not counted, and the tab keeps nothing", async () => {
    window.sessionStorage.setItem("yula.session", "a1".repeat(16));
    await page(["visits"]);
    expect(panel()).toBeNull();
    expect(window.sessionStorage).toHaveLength(0);
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByText("footer"));
    expect(screen.getByRole("button", { name: `${en.visits}: ${en.no}` }).getAttribute("aria-pressed")).toBe("true");
  });

  it("is still asked about the speed, and that answer leaves the old no in place", async () => {
    await page();
    expect(screen.getByRole("region", { name: en.titleSpeed })).toBe(panel());
    // No button that would answer for the count as well.
    expect(within(panel()!).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([`${en.speed}: ${en.no}`, `${en.speed}: ${en.yes}`]);
    await press(`${en.speed}: ${en.yes}`);
    expect(posted).toEqual(["POST /api/events/opt-out speed=yes manual"]);
    expect(document.cookie).toBe("yula_uncounted=1; yula_count_speed=yes");
    expect([panel(), sent]).toEqual([null, []]);
  });

  it("sees both in the footer choice, with the old no marked", async () => {
    await page();
    fireEvent.click(screen.getByText("footer"));
    expect(screen.getByRole("button", { name: en.yesBoth })).toBeTruthy();
    expect(Array.from(document.querySelectorAll("[aria-pressed=true]"), (b) => b.getAttribute("aria-label"))).toEqual([`${en.visits}: ${en.no}`]);
  });

  it("a new no takes its place at once, without the server", async () => {
    answers = false;
    await page(["visits"]);
    fireEvent.click(screen.getByText("footer"));
    await press(`${en.visits}: ${en.no}`);
    expect(document.cookie).toBe("yula_count_visits=no");
  });

  it("can change it to a yes from the footer", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: URLSearchParams }) => {
      for (const [purpose, value] of init.body) {
        for (const cookie of choiceCookies(purpose as Purpose, value as Answer, "localhost")) document.cookie = cookie;
      }
    }));
    await page(["visits"]);
    fireEvent.click(screen.getByText("footer"));
    await press(`${en.visits}: ${en.yes}`);
    expect(document.cookie).toBe("yula_count_visits=yes");
    expect(sent).toEqual(["/api/events"]);
  });
});

describe("the answer", async () => {
  it("yes to both: stored by the server, the open page is counted once, no more question", async () => {
    await page();
    await press(en.yesBoth);
    expect(posted).toEqual(["POST /api/events/opt-out visits=yes&speed=yes manual"]);
    expect(sent).toEqual(["/api/events"]);
    expect(window.sessionStorage.getItem("yula.session")).toMatch(/^[a-f0-9]{32}$/);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("main-content"));
    expect(screen.getByRole("status").textContent).toBe(en.saved);
    window.dispatchEvent(new Event("yula:choice"));
    expect(sent).toHaveLength(1);
  });

  it("leaves the focus with somebody who went on in the page before the answer was stored", async () => {
    await page();
    const link = screen.getByText("footer");
    let free = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<void>((resolve) => { free = resolve; })));
    await press(en.noBoth);
    link.focus();
    await act(async () => free());
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it("no to both: nothing sent or kept, and the next page does not ask again", async () => {
    const { unmount } = await page();
    await press(en.noBoth);
    expect(posted).toEqual(["POST /api/events/opt-out visits=no&speed=no manual"]);
    expect(panel()).toBeNull();
    unmount();
    await page();
    expect(panel()).toBeNull();
    expect(sent).toEqual([]);
    expect(window.sessionStorage).toHaveLength(0);
  });

  it("each purpose alone: a yes to the speed is no yes to the count, and only the open one is still asked", async () => {
    await page();
    screen.getByRole("button", { name: `${en.speed}: ${en.yes}`, hidden: true }).focus();
    await press(`${en.speed}: ${en.yes}`);
    expect(document.cookie).toBe("yula_count_speed=yes");
    expect(sent).toEqual([]);
    expect(panel()?.dataset.measurementPanel).toBe("asking");
    expect(screen.getByRole("region", { name: en.titleVisits })).toBe(panel());
    expect(document.activeElement?.textContent).toBe(en.titleVisits); // the pressed button is gone, the focus is not
    expect(screen.queryByRole("button", { name: en.yesBoth, hidden: true })).toBeNull();
    await press(`${en.visits}: ${en.no}`);
    expect(panel()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("with one switch on it asks for that one only", async () => {
    await page(["speed"]);
    expect(screen.getByRole("region", { name: en.titleSpeed })).toBe(panel());
    expect(panel()?.textContent).not.toContain(en.visitsText);
    await press(`${en.speed}: ${en.no}`);
    expect(posted).toEqual(["POST /api/events/opt-out speed=no manual"]);
    expect(panel()).toBeNull();
  });

  it("says so when the answer could not be stored, and counts nothing", async () => {
    answers = false;
    await page();
    await press(en.yesBoth);
    expect(panel()?.textContent).toContain(en.failed);
    expect(screen.getByRole("status").textContent).toBe(en.failed);
    expect(sent).toEqual([]);
  });
});

describe("a page opened in advance", async () => {
  it("with a stored yes is counted when it is shown, once", async () => {
    document.cookie = "yula_count_visits=yes; path=/";
    set(document, "prerendering", true);
    (await page(["visits"])).unmount();
    await page(["visits"]); // drawn a second time while it still waits
    expect(sent).toEqual([]);
    Reflect.deleteProperty(document, "prerendering");
    act(() => void document.dispatchEvent(new Event("prerenderingchange")));
    act(() => void document.dispatchEvent(new Event("prerenderingchange")));
    expect(sent).toEqual(["/api/events"]);
  });

  it("a no given elsewhere while it waited holds, and a yes afterwards counts the open page", async () => {
    document.cookie = "yula_count_visits=yes; path=/";
    set(document, "prerendering", true);
    await page(["visits"]);
    document.cookie = "yula_count_visits=no; path=/";
    Reflect.deleteProperty(document, "prerendering");
    act(() => void document.dispatchEvent(new Event("prerenderingchange")));
    expect(sent).toEqual([]);
    document.cookie = "yula_count_visits=yes; path=/";
    act(() => void window.dispatchEvent(new Event("yula:choice")));
    expect(sent).toEqual(["/api/events"]);
  });

  it("is counted after a yes that came once it was shown", async () => {
    set(document, "prerendering", true);
    await page();
    Reflect.deleteProperty(document, "prerendering");
    act(() => void document.dispatchEvent(new Event("prerenderingchange")));
    expect(sent).toEqual([]);
    await press(en.yesBoth);
    expect(sent).toEqual(["/api/events"]);
  });
});

describe("changing it later", async () => {
  it("opens from the footer with the focus on it, shows the answers, and Escape leads back", async () => {
    const others = vi.fn();
    document.addEventListener("click", others); // like PageTransition, which fades the page out for a link
    document.cookie = "yula_count_visits=yes; path=/";
    document.cookie = "yula_count_speed=no; path=/";
    await page();
    expect(panel()).toBeNull();
    const link = screen.getByText("footer");
    expect(fireEvent.click(link)).toBe(false); // the page is not left
    document.removeEventListener("click", others);
    expect(others).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe(en.settings);
    expect(Array.from(document.querySelectorAll("[aria-pressed=true]"), (b) => b.getAttribute("aria-label")))
      .toEqual([`${en.visits}: ${en.yes}`, `${en.speed}: ${en.no}`]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it("keeps the focus on the pressed button, so Escape still works after an answer", async () => {
    await page();
    fireEvent.click(screen.getByText("footer"));
    const button = screen.getByRole("button", { name: en.noBoth });
    button.focus();
    let free = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<void>((resolve) => { free = resolve; })));
    await press(en.noBoth);
    expect([button.hasAttribute("disabled"), button.getAttribute("aria-disabled")]).toEqual([false, "true"]);
    await press(en.yesBoth); // a second press while the first is on its way does nothing
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => free());
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("false");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(panel()).toBeNull();
  });

  it("leaves a click that asks for a new tab to the browser", async () => {
    await page();
    expect(fireEvent.click(screen.getByText("footer"), { metaKey: true })).toBe(true);
  });

  it("taken back: the no holds and the tab's value goes before the server has answered, and nothing more is sent", async () => {
    document.cookie = "yula_count_visits=yes; path=/";
    document.cookie = "yula_count_speed=yes; path=/";
    await page();
    expect(sent).toHaveLength(1);
    expect(window.sessionStorage).toHaveLength(2);
    fireEvent.click(screen.getByText("footer"));
    const meanwhile: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      meanwhile.push(window.sessionStorage.length, document.cookie);
      throw new Error("no connection");
    }));
    await press(en.noBoth);
    expect(meanwhile).toEqual([0, "yula_count_visits=no; yula_count_speed=no"]); // so the no holds without the server too
    expect(panel()?.textContent).toContain(en.saved);
    window.dispatchEvent(new Event("yula:choice"));
    expect(sent).toHaveLength(1);
  });

  it("holds after an answer on the page without JavaScript, as soon as this tab is seen again", async () => {
    document.cookie = "yula_count_visits=yes; path=/";
    document.cookie = "yula_count_speed=yes; path=/";
    await page();
    expect(window.sessionStorage).toHaveLength(2);
    document.cookie = "yula_count_visits=no; path=/";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(window.sessionStorage).toHaveLength(0);
    window.sessionStorage.setItem("yula.session", "a1".repeat(16)); // a page that Back brings to life again
    act(() => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    expect(window.sessionStorage).toHaveLength(0);
  });

  it("holds in every open tab", async () => {
    const tabs: { onmessage?: () => void }[] = [];
    const told = vi.fn();
    vi.stubGlobal("BroadcastChannel", class { onmessage?: () => void; constructor() { tabs.push(this); } close() {} postMessage() { told(); } });
    document.cookie = "yula_count_visits=yes; path=/";
    document.cookie = "yula_count_speed=yes; path=/";
    await page();
    expect(window.sessionStorage).toHaveLength(2);
    document.cookie = "yula_count_visits=no; path=/"; // answered in another tab
    act(() => tabs[0].onmessage?.());
    expect(window.sessionStorage).toHaveLength(0);
    expect(told).not.toHaveBeenCalled(); // passing it on again would never end
    fireEvent.click(screen.getByText("footer"));
    await press(en.yesBoth);
    expect(told).toHaveBeenCalledTimes(1);
  });
});

describe("the texts", async () => {
  it.each(SUPPORTED_LOCALES)("%s: complete, its own, plain, and with the period", (locale) => {
    const t = MEASUREMENT_TEXTS[locale];
    expect(Object.keys(t)).toEqual(Object.keys(en));
    for (const [key, text] of Object.entries(t)) {
      expect(text.trim(), key).toBe(text);
      expect(text.length, key).toBeGreaterThan(0);
      expect(text, key).not.toMatch(/[<>&"]/);
      if (locale !== "en" && key !== "no") expect(text, key).not.toBe(en[key as keyof typeof en]);
    }
    expect(t.intro).toMatch(/12/);
    expect(t.no).not.toBe(t.yes);
    expect(t.noBoth).not.toBe(t.yesBoth);
  });
});
