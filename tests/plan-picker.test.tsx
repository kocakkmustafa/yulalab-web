// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanPicker } from "@/components/projects/PlanPicker";
import {
  PLAN_DEMO_SELECT_EVENT,
  PLAN_INTENTS,
  buildPlanCard,
  type PlanLabels,
} from "@/components/projects/braavolabs-plan-demo-data";

const text = (key: string) => `T:${key}`;
const cards = PLAN_INTENTS.map((i) => buildPlanCard(i, text));
const labels: PlanLabels = {
  intent: "Intent",
  example: "Example",
  note: "Note",
  steps: "Steps",
  approvals: "Approvals",
  risk: "Risk",
  output: "Output",
};

function setup(onSelect?: (i: string) => void) {
  return render(
    <PlanPicker
      cards={cards}
      labels={labels}
      pickerLabel="Pick"
      announcePrefix="Showing"
      fallback={<p data-testid="fallback">server html</p>}
      onSelect={onSelect}
    />,
  );
}

const radios = () => screen.getAllByRole("radio");

describe("PlanPicker (WEB-075)", () => {
  afterEach(cleanup);

  it("replaces the server fallback with a radiogroup after hydration, first card selected", () => {
    setup();
    expect(screen.queryByTestId("fallback")).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "Pick" })).toBeTruthy();
    expect(radios().map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("content");
  });

  it("shows the server fallback as static markup before hydration", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(
      <PlanPicker cards={cards} labels={labels} pickerLabel="Pick" announcePrefix="A" fallback={<p>server html</p>} />,
    );
    expect(html).toBe("<p>server html</p>");
  });

  it("selecting a card swaps it, announces it, calls onSelect and fires a non-bubbling event", () => {
    const onSelect = vi.fn();
    const { container } = setup(onSelect);
    const root = screen.getByTestId("plan-picker");
    const heard = vi.fn();
    root.addEventListener(PLAN_DEMO_SELECT_EVENT, (e) => heard((e as CustomEvent).detail, e.bubbles));
    const outer = vi.fn();
    container.addEventListener(PLAN_DEMO_SELECT_EVENT, outer);

    fireEvent.click(radios()[1]);
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("report");
    expect(radios()[1].getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("plan-announce").textContent).toBe(`Showing: ${cards[1].label}`);
    expect(onSelect).toHaveBeenCalledWith("report");
    expect(heard).toHaveBeenCalledWith({ intent: "report" }, false);
    expect(outer).not.toHaveBeenCalled();
  });

  it("does not report a re-pick of the current card", () => {
    const onSelect = vi.fn();
    setup(onSelect);
    fireEvent.click(radios()[0]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId("plan-announce").textContent).toBe("");
  });

  it("moves with the arrow keys, wrapping at both ends, and moves focus", () => {
    setup();
    fireEvent.keyDown(radios()[0], { key: "ArrowLeft" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("software");
    expect(document.activeElement).toBe(radios()[2]);
    fireEvent.keyDown(radios()[2], { key: "ArrowRight" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("content");
    fireEvent.keyDown(radios()[0], { key: "ArrowDown" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("report");
    fireEvent.keyDown(radios()[1], { key: "ArrowUp" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("content");
  });

  it("Home and End jump to the first and last card", () => {
    setup();
    fireEvent.keyDown(radios()[0], { key: "End" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("software");
    fireEvent.keyDown(radios()[2], { key: "Home" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("content");
  });

  it("ignores other keys", () => {
    const onSelect = vi.fn();
    setup(onSelect);
    const notPrevented = fireEvent.keyDown(radios()[0], { key: "a" });
    expect(notPrevented).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("reverses the arrow keys in a right-to-left context", () => {
    setup();
    screen.getByTestId("plan-picker").style.direction = "rtl";
    fireEvent.keyDown(radios()[0], { key: "ArrowLeft" });
    expect(screen.getByTestId("plan-card").getAttribute("data-intent")).toBe("report");
  });
});
