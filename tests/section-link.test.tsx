// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AnchorHTMLAttributes } from "react";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goToSection, SectionLink } from "@/components/common/SectionLink";

// YL-085: a section link chosen a second time still leads to its section, and nothing of it is left for the next page.
// The router is not here: what counts is whether the click reaches it (a click that is prevented does not).
vi.mock("next/link", () => ({ default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} /> }));

const scrolled: string[] = [];
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id); };
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { run(); return 0; });
  window.history.replaceState(null, "", "/en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("lenis");
});

const show = (opening = false, onClick?: () => void) => render(
  <div {...(opening ? { "data-yula-experience": "true" } : {})}>
    <SectionLink href="#there" onClick={onClick}>go</SectionLink>
    <section id="there" />
  </div>,
);
/** Clicks and says whether the router got the click. */
function choose(init: MouseEventInit = {}) {
  const link = screen.getByText("go");
  const click = createEvent.click(link, init);
  fireEvent(link, click);
  return !click.defaultPrevented;
}

describe("goToSection", () => {
  const visit = (href: string, address: string) => {
    window.history.replaceState(null, "", address);
    render(<><a href={href} onClick={goToSection}>go</a><section id="there" /><section id="yön" /></>);
    const reached = choose();
    cleanup();
    return reached;
  };

  it("takes a full address of the page that is open, with a name in any script", () => {
    expect(visit("/en/contact#there", "/en/contact")).toBe(false);
    expect(visit("/en/contact#yön", "/en/contact#y%C3%B6n")).toBe(false);
    expect(scrolled).toEqual(["there", "yön"]);
  });

  it("leaves another page, another query and a link without a name to the router", () => {
    expect(visit("/en/contact#there", "/en/projects")).toBe(true);
    expect(visit("/en/contact#there", "/en/contact?a=1")).toBe(true);
    expect(visit("/en/contact", "/en/contact")).toBe(true);
    expect(scrolled).toEqual([]);
  });
});

describe("SectionLink", () => {
  it("writes the address and scrolls itself, whatever the address named before", () => {
    show();
    for (const before of ["/en", "/en#elsewhere"]) {
      window.history.replaceState(null, "", before);
      const entries = window.history.length;
      expect(choose()).toBe(false);
      expect(window.location.hash).toBe("#there");
      expect(window.history.length).toBe(entries + 1);
    }
    expect(scrolled).toEqual(["there", "there"]);
  });

  it("scrolls when the address already names the section, without a new entry, and still tells its owner", () => {
    const told = vi.fn();
    show(false, told);
    window.history.replaceState(null, "", "/en#there");
    const entries = window.history.length;
    expect(choose()).toBe(false);
    expect(window.history.length).toBe(entries);
    expect(scrolled).toEqual(["there"]);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("leaves a click that opens the link elsewhere alone", () => {
    show();
    window.history.replaceState(null, "", "/en#there");
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) expect(choose(init)).toBe(true);
    expect(scrolled).toEqual([]);
  });

  it("does not jump ahead of the opening's own eased scroll", () => {
    document.documentElement.classList.add("lenis");
    show(true);
    expect(choose()).toBe(false);
    expect(window.location.hash).toBe("#there");
    expect(scrolled).toEqual([]);
  });

  it("scrolls on an ordinary page with eased wheel scrolling, which does not follow links", () => {
    document.documentElement.classList.add("lenis");
    show();
    expect(choose()).toBe(false);
    expect(scrolled).toEqual(["there"]);
  });
});

it("no router link leads to a section of its own page except through SectionLink", () => {
  const root = path.resolve(__dirname, "../src");
  const found: string[] = [];
  let seen = 0;
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".tsx"))) {
    const source = readFileSync(path.join(root, file), "utf8");
    seen += source.match(/<SectionLink\b/g)?.length ?? 0;
    for (const [tag] of source.matchAll(/<(?:NextLink|Link)\b[^<]*?href=(?:"#|\{\s*["'`]#)[^>]*/g)) found.push(`${file}: ${tag.slice(0, 80)}`);
  }
  expect(seen).toBeGreaterThanOrEqual(10);
  expect(found).toEqual([]);
});
