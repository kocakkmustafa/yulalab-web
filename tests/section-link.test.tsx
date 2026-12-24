// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AnchorHTMLAttributes } from "react";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SectionLink } from "@/components/common/SectionLink";

// YL-085: a section link chosen a second time still leads to its section, and nothing of it is left for the next page.
// The router is not here: what counts is whether the click reaches it (a click that is prevented does not).
vi.mock("next/link", () => ({ default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} /> }));

const scrolled: string[] = [];
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id); };
  window.history.replaceState(null, "", "/en");
});
afterEach(() => {
  cleanup();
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

describe("SectionLink", () => {
  it("leaves the first choice to the router", () => {
    show();
    expect(choose()).toBe(true);
    window.history.replaceState(null, "", "/en#elsewhere");
    expect(choose()).toBe(true);
    expect(scrolled).toEqual([]);
  });

  it("scrolls itself when the address already names the section, and still tells its owner", () => {
    const told = vi.fn();
    show(false, told);
    window.history.replaceState(null, "", "/en#there");
    expect(choose()).toBe(false);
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
    window.history.replaceState(null, "", "/en#there");
    expect(choose()).toBe(false);
    expect(scrolled).toEqual([]);
  });

  it("scrolls on an ordinary page with eased wheel scrolling, which does not follow links", () => {
    document.documentElement.classList.add("lenis");
    show();
    window.history.replaceState(null, "", "/en#there");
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
    for (const [tag] of source.matchAll(/<(?:NextLink|Link)\b[^>]*?href=(?:"#|\{\s*["'`]#)[^>]*/g)) found.push(`${file}: ${tag.slice(0, 80)}`);
  }
  expect(seen).toBeGreaterThanOrEqual(10);
  expect(found).toEqual([]);
});
