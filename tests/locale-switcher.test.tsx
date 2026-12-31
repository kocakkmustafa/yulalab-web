// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { LocaleSwitcher } from "@/components/layout/LocaleSwitcher";

const navigation = vi.hoisted(() => ({
  locale: "tr", pathname: "/privacy/motion", replace: vi.fn(),
}));
vi.mock("next-intl", () => ({ useLocale: () => navigation.locale, useTranslations: () => () => "Language" }));
vi.mock("@/i18n/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ replace: navigation.replace }),
}));
afterEach(() => {
  cleanup();
  navigation.replace.mockClear();
  navigation.locale = "tr";
  window.history.replaceState({}, "", "/");
});

describe("LocaleSwitcher", () => {
  it("exposes all fourteen self-named choices in compact mode", () => {
    render(<LocaleSwitcher compact />);
    expect(screen.getAllByRole("option")).toHaveLength(SUPPORTED_LOCALES.length);
    expect(screen.getByRole("option", {name:"العربية"}).getAttribute("dir")).toBe("rtl");
    expect(screen.getByRole("option", {name:"日本語"}).getAttribute("lang")).toBe("ja");
    expect(screen.getByRole("option", {name:"简体中文"}).getAttribute("lang")).toBe("zh-Hans");
  });
  it.each(SUPPORTED_LOCALES)("keeps the account deletion section when leaving %s", (locale) => {
    navigation.locale = locale;
    window.history.replaceState({}, "", "/privacy/motion#motion-account-deletion");
    const onNavigate = vi.fn();
    render(<LocaleSwitcher onNavigate={onNavigate} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Language" }), { target: { value: locale === "tr" ? "en" : "tr" } });
    expect(navigation.replace).toHaveBeenCalledWith(
      "/privacy/motion#motion-account-deletion", { locale: locale === "tr" ? "en" : "tr" },
    );
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it("shows the language of the page again when the same page comes back", () => {
    render(<LocaleSwitcher />);
    const list = screen.getByRole<HTMLSelectElement>("combobox", { name: "Language" });
    fireEvent.change(list, { target: { value: "en" } });
    expect(list.value).toBe("en"); // the choice shows while the new page is on its way
    fireEvent(window, new Event("pageshow")); // the first showing, after the load: the choice stays
    expect(list.value).toBe("en");
    fireEvent(window, Object.assign(new Event("pageshow"), { persisted: true })); // Back, to the document as it was left
    expect(list.value).toBe("tr");
  });

  it("does not propagate query values to a different locale", () => {
    window.history.replaceState({}, "", "/privacy/motion?email=private%40example.com#motion-account-deletion");
    render(<LocaleSwitcher />);
    fireEvent.change(screen.getByRole("combobox", { name: "Language" }), { target: { value: "en" } });
    expect(navigation.replace).toHaveBeenCalledWith(
      "/privacy/motion#motion-account-deletion", { locale: "en" },
    );
  });

  it.each([true, false])("takes no choice in the page as sent, and does once the page is alive (compact: %s)", (compact) => {
    const place = document.body.appendChild(document.createElement("div"));
    place.innerHTML = renderToString(<LocaleSwitcher compact={compact} />);
    const list = place.querySelector("select")!;
    expect(list.disabled).toBe(true);
    expect(list.value).toBe("tr");
    render(<LocaleSwitcher compact={compact} />, { container: place, hydrate: true });
    expect(place.querySelector("select")).toBe(list); // the same list, not a new one
    expect(list.disabled).toBe(false);
    fireEvent.change(list, { target: { value: "de" } });
    expect(navigation.replace).toHaveBeenCalledOnce();
  });

  describe("in the menu drawer, after a change of language", () => {
    const page = (open: boolean) => (
      <>
        <button type="button" aria-controls="drawer">Menu</button>
        <LocaleSwitcher compact />
        <dialog id="drawer" open={open}><LocaleSwitcher /></dialog>
      </>
    );
    const change = (byKeyboard: boolean) => {
      render(page(true));
      const list = document.querySelector<HTMLSelectElement>("dialog select")!;
      const matches = list.matches.bind(list);
      list.matches = (selector: string) => (selector === ":focus-visible" ? byKeyboard : matches(selector));
      list.focus();
      fireEvent.change(list, { target: { value: "en" } });
      cleanup();
      navigation.locale = "en";
      render(page(false));
    };
    it("chosen by keyboard: the focus is on the button that opens the drawer", () => {
      change(true);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Menu" }));
    });
    it("chosen by touch or mouse: the focus is moved nowhere", () => {
      change(false);
      expect(document.activeElement).toBe(document.body);
    });
  });
});
