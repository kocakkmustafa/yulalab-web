// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StripRow } from "@/components/projects/StripRow";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** A phone of 390 px, 24 px to the content edge, cards of 120 px with 32 px between them; `at` is the current one. */
function start(at: number, dir: "ltr" | "rtl") {
  const left = dir === "ltr" ? 24 + at * 152 : 390 - 24 - 120 - at * 152;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.tagName === "UL" ? new DOMRect(0, 0, 390, 200) : new DOMRect(left, 0, 120, 180);
  });
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ direction: dir, paddingLeft: "24px", paddingRight: "24px" } as CSSStyleDeclaration);
  const { container } = render(<StripRow current="x" className=""><li><a href="#x" aria-current="page">x</a></li></StripRow>);
  return container.querySelector("ul")!.scrollLeft;
}

describe("the row of products starts with the current one whole", () => {
  it.each([["ltr", 1], ["rtl", -1]] as const)("%s: a card that is cut moves to the content edge, a whole one stays", (dir, sign) => {
    expect(start(0, dir)).toBe(0);
    cleanup();
    expect(start(1, dir)).toBe(0);
    cleanup();
    expect(start(2, dir)).toBe(sign * 304);
    cleanup();
    expect(start(6, dir)).toBe(sign * 912);
  });
});
