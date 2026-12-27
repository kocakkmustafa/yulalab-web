// @vitest-environment jsdom
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";
import { SECTION_AT_ONCE_SCRIPT } from "@/lib/section-at-once";

const way = () => document.documentElement.style.getPropertyValue("scroll-behavior") || document.documentElement.style.scrollBehavior || "";

function boot(hash: string) {
  const listeners: Record<string, () => void> = {};
  let frames: Array<() => void> = [];
  runInNewContext(SECTION_AT_ONCE_SCRIPT, {
    document,
    location: { hash },
    addEventListener: (type: string, run: () => void) => { listeners[type] = run; },
    requestAnimationFrame: (run: () => void) => { frames.push(run); },
  });
  return { listeners, frame: () => { const now = frames; frames = []; now.forEach((run) => run()); } };
}

beforeEach(() => { document.documentElement.style.scrollBehavior = ""; });

describe("an address with a section name opens at the section at once", () => {
  it("does not glide while the page loads, and glides again two frames after the load event", () => {
    const page = boot("#a-section");
    expect(way()).toBe("auto");
    page.frame();
    expect(way(), "before the load event nothing gives it back").toBe("auto");
    page.listeners.load!();
    page.frame();
    expect(way(), "the frame of the load event itself is still part of the way there").toBe("auto");
    page.frame();
    expect(way()).toBe("");
  });

  it.each(["", "#"])("leaves a page without a section name as it is (%j)", (hash) => {
    const page = boot(hash);
    expect(way()).toBe("");
    expect(page.listeners).toEqual({});
  });
});
