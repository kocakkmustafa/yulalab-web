// @vitest-environment jsdom
// WebKit forgets what stood behind the # when a request was led on (/en/x to /x): the language list puts it back.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleSwitcher } from "@/components/layout/LocaleSwitcher";

const navigation = vi.hoisted(() => ({ locale: "tr", page: "/privacy/motion" }));
vi.mock("next-intl", () => ({ useLocale: () => navigation.locale, useTranslations: () => () => "Language" }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => navigation.page, useRouter: () => ({ replace: () => {} }) }));

const scrolled = vi.fn();
const go = (address: string) => window.history.replaceState(null, "", address);
const where = () => `${window.location.pathname}${window.location.hash}`;
/** The choice on the Turkish page; then the page in `locale` stands at `address`. */
function choose(value: string, { locale = value, address }: { locale?: string; address: string }) {
  render(<LocaleSwitcher />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
  cleanup();
  navigation.locale = locale;
  go(address);
  render(<><LocaleSwitcher /><LocaleSwitcher compact /><section id="motion-account-deletion" /></>);
}

beforeEach(() => {
  Object.assign(navigation, { locale: "tr", page: "/privacy/motion" });
  go("/tr/privacy/motion#motion-account-deletion");
  Element.prototype.scrollIntoView = scrolled;
});
afterEach(() => { cleanup(); scrolled.mockClear(); vi.restoreAllMocks(); });

describe("the section of the page after a change of language", () => {
  it("is put back into the address and onto the screen, once, when the browser lost it", () => {
    const entries = window.history.length;
    choose("en", { address: "/privacy/motion" });
    expect(where()).toBe("/privacy/motion#motion-account-deletion");
    expect(window.history.length).toBe(entries); // "Back" has no new step
    expect(scrolled).toHaveBeenCalledWith({ behavior: "instant" });
    expect(scrolled.mock.contexts).toEqual([document.getElementById("motion-account-deletion")]);
    cleanup();
    go("/privacy/motion");
    render(<LocaleSwitcher />);
    expect(where()).toBe("/privacy/motion");
  });

  it("is left alone when it is there", () => {
    choose("de", { address: "/de/privacy/motion#motion-account-deletion" });
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("is not brought to a page in another language, nor long after the choice", () => {
    choose("en", { locale: "de", address: "/de/privacy/motion" });
    expect(where()).toBe("/de/privacy/motion");
    cleanup();
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 60_000);
    navigation.locale = "en";
    go("/privacy/motion");
    render(<LocaleSwitcher />);
    expect(where()).toBe("/privacy/motion");
  });

  it("is not brought to another page in the chosen language", () => {
    choose("en", { locale: "tr", address: "/tr/privacy/motion" }); // the change did not come about
    cleanup();
    Object.assign(navigation, { locale: "en", page: "/contact" });
    go("/contact");
    render(<LocaleSwitcher />);
    expect(where()).toBe("/contact");
  });

  it("a page opened without a section gets none", () => {
    go("/tr/privacy/motion");
    choose("en", { address: "/privacy/motion" });
    expect(where()).toBe("/privacy/motion");
  });

  it("a broken percent sign behind the # does no harm", () => {
    go("/tr/privacy/motion#a%zz");
    choose("en", { address: "/privacy/motion" });
    expect(where()).toBe("/privacy/motion#a%zz");
    expect(scrolled).not.toHaveBeenCalled();
  });
});
