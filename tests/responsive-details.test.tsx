// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResponsiveDetails } from "@/components/projects/ResponsiveDetails";

let wide = false;
let listeners: Array<() => void> = [];

function stubMedia() {
  listeners = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query === "(min-width: 1024px)" && wide; },
    addEventListener: (_: string, cb: () => void) => { listeners.push(cb); },
    removeEventListener: (_: string, cb: () => void) => { listeners = listeners.filter((l) => l !== cb); },
  }));
}
const resize = (next: boolean) => { wide = next; act(() => { for (const l of [...listeners]) l(); }); };

const Section = () => (
  <ResponsiveDetails id="s4" title="Try it">
    <p id="inside">body</p>
  </ResponsiveDetails>
);
const details = (c: HTMLElement) => c.querySelector("details")!;

const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  wide = false;
  stubMedia();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // jsdom has no scrollIntoView: restore "absent", not an own `undefined` property.
  if (originalScrollIntoView === undefined) delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  else Element.prototype.scrollIntoView = originalScrollIntoView;
});

describe("ResponsiveDetails", () => {
  it("server HTML is fully open so crawlers and no-JS readers get every section", () => {
    expect(renderToString(<Section />)).toMatch(/<details[^>]* open=""/);
  });

  it("is folded on a narrow screen and open on a wide one", () => {
    const narrow = render(<Section />);
    expect(details(narrow.container).open).toBe(false);
    cleanup();
    wide = true;
    const desk = render(<Section />);
    expect(details(desk.container).open).toBe(true);
  });

  it("exposes its id, a test id and the title as an h2", () => {
    const { container, getByTestId } = render(<Section />);
    expect(details(container).id).toBe("s4");
    expect(getByTestId("pd-s4")).toBe(details(container));
    expect(container.querySelector("summary h2")?.textContent).toBe("Try it");
  });

  it("is a stop for the keyboard only where it can be folded (YL-043)", () => {
    const { container } = render(<Section />);
    const summary = container.querySelector("summary")!;
    expect(summary.hasAttribute("tabindex")).toBe(false);
    resize(true);
    expect(summary.getAttribute("tabindex")).toBe("-1");
  });

  it("follows a viewport change in both directions", () => {
    const { container } = render(<Section />);
    resize(true);
    expect(details(container).open).toBe(true);
    resize(false);
    expect(details(container).open).toBe(false);
  });

  it("does not let a click collapse the section on desktop", () => {
    wide = true;
    const { container } = render(<Section />);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    container.querySelector("summary")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(details(container).open).toBe(true);
  });

  it("lets a click toggle on mobile", () => {
    const { container } = render(<Section />);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    container.querySelector("summary")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it("remembers a reader's choice on mobile, so a later resize cycle keeps it open", () => {
    const { container } = render(<Section />);
    const el = details(container);
    el.open = true;
    fireEvent(el, new Event("toggle"));
    resize(true);
    resize(false);
    expect(details(container).open).toBe(true);
  });

  it("forgets that choice again once the reader closes it", () => {
    const { container } = render(<Section />);
    const el = details(container);
    el.open = true;
    fireEvent(el, new Event("toggle"));
    el.open = false;
    fireEvent(el, new Event("toggle"));
    resize(true);
    resize(false);
    expect(details(container).open).toBe(false);
  });

  it("opens and scrolls to a #hash target inside a folded section on load", () => {
    window.history.replaceState(null, "", "/#inside");
    const { container } = render(<Section />);
    expect(details(container).open).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("opens on a later hashchange, but ignores a hash that points elsewhere", () => {
    const { container } = render(<Section />);
    window.history.replaceState(null, "", "/#elsewhere");
    act(() => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
    expect(details(container).open).toBe(false);
    window.history.replaceState(null, "", "/#inside");
    act(() => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
    expect(details(container).open).toBe(true);
  });

  it("stays open (server answer) when matchMedia does not exist", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { container } = render(<Section />);
    expect(details(container).open).toBe(true);
  });
});

afterAll(() => {
  // The last afterEach has restored it: an environment without scrollIntoView stays without the key.
  expect("scrollIntoView" in Element.prototype).toBe(originalScrollIntoView !== undefined);
});
