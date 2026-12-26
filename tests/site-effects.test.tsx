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

/** The reveal scan starts after the next frame (YL-085), smooth scroll at once. */
const afterTheFrame = () => vi.waitFor(() => expect(hooks.startReveal).toHaveBeenCalled());

describe("SiteEffects", () => {
  it("renders no markup of its own", () => {
    arm();
    const { container } = render(<SiteEffects />);
    expect(container.innerHTML).toBe("");
  });

  it("starts scroll reveal and site smooth scroll exactly once on mount", async () => {
    arm();
    render(<SiteEffects />);
    expect(hooks.startReveal, "not in the piece in which React starts").not.toHaveBeenCalled();
    await afterTheFrame();
    expect(hooks.startReveal).toHaveBeenCalledTimes(1);
    expect(hooks.startSiteSmoothScroll).toHaveBeenCalledTimes(1);
    expect(hooks.stopReveal).not.toHaveBeenCalled();
    expect(hooks.stopScroll).not.toHaveBeenCalled();
  });

  it("does not restart them on re-render", async () => {
    arm();
    const view = render(<SiteEffects />);
    view.rerender(<SiteEffects />);
    await afterTheFrame();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hooks.startReveal).toHaveBeenCalledTimes(1);
    expect(hooks.startSiteSmoothScroll).toHaveBeenCalledTimes(1);
  });

  it("runs both teardown functions on unmount, once each", async () => {
    arm();
    const view = render(<SiteEffects />);
    await afterTheFrame();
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
