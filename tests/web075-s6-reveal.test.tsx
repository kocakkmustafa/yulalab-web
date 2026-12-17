// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Reveal } from "@/components/common/Reveal";
import { ScrollMarquee } from "@/components/common/ScrollMarquee";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ScrollMarquee", () => {
  it("repeats the word six times, hidden from assistive technology", () => {
    const { container } = render(<ScrollMarquee text="Yula" className="extra" />);
    const root = container.querySelector("[data-scroll-marquee]") as HTMLElement;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.getAttribute("dir")).toBe("ltr");
    expect(root.className).toContain("extra");
    expect(screen.queryAllByText("Yula", { ignore: "" })).toHaveLength(6);
  });
});

describe("Reveal", () => {
  const stubMotion = (reduced: boolean) =>
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));

  it("stays plain without IntersectionObserver and applies delay and class", () => {
    stubMotion(false);
    vi.stubGlobal("IntersectionObserver", undefined);
    const { container } = render(<Reveal className="x" delay={120}>hello</Reveal>);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toBe("reveal x");
    expect(el.style.transitionDelay).toBe("120ms");
    expect(screen.getByText("hello")).toBeTruthy();
  });

  it("arms on mount and marks itself in view once intersecting", () => {
    stubMotion(false);
    let callback: (e: Array<{ isIntersecting: boolean }>) => void = () => {};
    const observe = vi.fn();
    const unobserve = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: typeof callback) {
          callback = cb;
        }
        observe = observe;
        unobserve = unobserve;
        disconnect = vi.fn();
      },
    );
    const { container } = render(<Reveal>body</Reveal>);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toBe("reveal is-ready");
    act(() => callback([{ isIntersecting: false }]));
    expect(el.className).toBe("reveal is-ready");
    act(() => callback([{ isIntersecting: true }]));
    expect(el.className).toBe("reveal is-ready is-in");
    expect(unobserve).toHaveBeenCalledWith(el);
  });

  it("is left visible for reduced motion", () => {
    stubMotion(true);
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    const { container } = render(<Reveal>body</Reveal>);
    expect((container.firstElementChild as HTMLElement).className).toBe("reveal");
  });
});
