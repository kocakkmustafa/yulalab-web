// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiteEffects } from "@/components/layout/SiteEffects";

const hooks = vi.hoisted(() => ({
  stopReveal: vi.fn(),
  stopScroll: vi.fn(),
  startReveal: vi.fn(),
  startSiteSmoothScroll: vi.fn(),
}));
vi.mock("@/lib/reveal", () => ({ startReveal: hooks.startReveal }));
vi.mock("@/lib/smooth-scroll", () => ({ startSiteSmoothScroll: hooks.startSiteSmoothScroll }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function arm() {
  hooks.startReveal.mockReturnValue(hooks.stopReveal);
  hooks.startSiteSmoothScroll.mockReturnValue(hooks.stopScroll);
}

describe("SiteEffects", () => {
  it("renders no markup of its own", () => {
    arm();
    const { container } = render(<SiteEffects />);
    expect(container.innerHTML).toBe("");
  });

  it("starts scroll reveal and site smooth scroll exactly once on mount", () => {
    arm();
    render(<SiteEffects />);
    expect(hooks.startReveal).toHaveBeenCalledTimes(1);
    expect(hooks.startSiteSmoothScroll).toHaveBeenCalledTimes(1);
    expect(hooks.stopReveal).not.toHaveBeenCalled();
    expect(hooks.stopScroll).not.toHaveBeenCalled();
  });

  it("does not restart them on re-render", () => {
    arm();
    const view = render(<SiteEffects />);
    view.rerender(<SiteEffects />);
    expect(hooks.startReveal).toHaveBeenCalledTimes(1);
    expect(hooks.startSiteSmoothScroll).toHaveBeenCalledTimes(1);
  });

  it("runs both teardown functions on unmount, once each", () => {
    arm();
    const view = render(<SiteEffects />);
    view.unmount();
    expect(hooks.stopReveal).toHaveBeenCalledTimes(1);
    expect(hooks.stopScroll).toHaveBeenCalledTimes(1);
  });

  it("hands the entry of a plain anchor to the router while it is mounted, and not after", () => {
    arm();
    const replace = vi.spyOn(window.history, "replaceState");
    const arrive = () => window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: window.location.href, newURL: window.location.href }));
    const view = render(<SiteEffects />);
    arrive();
    expect(replace).toHaveBeenCalledTimes(1);
    view.unmount();
    arrive();
    expect(replace).toHaveBeenCalledTimes(1);
    replace.mockRestore();
  });
});
