// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/Header";
import { HEADER_NAV } from "@/components/layout/nav-config";
import { HOME_DOORS } from "@/components/landing/home-doors";

const nav = vi.hoisted(() => ({ pathname: "/en/projects" }));

vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/components/layout/LocaleSwitcher", () => ({ LocaleSwitcher: () => null }));
vi.mock("@/components/theme/ThemeControl", () => ({ ThemeControl: () => null }));

let desktopMatches = false;

beforeEach(() => {
  nav.pathname = "/en/projects";
  desktopMatches = false;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return desktopMatches;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
  });

  it("marks the home link on the bare locale root only", () => {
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

  it("opens the doors panel, lists every door, and closes on Escape with focus back on the trigger", () => {
    render(<Header />);
    expect(doorsTrigger().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(doorsTrigger());
    expect(doorsTrigger().getAttribute("aria-expanded")).toBe("true");
    const panel = document.querySelector("[data-site-doors-panel]") as HTMLElement;
    expect(Array.from(panel.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(
      HOME_DOORS.map((d) => d.links[0].href),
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

  it("closes the drawer on Escape, and closes it when the viewport becomes desktop-wide", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(dialog().open).toBe(false);
    desktopMatches = true;
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    expect(dialog().open).toBe(false);
  });

  it("wraps Tab focus inside the drawer at both ends", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));
    const first = screen.getByRole("button", { name: "header.menuClose" });
    const last = dialog().querySelector("a.rounded-full") as HTMLAnchorElement;
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
    // A middle control keeps native Tab behaviour.
    first.focus();
    expect(fireEvent.keyDown(first, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(first);
  });
});
