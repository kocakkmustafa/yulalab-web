// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/Header";
import { HEADER_NAV } from "@/components/layout/nav-config";

const nav = vi.hoisted(() => ({ pathname: "/en/projects" }));

// Drop `prefetch` like the real Link does, so it never reaches the DOM.
vi.mock("@/i18n/navigation", () => ({
  Link: ({ prefetch: _prefetch, ...rest }: { prefetch?: boolean } & Record<string, unknown>) => <a {...rest} />,
}));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/components/layout/LocaleSwitcher", () => ({ LocaleSwitcher: () => null }));
vi.mock("@/components/theme/ThemeControl", () => ({ ThemeControl: () => null }));

let desktopMatches = false;
let desktopListeners: Array<() => void> = [];

beforeEach(() => {
  nav.pathname = "/en/projects";
  desktopMatches = false;
  desktopListeners = [];
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return desktopMatches;
    },
    addEventListener: (type: string, fn: () => void) => {
      if (type === "change") desktopListeners.push(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      if (type === "change") desktopListeners = desktopListeners.filter((l) => l !== fn);
    },
  }));
  // jsdom has no showModal/close; install them for this test and remove them afterwards.
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).showModal;
  delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).close;
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  document.body.removeAttribute("style");
});

const header = () => document.querySelector("[data-site-header]") as HTMLElement;
const dialog = () => document.getElementById("site-mobile-navigation") as HTMLDialogElement;
const doorsTrigger = () => document.querySelector("[data-site-doors-trigger]") as HTMLButtonElement;

describe("Header (WEB-075)", () => {
  it("marks only the current section as the current page, after stripping the locale prefix", () => {
    render(<Header />);
    const current = Array.from(header().querySelectorAll('a[aria-current="page"]')).map((a) => a.getAttribute("href"));
    expect(current).toEqual(["/projects"]);
    expect(header().querySelectorAll("nav > a")).toHaveLength(HEADER_NAV.length);
    // The home link (drawer only) must not be marked on a non-root page.
    const drawer = Array.from(dialog().querySelectorAll('a[aria-current="page"]')).map((a) => a.getAttribute("href"));
    expect(drawer).toEqual(["/projects"]);
    expect(dialog().querySelector('a[href="/"]')).not.toBeNull();
    expect(dialog().querySelector('a[href="/"]')?.getAttribute("aria-current")).toBeNull();
  });

  it("marks the home link when the path is the bare locale root", () => {
    nav.pathname = "/en";
    render(<Header />);
    const current = Array.from(dialog().querySelectorAll('a[aria-current="page"]')).map((a) => a.getAttribute("href"));
    expect(current).toEqual(["/"]);
  });

  it("turns solid after scrolling past 8px", () => {
    render(<Header />);
    expect(header().className).toContain("bg-transparent");
    act(() => {
      Object.defineProperty(window, "scrollY", { value: 9, configurable: true });
      window.dispatchEvent(new Event("scroll"));
    });
    expect(header().className).toContain("backdrop-blur");
    act(() => {
      Object.defineProperty(window, "scrollY", { value: 8, configurable: true });
      window.dispatchEvent(new Event("scroll"));
    });
    expect(header().className).toContain("bg-transparent");
  });

  it("is solid without a scroll on a page opened in its middle (Back, an address with #)", async () => {
    Object.defineProperty(window, "scrollY", { value: 900, configurable: true });
    render(<Header />);
    await vi.waitFor(() => expect(header().className).toContain("backdrop-blur"));
  });

  it("opens the doors panel, lists every door, and closes on Escape with focus back on the trigger", () => {
    render(<Header />);
    expect(doorsTrigger().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(doorsTrigger());
    expect(doorsTrigger().getAttribute("aria-expanded")).toBe("true");
    const panel = document.querySelector("[data-site-doors-panel]") as HTMLElement;
    expect(Array.from(panel.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(
      ["/projects", "/consulting", "/contact#yollar", "/lab"],
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector("[data-site-doors-panel]")).toBeNull();
    expect(document.activeElement).toBe(doorsTrigger());
  });

  it("closes the doors panel on an outside press but not on a press inside it", () => {
    render(<Header />);
    fireEvent.click(doorsTrigger());
    fireEvent.pointerDown(doorsTrigger());
    expect(document.querySelector("[data-site-doors-panel]")).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(document.querySelector("[data-site-doors-panel]")).toBeNull();
  });

  it("opens the mobile drawer modally, locks body scroll, and restores it on close", () => {
    document.body.style.overflow = "auto";
    render(<Header />);
    expect(dialog().getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    expect(dialog().open).toBe(true);
    expect(dialog().getAttribute("aria-hidden")).toBe("false");
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "header.menuClose" }));
    fireEvent.click(screen.getByRole("button", { name: "header.menuClose" }));
    expect(dialog().open).toBe(false);
    expect(document.body.style.overflow).toBe("auto");
  });

  it("keeps its state in step when the dialog is closed natively (the close event)", () => {
    document.body.style.overflow = "auto";
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    expect(dialog().getAttribute("aria-hidden")).toBe("false");
    expect(document.body.style.overflow).toBe("hidden");
    // Not through the component's own handlers: the browser closes the dialog (cancel, form method=dialog) and fires `close`.
    act(() => dialog().close());
    expect(dialog().getAttribute("aria-hidden")).toBe("true");
    expect(document.body.style.overflow).toBe("auto");
  });

  it("closes the drawer on Escape", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    expect(dialog().open).toBe(true);
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(dialog().open).toBe(false);
  });

  it("closes the drawer when the viewport widens to desktop while it is open", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    expect(dialog().open).toBe(true);
    expect(desktopListeners).toHaveLength(1);
    act(() => {
      desktopMatches = true;
      desktopListeners.forEach((l) => l());
    });
    expect(dialog().open).toBe(false);
  });

  it("closes at once when the drawer is opened while the viewport is already desktop-wide", () => {
    desktopMatches = true;
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    expect(dialog().open).toBe(false);
  });

  it("wraps Tab focus inside the drawer at both ends", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    const first = screen.getByRole("button", { name: "header.menuClose" });
    // The last focusable control is the call-to-action link at the bottom of the drawer.
    const last = Array.from(dialog().querySelectorAll("a")).at(-1) as HTMLAnchorElement;
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
    // Tab on the first control (without Shift) keeps native behaviour.
    first.focus();
    expect(fireEvent.keyDown(first, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(first);
  });
});

// YL-085: the door that leads to a section of the contact page, chosen while that page is open already.
describe("Header: a door to a section of the page that is open", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  for (const place of ["desktop panel", "drawer"]) {
    it(`goes to the section and closes the ${place}`, () => {
      vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
      nav.pathname = "/contact";
      window.history.replaceState(null, "", "/contact#yollar");
      render(<><Header /><section id="yollar" /></>);
      const scroll = vi.fn();
      document.getElementById("yollar")!.scrollIntoView = scroll;
      fireEvent.click(place === "drawer" ? screen.getByRole("button", { name: "header.menuOpen" }) : doorsTrigger());
      const door = (place === "drawer" ? dialog() : header()).querySelector('[data-site-door="partners"]')!;
      // fireEvent answers false when the click was prevented: the router does not get it.
      expect(fireEvent.click(door)).toBe(false);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(dialog().open).toBe(false);
      expect(document.querySelector("[data-site-doors-panel]")).toBeNull();
    });
  }
});
