// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MONO_LATER_ATTRIBUTE, MONO_LATER_SCRIPT, MONO_LATER_WAIT_MS } from "@/lib/mono-later";

const read = (file: string) => readFileSync(path.resolve(__dirname, "..", file), "utf8");
const waiting = () => document.documentElement.hasAttribute(MONO_LATER_ATTRIBUTE);

type Entry = { name: string };
function boot(entryTypes: string[] | undefined, { broken = false } = {}) {
  let report: (names: string[]) => void = () => {};
  const listeners: Record<string, () => void> = {};
  const timers: Array<{ run: () => void; ms: number }> = [];
  const observe = vi.fn();
  const disconnect = vi.fn();
  class Observer {
    static supportedEntryTypes = entryTypes;
    constructor(callback: (list: { getEntries: () => Entry[] }) => void) {
      report = (names) => callback({ getEntries: () => names.map((name) => ({ name })) });
    }
    observe(options: unknown) { observe(options); if (broken) throw new Error("no"); }
    disconnect = disconnect;
  }
  runInNewContext(MONO_LATER_SCRIPT, {
    document,
    PerformanceObserver: entryTypes ? Observer : undefined,
    addEventListener: (type: string, run: () => void) => { listeners[type] = run; },
    setTimeout: (run: () => void, ms: number) => { timers.push({ run, ms }); },
  });
  return { report: (...names: string[]) => report(names), listeners, timers, observe, disconnect };
}

beforeEach(() => document.documentElement.removeAttribute(MONO_LATER_ATTRIBUTE));

describe("the mono typeface is asked for after the first paint (YL-041)", () => {
  it("waits from the head on and ends with the first text or picture on the screen", () => {
    const page = boot(["mark", "paint"]);
    expect(waiting()).toBe(true);
    expect(page.observe).toHaveBeenCalledWith({ type: "paint", buffered: true });
    page.report("first-paint");
    expect(waiting(), "a bare background is not the first view").toBe(true);
    page.report("first-contentful-paint");
    expect(waiting()).toBe(false);
    expect(page.disconnect).toHaveBeenCalledTimes(1);
  });

  it("ends a fixed time after the load event if no paint is ever reported", () => {
    const page = boot(["paint"]);
    expect(page.timers).toEqual([]);
    page.listeners.load!();
    expect(page.timers.map((t) => t.ms)).toEqual([MONO_LATER_WAIT_MS]);
    expect(waiting()).toBe(true);
    page.timers[0]!.run();
    expect(waiting()).toBe(false);
  });

  it("never waits where the browser cannot report the paint, so the typeface loads as before", () => {
    boot(undefined);
    expect(waiting()).toBe(false);
    boot(["mark"]);
    expect(waiting()).toBe(false);
    boot(["paint"], { broken: true });
    expect(waiting()).toBe(false);
  });

  it("shows exactly the fallback faces of the typeface while it waits", () => {
    const css = read("src/app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(new RegExp(`([^{}]*\\[${MONO_LATER_ATTRIBUTE}\\][^{}]*)\\{([^}]*)\\}`, "g"))];
    expect(rules.map((m) => m[1]!.trim())).toEqual([`html[${MONO_LATER_ATTRIBUTE}]`]);
    const names = (text: string) => text.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    const shown = names(/^\s*--font-mono:\s*([^;]+);\s*$/.exec(rules[0]![2]!)![1]!);
    const layout = read("src/app/[locale]/layout.tsx");
    expect(shown).toEqual(names(/IBM_Plex_Mono\(\{[\s\S]*?fallback:\s*\[([^\]]+)\]/.exec(layout)![1]!));
  });
});
