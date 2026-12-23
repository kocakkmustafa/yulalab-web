// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageTransition } from "@/components/layout/PageTransition";

const state = vi.hoisted(() => ({ pathname: "/lab", reduce: false }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => state.pathname }));

/** What the wrapper asks the browser for: how visible, and how long the way there takes (0 = at once). */
const wrap = (c: HTMLElement) => {
  const { style } = c.querySelector<HTMLElement>("[data-route-entry]")!;
  return { dataset: { opacity: style.opacity, duration: String(parseFloat(/opacity ([\d.]+)s/.exec(style.transition)?.[1] ?? "0")) } };
};
// A wrapper keeps the Next link-in-page rule quiet: these are plain DOM anchors on purpose.
const Anchor = (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />;
const Page = () => (
  <PageTransition>
    <main id="main-content" tabIndex={-1}>
      <Anchor data-testid="internal" href="/manifesto">in</Anchor>
      <Anchor data-testid="same" href="/lab">same</Anchor>
      <Anchor data-testid="hash" href="/lab#x">hash</Anchor>
      <Anchor data-testid="external" href="https://example.org/x">out</Anchor>
      <Anchor data-testid="self" href="/projects" target="_self">self</Anchor>
      <Anchor data-testid="blank" href="/notes" target="_blank">blank</Anchor>
      <Anchor data-testid="dl" href="/file.pdf" download>dl</Anchor>
    </main>
  </PageTransition>
);

// jsdom cannot navigate; cancel the default action so link clicks stay quiet.
const swallow = (event: Event) => event.preventDefault();

beforeEach(() => {
  document.addEventListener("click", swallow);
  vi.useFakeTimers();
  state.pathname = "/lab";
  state.reduce = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: state.reduce && query === "(prefers-reduced-motion: reduce)" }));
  window.history.replaceState(null, "", "/lab");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.removeEventListener("click", swallow);
  cleanup();
  vi.useRealTimers();
});

describe("PageTransition leaving state", () => {
  it("starts fully visible and fades out on a plain click of an internal link", () => {
    const { container, getByTestId } = render(<Page />);
    expect(wrap(container).dataset.opacity).toBe("1");
    fireEvent.click(getByTestId("internal"), { button: 0 });
    expect(wrap(container).dataset.opacity).toBe("0");
  });

  it.each([
    ["same path", "same"],
    ["hash jump", "hash"],
    ["other origin", "external"],
    ["new tab", "blank"],
    ["download", "dl"],
  ])("ignores %s links", (_name, id) => {
    const { container, getByTestId } = render(<Page />);
    fireEvent.click(getByTestId(id), { button: 0 });
    expect(wrap(container).dataset.opacity).toBe("1");
  });

  it.each([
    ["meta", { metaKey: true }],
    ["ctrl", { ctrlKey: true }],
    ["shift", { shiftKey: true }],
    ["alt", { altKey: true }],
    ["middle button", { button: 1 }],
  ])("ignores a %s click", (_name, init) => {
    const { container, getByTestId } = render(<Page />);
    fireEvent.click(getByTestId("internal"), { button: 0, ...init });
    expect(wrap(container).dataset.opacity).toBe("1");
  });

  it("ignores clicks that are not on a link", () => {
    const { container } = render(<Page />);
    fireEvent.click(container.querySelector("main")!, { button: 0 });
    expect(wrap(container).dataset.opacity).toBe("1");
  });

  it("does not stay faded out for ever when the navigation never lands (5 s)", () => {
    const { container, getByTestId } = render(<Page />);
    fireEvent.click(getByTestId("internal"), { button: 0 });
    act(() => { vi.advanceTimersByTime(4999); });
    expect(wrap(container).dataset.opacity).toBe("0");
    act(() => { vi.advanceTimersByTime(1); });
    expect(wrap(container).dataset.opacity).toBe("1");
  });

  it("becomes visible again as soon as the pathname changes", () => {
    const view = render(<Page />);
    fireEvent.click(view.getByTestId("internal"), { button: 0 });
    state.pathname = "/manifesto";
    view.rerender(<Page />);
    expect(wrap(view.container).dataset.opacity).toBe("1");
    expect(wrap(view.container).dataset.duration).toBe("0"); // the new page has a fade of its own, no second one here
  });

  it.each([["same path", "same"], ["hash jump", "hash"]])("a second click that stays here (%s) brings the page back at once, softly", (_name, id) => {
    const { container, getByTestId } = render(<Page />);
    fireEvent.click(getByTestId("internal"), { button: 0 });
    fireEvent.click(getByTestId(id), { button: 0 });
    expect(wrap(container).dataset.opacity).toBe("1");
    expect(Number(wrap(container).dataset.duration)).toBeGreaterThan(0);
  });

  it("is visible when the browser brings the page back as it was left", () => {
    const { container, getByTestId } = render(<Page />);
    const show = (persisted: boolean) => act(() => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })); });
    fireEvent.click(getByTestId("internal"), { button: 0 });
    show(false);
    expect(wrap(container).dataset.opacity).toBe("0");
    show(true);
    expect(wrap(container).dataset.opacity).toBe("1");
  });

  it("neither fades on click nor on arrival under reduced motion", () => {
    state.reduce = true;
    const view = render(<Page />);
    const still = () => {
      expect(wrap(view.container).dataset.opacity).toBe("1");
      expect(wrap(view.container).dataset.duration).toBe("0");
    };
    fireEvent.click(view.getByTestId("internal"), { button: 0 });
    still();
    state.pathname = "/manifesto";
    view.rerender(<Page />);
    still();
  });

  it("removes the very click handler it added when it unmounts", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const view = render(<Page />);
    const handler = add.mock.calls.find(([type]) => type === "click")![1];
    expect(remove).not.toHaveBeenCalledWith("click", handler);
    view.unmount();
    expect(remove).toHaveBeenCalledWith("click", handler);
  });

  it("restarts the 5 s safety timer on a second click instead of keeping the first", () => {
    const { container, getByTestId } = render(<Page />);
    fireEvent.click(getByTestId("internal"), { button: 0 });
    act(() => { vi.advanceTimersByTime(3000); });
    fireEvent.click(getByTestId("internal"), { button: 0 });
    act(() => { vi.advanceTimersByTime(4999); });
    expect(wrap(container).dataset.opacity).toBe("0");
    act(() => { vi.advanceTimersByTime(1); });
    expect(wrap(container).dataset.opacity).toBe("1");
  });

  it("treats target=_self as same-window and uses a real fade-out when motion is allowed", () => {
    const { container, getByTestId } = render(<Page />);
    fireEvent.click(getByTestId("self"), { button: 0 });
    expect(wrap(container).dataset.opacity).toBe("0");
    // One second along the site's own curve (--ease-ui).
    expect(container.querySelector<HTMLElement>("[data-route-entry]")!.style.transition).toBe("opacity 1s cubic-bezier(0.25, 0.46, 0.45, 0.94)");
  });
});

describe("PageTransition focus", () => {
  it("moves focus to #main-content after a route change", () => {
    const view = render(<Page />);
    expect(document.activeElement).not.toBe(document.getElementById("main-content"));
    state.pathname = "/manifesto";
    view.rerender(<Page />);
    expect(document.activeElement).toBe(document.getElementById("main-content"));
  });

  it("leaves focus alone when the URL carries a hash", () => {
    const view = render(<Page />);
    window.history.replaceState(null, "", "/manifesto#values");
    state.pathname = "/manifesto";
    view.rerender(<Page />);
    expect(document.activeElement).not.toBe(document.getElementById("main-content"));
  });

  it("does not steal focus on a re-render with the same path", () => {
    const view = render(<Page />);
    view.rerender(<Page />);
    expect(document.activeElement).toBe(document.body);
  });
});
