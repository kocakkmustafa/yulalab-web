// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as icons from "@/components/common/icons";
import { Header } from "@/components/layout/Header";
import { LocaleSwitcher } from "@/components/layout/LocaleSwitcher";

// YL-043: the site header by keyboard and by screen reader. The pixels (side of the drawer, focus marks) are
// measured in the browser: e2e/experience-everyone-*.spec.ts.
const replace = vi.hoisted(() => vi.fn());
vi.mock("@/i18n/navigation", () => ({
  Link: ({ prefetch: _prefetch, ...rest }: { prefetch?: boolean } & Record<string, unknown>) => <a {...rest} />,
  usePathname: () => "/projects",
  useRouter: () => ({ replace }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/en/projects" }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/components/theme/ThemeControl", () => ({ ThemeControl: () => null }));

beforeEach(() => replace.mockClear());
afterEach(cleanup);

describe("site header navigation", () => {
  it("gives every navigation a name", () => {
    const { container } = render(<Header />);
    const navs = [...container.querySelectorAll("nav")];
    expect(navs).toHaveLength(2);
    for (const nav of navs) expect(nav.getAttribute("aria-label")).toBe("header.mainNavigation");
  });
});

describe("icons", () => {
  const { LINK_ICON, FEATURE_ICON, ...single } = icons;
  it.each(Object.entries({ ...single, ...LINK_ICON, ...FEATURE_ICON }))("%s is decoration: the text beside it speaks", (_name, Icon) => {
    const { container } = render(<Icon size={16} className="own" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.classList.contains("own")).toBe(true);
  });
});

describe("language control by keyboard", () => {
  const select = () => screen.getByRole<HTMLSelectElement>("combobox");
  /** What Chrome on Windows and Linux does on a closed list: key and change in one task. */
  const arrowTo = (value: string) => {
    fireEvent.keyDown(select(), { key: "ArrowDown" });
    fireEvent.change(select(), { target: { value } });
  };

  it("arrow keys look through the languages without leaving the page, Enter opens the chosen one", () => {
    render(<LocaleSwitcher compact />);
    arrowTo("de");
    arrowTo("ar");
    expect(replace).not.toHaveBeenCalled();
    expect(select().value).toBe("ar");
    expect(screen.getByText("ar", { selector: "[aria-hidden]" })).toBeTruthy(); // the round button shows the choice
    fireEvent.keyDown(select(), { key: "Enter" });
    expect(replace.mock.calls).toEqual([["/projects", { locale: "ar" }]]);
  });

  it("leaving the control takes the look back", () => {
    render(<LocaleSwitcher />);
    arrowTo("de");
    fireEvent.blur(select());
    expect(select().value).toBe("en");
    expect(replace).not.toHaveBeenCalled();
  });

  it("typing the first letters looks through the languages too", async () => {
    render(<LocaleSwitcher />);
    fireEvent.keyDown(select(), { key: "d" });
    await new Promise((resolve) => setTimeout(resolve, 5)); // the browser may send the second event in a task of its own
    fireEvent.keyPress(select(), { key: "d", charCode: 100 });
    fireEvent.change(select(), { target: { value: "de" } });
    expect(replace).not.toHaveBeenCalled();
    expect(select().value).toBe("de");
  });

  it.each([
    ["pointer", () => fireEvent.pointerDown(select())],
    ["space", () => fireEvent.keyDown(select(), { key: " " })],
    ["alt and arrow", () => fireEvent.keyDown(select(), { key: "ArrowDown", altKey: true })],
  ])("after a look the opened list can choose the same language (%s)", async (_name, openList) => {
    render(<LocaleSwitcher />);
    arrowTo("de");
    await new Promise((resolve) => setTimeout(resolve, 5));
    openList();
    expect(select().value).toBe("en");
    fireEvent.change(select(), { target: { value: "de" } });
    expect(replace.mock.calls).toEqual([["/projects", { locale: "de" }]]);
  });

  it("a choice in the opened list goes there at once, also when an arrow key opened it", async () => {
    const onNavigate = vi.fn();
    render(<LocaleSwitcher onNavigate={onNavigate} />);
    fireEvent.keyDown(select(), { key: "ArrowDown" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    fireEvent.change(select(), { target: { value: "tr" } });
    expect(replace.mock.calls).toEqual([["/projects", { locale: "tr" }]]);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});
