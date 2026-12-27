// @vitest-environment jsdom
// YL-085: what the layout does when React starts was cut into smaller pieces, on every page. A visitor must not notice it:
// the theme button never shows a wrong theme, nothing is hidden that no frame would bring back, and a page opened in its
// middle has the right header. In a real browser: e2e/theme-appearance.spec.ts, e2e/first-screen-entrance.spec.ts.
import { act, cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { Profiler, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteEffects } from "@/components/layout/SiteEffects";
import { ThemeControl } from "@/components/theme/ThemeControl";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import { THEME_STORAGE_KEY } from "@/lib/theme";

/** Transitions that React cannot finish yet, as while the opening card draws every frame. */
const transition = vi.hoisted(() => ({ stuck: false, asked: 0 }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, startTransition: (scope: () => void) => { transition.asked += 1; if (!transition.stuck) react.startTransition(scope); } };
});
vi.mock("@/lib/smooth-scroll", () => ({ startSiteSmoothScroll: () => () => {} }));
vi.mock("@/lib/anchor-entries", () => ({ startAnchorEntries: () => () => {} }));

let frames: FrameRequestCallback[];
let reduced: boolean;
const nextFrame = () => act(async () => {
  for (const frame of frames.splice(0)) frame(0);
  await new Promise((resolve) => setTimeout(resolve, 20));
});

beforeEach(() => {
  frames = [];
  transition.stuck = false;
  transition.asked = 0;
  reduced = false;
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.splice(id - 1, 1); });
  vi.stubGlobal("matchMedia", (query: string) => ({
    // The system is dark, the visitor chose light.
    matches: query.includes("reduced-motion") ? reduced : query.includes("dark"),
    addEventListener: () => {}, removeEventListener: () => {},
  }));
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

describe("the stored theme on a page without a waiting opening", () => {
  const list = () => screen.getByRole("combobox") as HTMLSelectElement;

  it("the button is never usable with another theme than the stored one, and the page has its colours at once", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const seen: string[] = [];
    render(
      <NextIntlClientProvider locale="en" messages={{}} timeZone="UTC">
        <ThemeProvider>
          <Profiler id="button" onRender={() => { if (screen.queryByRole("combobox")) seen.push(`${list().disabled ? "closed" : "open"} ${list().value} page ${document.documentElement.dataset.theme}`); }}>
            <ThemeControl />
          </Profiler>
        </ThemeProvider>
      </NextIntlClientProvider>,
    );
    expect(seen.filter((state) => state.startsWith("open") && state !== "open light page light")).toEqual([]);
    expect([list().disabled, list().value, document.documentElement.dataset.theme]).toEqual([false, "light", "light"]);
  });

  it("a choice that comes before the stored theme is drawn stays: the later one wins, not the slower one", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    // Its effect runs right after the provider's, in the same piece: the stored theme has been told and is not drawn.
    // The button is closed until then, so only another tab can be this early.
    let button: string | undefined;
    function OtherTab({ children }: { children: ReactNode }) {
      useEffect(() => {
        button = list().disabled ? "closed" : "open";
        window.dispatchEvent(new StorageEvent("storage", { key: THEME_STORAGE_KEY, newValue: "dark", storageArea: localStorage }));
      }, []);
      return children;
    }
    render(
      <NextIntlClientProvider locale="en" messages={{}} timeZone="UTC"><OtherTab><ThemeProvider><ThemeControl /></ThemeProvider></OtherTab></NextIntlClientProvider>,
    );
    expect(button).toBe("closed");
    expect([list().value, document.documentElement.dataset.theme]).toEqual(["dark", "dark"]);
  });
});

describe("the theme while the 3D opening waits for React", () => {
  const show = () => render(<NextIntlClientProvider locale="en" messages={{}} timeZone="UTC"><ThemeProvider><ThemeControl /></ThemeProvider></NextIntlClientProvider>);
  const list = () => screen.getByRole("combobox") as HTMLSelectElement;
  const opening = () => {
    const element = document.body.appendChild(document.createElement("div"));
    element.dataset.yulaExperience = "true";
    element.dataset.experienceMounted = "false";
    return element;
  };
  beforeEach(() => localStorage.setItem(THEME_STORAGE_KEY, "light"));

  it("on a page without the opening it is there at once, as before", () => {
    transition.stuck = true;
    show();
    expect([transition.asked, list().disabled, list().value]).toEqual([0, false, "light"]);
  });

  it("is not told while the opening waits for React, not as a transition either, and one frame after the takeover it is", async () => {
    transition.stuck = true;
    const element = opening();
    show();
    await nextFrame();
    expect([transition.asked, list().disabled, document.documentElement.dataset.theme]).toEqual([0, true, "light"]);
    element.dataset.experienceMounted = "true";
    await act(async () => {});
    expect(list().disabled).toBe(true);
    await nextFrame();
    expect([transition.asked, list().disabled, list().value]).toEqual([0, false, "light"]);
  });

  it("React is asked to take the opening over next, as when the mouse is over it, once, and only where one waits", async () => {
    const over = vi.fn();
    document.addEventListener("mouseover", over);
    show();
    expect(over).not.toHaveBeenCalled();
    cleanup();
    const element = opening();
    show();
    await nextFrame();
    expect(over.mock.calls.map(([event]) => event.target)).toEqual([element]);
    document.removeEventListener("mouseover", over);
  });

  it("without a frame (a tab opened in the background) it is told a second after the takeover", async () => {
    const element = opening();
    show();
    element.dataset.experienceMounted = "true";
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)); });
    expect([list().disabled, list().value]).toEqual([false, "light"]);
  });

  it("is told as well when the opening goes away before React has it (another page came first)", async () => {
    const element = opening();
    show();
    document.body.appendChild(document.createElement("p"));
    await act(async () => {});
    await nextFrame();
    expect(list().disabled).toBe(true);
    element.remove();
    await act(async () => {});
    await nextFrame();
    expect([list().disabled, list().value]).toEqual([false, "light"]);
  });

  it("a choice made meanwhile is not taken back by it", async () => {
    transition.stuck = true;
    const element = opening();
    show();
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: THEME_STORAGE_KEY, newValue: "system", storageArea: localStorage })); });
    element.dataset.experienceMounted = "true";
    await act(async () => {});
    await nextFrame();
    expect([list().value, document.documentElement.dataset.theme]).toEqual(["system", "dark"]);
  });
});

describe("the blocks that rise in, looked for after the next frame", () => {
  const page = () => {
    document.body.innerHTML = '<p id="top" data-reveal>first view</p><p id="below" data-reveal>below</p>';
    document.getElementById("below")!.getBoundingClientRect = () => ({ top: 5000 }) as DOMRect;
    const view = render(<SiteEffects />);
    return { view, states: () => ["top", "below"].map((id) => document.getElementById(id)!.dataset.revealState) };
  };

  it("nothing is hidden before that frame, and the first view never", async () => {
    const { states } = page();
    expect(states()).toEqual([undefined, undefined]);
    await nextFrame();
    expect(states()).toEqual(["in", "pending"]);
  });

  it("without a frame (a tab opened in the background) everything stays visible", async () => {
    const { states } = page();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(states()).toEqual([undefined, undefined]);
  });

  it("with reduced motion nothing is ever hidden", async () => {
    reduced = true;
    const { states } = page();
    await nextFrame();
    expect(states()).toEqual([undefined, undefined]);
  });

  it("nothing happens after the layout has gone", async () => {
    const { view, states } = page();
    view.unmount();
    await nextFrame();
    expect(states()).toEqual([undefined, undefined]);
  });
});
