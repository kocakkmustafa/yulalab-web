// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ValueCard } from "@/components/manifesto/ValueCard";
import { LAB_DEMO_LOADERS } from "@/components/lab/lab-demo-loaders";
import { LAB_DEMOS } from "@/data/lab-demos";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("small components (WEB-075 slice 8)", () => {
  it("numbers a value card from one and shows its title and description", () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    render(<ValueCard index={2} title="Honest tools" description="We say what works." />);
    expect(screen.getByRole("heading", { name: "Honest tools" })).toBeTruthy();
    expect(screen.getByText("03")).toBeTruthy();
    expect(screen.getByText("We say what works.")).toBeTruthy();
  });

  it("loads every registered Lab demo as a component on demand", async () => {
    expect(Object.keys(LAB_DEMO_LOADERS).sort()).toEqual(LAB_DEMOS.map((d) => d.id).sort());
    for (const load of Object.values(LAB_DEMO_LOADERS)) {
      expect(typeof (await load())).toMatch(/function|object/);
    }
  });
});
