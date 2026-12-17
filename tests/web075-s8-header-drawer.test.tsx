// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/Header";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ prefetch: _prefetch, ...rest }: { prefetch?: boolean } & Record<string, unknown>) => <a {...rest} />,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/en/projects" }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/components/layout/LocaleSwitcher", () => ({ LocaleSwitcher: () => null }));
vi.mock("@/components/theme/ThemeControl", () => ({ ThemeControl: () => null }));

// jsdom would try to navigate on an anchor click; swallow it after React has handled it.
const swallow = (e: Event) => e.preventDefault();
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  document.addEventListener("click", swallow);
});
afterEach(() => {
  document.removeEventListener("click", swallow);
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).showModal;
  delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).close;
  document.body.removeAttribute("style");
});

const dialog = () => document.getElementById("site-mobile-navigation") as HTMLDialogElement;
const openDrawer = () => fireEvent.click(screen.getByRole("button", { name: "header.menuOpen" }));

describe("Header drawer and doors (WEB-075 slice 8)", () => {
  it("closes the drawer after choosing any of its links, and by the dimmed overlay", () => {
    render(<Header />);
    openDrawer();
    const count = dialog().querySelectorAll("a").length;
    expect(count).toBeGreaterThan(8); // primary, secondary, every door, and the closing action
    for (let i = 0; i < count; i++) {
      if (i > 0) openDrawer();
      expect(dialog().open).toBe(true);
      fireEvent.click(dialog().querySelectorAll("a")[i]!);
      expect(dialog().open).toBe(false);
    }
    openDrawer();
    fireEvent.click(dialog().firstElementChild!);
    expect(dialog().open).toBe(false);
  });

  it("closes on the dialog's native cancel without letting the browser close it itself", () => {
    render(<Header />);
    openDrawer();
    const cancel = new Event("cancel", { cancelable: true });
    act(() => void dialog().dispatchEvent(cancel));
    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog().open).toBe(false);
  });

  it("closes the doors panel after a door is chosen", () => {
    render(<Header />);
    fireEvent.click(document.querySelector("[data-site-doors-trigger]")!);
    fireEvent.click(document.querySelector("[data-site-doors-panel] a")!);
    expect(document.querySelector("[data-site-doors-panel]")).toBeNull();
  });

  it("leaves Tab with a modifier key and unrelated keys to the browser", () => {
    render(<Header />);
    openDrawer();
    const last = Array.from(dialog().querySelectorAll("a")).at(-1) as HTMLAnchorElement;
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(last, { key: "a" })).toBe(true);
    expect(document.activeElement).toBe(last);
  });
});
