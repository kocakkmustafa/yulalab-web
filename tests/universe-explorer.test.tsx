// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UniverseExplorer } from "@/components/prototype/UniverseExplorer";
import { PrototypeStatusBadge } from "@/components/prototype/PrototypeStatusBadge";
import { LocalizedText } from "@/components/prototype/LocalizedText";
import { copyFor } from "@/components/prototype/copy";
import type { UniverseEntry } from "@/components/prototype/universe-core";

vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

const entry = (over: Partial<UniverseEntry> & Pick<UniverseEntry, "slug" | "badge">): UniverseEntry => ({
  name: over.slug.toUpperCase(),
  group: "main",
  lifecycle: "live",
  tagline: `tag ${over.slug}`,
  category: `cat ${over.slug}`,
  access: { kind: "links", links: [{ label: "Store", href: `https://s.test/${over.slug}` }] },
  privacyUrl: `/privacy/${over.slug}`,
  supportUrl: "/support",
  ...over,
});

const ENTRIES = [
  entry({ slug: "alpha", badge: "live" }),
  entry({ slug: "beta1", badge: "beta", group: "portfolio" }),
  entry({ slug: "soon1", badge: "soon", group: "portfolio", access: { kind: "notify", href: "/contact" } }),
];

function stubDesktop(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches, addEventListener: () => undefined, removeEventListener: () => undefined }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const c = copyFor("en");

describe("UniverseExplorer (WEB-075)", () => {
  it("groups entries, shows a derived summary, and has no preview buttons below desktop width", () => {
    stubDesktop(false);
    render(<UniverseExplorer entries={ENTRIES} locale="en" initialFilter="all" />);
    expect(screen.getByRole("heading", { name: /Main products/ }).textContent).toContain("1 product");
    expect(screen.getByRole("heading", { name: /Portfolio/ }).textContent).toContain("2 products");
    expect(screen.getByText(/Live: 1 · Beta: 1 · Coming soon: 1 · 3 products/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: c.universe.preview })).toBeNull();
    expect(document.getElementById("universe-panel")).toBeNull();
    // A product with no store link offers the notify path instead.
    expect(screen.getAllByRole("link", { name: c.detail.notify })[0].getAttribute("href")).toBe("/contact");
  });

  it("filters by status, syncs ?durum=, and shows the empty state", () => {
    stubDesktop(false);
    render(<UniverseExplorer entries={ENTRIES} locale="en" initialFilter="all" />);
    fireEvent.click(screen.getByRole("button", { name: "Beta" }));
    expect(screen.queryByText("ALPHA")).toBeNull();
    expect(screen.getByText("BETA1")).toBeTruthy();
    expect(window.location.search).toBe("?durum=beta");
    expect(screen.getByRole("button", { name: "Beta" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: c.universe.all }));
    expect(window.location.search).toBe("");
    expect(screen.getByText("ALPHA")).toBeTruthy();
  });

  it("shows the empty message when the filter matches nothing", () => {
    stubDesktop(false);
    render(<UniverseExplorer entries={[ENTRIES[0]]} locale="en" initialFilter="soon" />);
    expect(screen.getByText(c.universe.empty)).toBeTruthy();
  });

  it("on desktop opens a preview panel, syncs ?katman=, and notes research status for 'soon'", () => {
    stubDesktop(true);
    render(<UniverseExplorer entries={ENTRIES} locale="en" initialFilter="all" />);
    const panel = document.getElementById("universe-panel") as HTMLElement;
    expect(within(panel).getByText(c.universe.panelEmpty)).toBeTruthy();
    const previews = screen.getAllByRole("button", { name: c.universe.preview });
    expect(previews).toHaveLength(3);
    fireEvent.click(previews[2]);
    expect(window.location.search).toBe("?katman=soon1");
    expect(previews[2].getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).getByText(c.researchNote)).toBeTruthy();
    expect(within(panel).getByRole("link", { name: c.detail.s5privacy }).getAttribute("href")).toBe("/privacy/soon1");
    fireEvent.click(previews[0]);
    expect(within(panel).queryByText(c.researchNote)).toBeNull();
    expect(within(panel).getByRole("link", { name: /Store/ }).getAttribute("href")).toBe("https://s.test/alpha");
  });

  it("drops a preselected product that the filter hides", () => {
    stubDesktop(true);
    render(<UniverseExplorer entries={ENTRIES} locale="en" initialFilter="beta" initialSlug="alpha" />);
    expect(within(document.getElementById("universe-panel") as HTMLElement).getByText(c.universe.panelEmpty)).toBeTruthy();
  });
});

describe("PrototypeStatusBadge and LocalizedText (WEB-075)", () => {
  it("pairs text with a shape glyph and a screen-reader hint for every kind", () => {
    const expected = { live: "●", beta: "◐", soon: "○", archived: "–" } as const;
    for (const kind of ["live", "beta", "soon", "archived"] as const) {
      const { container, unmount } = render(<PrototypeStatusBadge kind={kind} copy={c} />);
      const el = container.firstElementChild as HTMLElement;
      expect(el.title).toBe(c.badgeHint[kind]);
      expect(el.querySelector("[aria-hidden]")?.textContent).toBe(expected[kind]);
      expect(el.textContent).toContain(c.badge[kind]);
      expect(el.querySelector(".sr-only")?.textContent).toBe(` — ${c.badgeHint[kind]}`);
      unmount();
    }
  });

  it("tags text with its language and sets rtl only for right-to-left locales", () => {
    const { container } = render(
      <>
        <LocalizedText locale="ar">a</LocalizedText>
        <LocalizedText locale="de">b</LocalizedText>
      </>,
    );
    const [ar, de] = Array.from(container.querySelectorAll("span"));
    expect([ar.lang, ar.dir]).toEqual(["ar", "rtl"]);
    expect([de.lang, de.getAttribute("dir")]).toEqual(["de", null]);
  });
});
