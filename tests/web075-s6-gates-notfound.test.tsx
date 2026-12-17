// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("next-intl", () => ({
  hasLocale: (locales: readonly string[], l: string) => locales.includes(l),
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ prefetch: _p, ...rest }: { prefetch?: boolean } & Record<string, unknown>) => <a {...rest} />,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import { GatesPage } from "@/components/landing/GatesPage";
import { HOME_DOORS } from "@/components/landing/home-doors";
import NotFound from "@/app/[locale]/not-found";
import StartPage, { generateMetadata as startMetadata } from "@/app/[locale]/start/page";
import CatchAll, { generateMetadata as catchAllMetadata } from "@/app/[locale]/[...rest]/page";
import { ResponsiveDetails } from "@/components/prototype/ResponsiveDetails";

afterEach(cleanup);

describe("GatesPage", () => {
  it("renders every door with its links under the locale prefix and a note for both breakpoints", async () => {
    render(await GatesPage({ locale: "en" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("home.doors.label");
    const doors = document.querySelectorAll("[data-gate]");
    expect(doors).toHaveLength(HOME_DOORS.length);
    const inspect = doors[HOME_DOORS.findIndex((d) => d.key === "inspect")] as HTMLElement;
    const hrefs = within(inspect).getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/en/lab", "/en/transparency"]);
    expect(within(inspect).getByText("start.forLabel")).toBeTruthy();
    expect(screen.getAllByText("start.note")).toHaveLength(2);
  });

  it("uses unprefixed paths for the default locale", async () => {
    render(await GatesPage({ locale: "tr" }));
    const link = document.querySelector('[data-gate-link="consulting"]');
    expect(link?.getAttribute("href")).toBe("/consulting");
  });
});

describe("start page", () => {
  it("builds canonical and language alternates per locale", async () => {
    const tr = await startMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const en = await startMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(tr.alternates?.canonical).toBe("/start");
    expect(en.alternates?.canonical).toBe("/en/start");
    expect(en.title).toBe("start.metaTitle");
    expect(en.description).toBe("start.lede");
    expect(Object.keys(en.alternates?.languages ?? {}).length).toBeGreaterThan(2);
  });

  it("renders the gates page for the locale", async () => {
    const element = await StartPage({ params: Promise.resolve({ locale: "en" }) });
    expect(element.type).toBe(GatesPage);
    expect(element.props).toEqual({ locale: "en" });
  });
});

describe("not-found views", () => {
  it("shows 404, the title and a home link", () => {
    render(<NotFound />);
    expect(screen.getByText("404")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("notFound.title");
    expect(screen.getByRole("link").getAttribute("href")).toBe("/");
  });

  it("catch-all route always ends in notFound, and metadata rejects unknown locales", async () => {
    await expect(CatchAll({ params: Promise.resolve({ locale: "en", rest: ["x"] }) })).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(CatchAll({ params: Promise.resolve({ locale: "zz", rest: ["x"] }) })).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(catchAllMetadata({ params: Promise.resolve({ locale: "zz", rest: ["x"] }) })).rejects.toThrow("NEXT_NOT_FOUND");
    const meta = await catchAllMetadata({ params: Promise.resolve({ locale: "en", rest: ["x"] }) });
    expect(meta.title).toBe("Page not found.");
  });
});

describe("ResponsiveDetails", () => {
  const withViewport = (wide: boolean) =>
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: wide && q.includes("1024px") }));

  it("collapses on a narrow viewport", () => {
    withViewport(false);
    render(<ResponsiveDetails id="d" title="Title">body</ResponsiveDetails>);
    expect((document.getElementById("d") as HTMLDetailsElement).open).toBe(false);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Title");
  });

  it("stays open on desktop", () => {
    withViewport(true);
    render(<ResponsiveDetails id="d" title="Title">body</ResponsiveDetails>);
    expect((document.getElementById("d") as HTMLDetailsElement).open).toBe(true);
  });
});
