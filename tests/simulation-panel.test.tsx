// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SimulationPanel } from "@/components/prototype/SimulationPanel";
import { copyFor } from "@/components/prototype/copy";
import type { Access } from "@/components/prototype/universe-core";

afterEach(cleanup);

const links: Access = { kind: "links", links: [{ label: "App Store", href: "https://a.test" }, { label: "Web", href: "https://w.test" }] };
const notify: Access = { kind: "notify", href: "/contact" };

const tabs = () => screen.getAllByRole("tab");
const selected = () => tabs().filter((t) => t.getAttribute("aria-selected") === "true");

describe("SimulationPanel (WEB-075)", () => {
  it("opens on the status tab and restates the recorded badge", () => {
    render(<SimulationPanel locale="en" name="Ostinato" badge="beta" access={links} />);
    expect(selected().map((t) => t.id)).toEqual(["sim-tab-status"]);
    expect(screen.getByRole("tabpanel").textContent).toBe("Recorded status for Ostinato: Beta.");
    // The "not a real capability" label is always visible.
    expect(screen.getByText(copyFor("en").sim.label)).toBeTruthy();
    expect(screen.getByText(copyFor("en").sim.notReal)).toBeTruthy();
  });

  it("is a roving tabindex: only the selected tab is in the tab order", () => {
    render(<SimulationPanel locale="en" name="X" badge="live" access={links} />);
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    fireEvent.click(screen.getByRole("tab", { name: "Data" }));
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, -1, 0]);
    expect(screen.getByRole("tabpanel").textContent).toBe(copyFor("en").sim.data);
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("sim-tab-data");
  });

  it("joins every registry link label on the access tab, and says so when there is none", () => {
    const { unmount } = render(<SimulationPanel locale="en" name="X" badge="live" access={links} />);
    fireEvent.click(screen.getByRole("tab", { name: "Access path" }));
    expect(screen.getByRole("tabpanel").textContent).toBe(
      "The registry has a real App Store / Web link; the product itself opens there.",
    );
    unmount();
    render(<SimulationPanel locale="en" name="X" badge="soon" access={notify} />);
    fireEvent.click(screen.getByRole("tab", { name: "Access path" }));
    expect(screen.getByRole("tabpanel").textContent).toBe(copyFor("en").sim.accessNone);
  });

  it("moves between tabs with the arrow, Home and End keys, wrapping at both ends, and focuses the target", () => {
    render(<SimulationPanel locale="en" name="X" badge="live" access={links} />);
    const [status, access, data] = tabs();
    fireEvent.keyDown(status, { key: "ArrowLeft" });
    expect(selected()[0]).toBe(data);
    expect(document.activeElement).toBe(data);
    fireEvent.keyDown(data, { key: "ArrowRight" });
    expect(selected()[0]).toBe(status);
    fireEvent.keyDown(status, { key: "ArrowRight" });
    expect(selected()[0]).toBe(access);
    fireEvent.keyDown(access, { key: "End" });
    expect(selected()[0]).toBe(data);
    fireEvent.keyDown(data, { key: "Home" });
    expect(selected()[0]).toBe(status);
    expect(document.activeElement).toBe(status);
  });

  it("ignores other keys (no preventDefault, no change)", () => {
    render(<SimulationPanel locale="en" name="X" badge="live" access={links} />);
    const [status] = tabs();
    const notPrevented = fireEvent.keyDown(status, { key: "a" });
    expect(notPrevented).toBe(true);
    expect(selected()[0]).toBe(status);
    // A handled key does call preventDefault.
    expect(fireEvent.keyDown(status, { key: "ArrowRight" })).toBe(false);
  });

  it("renders Turkish copy for tr and English for every other locale", () => {
    const { unmount } = render(<SimulationPanel locale="tr" name="Ostinato" badge="live" access={links} />);
    expect(screen.getByRole("tabpanel").textContent).toBe("Ostinato için kayıtlı durum: Yayında.");
    unmount();
    render(<SimulationPanel locale="de" name="Ostinato" badge="live" access={links} />);
    expect(screen.getByRole("tabpanel").textContent).toBe("Recorded status for Ostinato: Live.");
  });
});
