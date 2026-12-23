// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENED_PAGE_MS, START_ANYWAY_MS, scriptsAfterPaint, starter, withScriptsAfterPaint } from "../scripts/build/scripts-after-paint.mjs";

// YL-041: the last step of the build. Files are fetched early, but none of them runs before the first paint.
const A = "/_next/static/chunks/a.js", B = "/_next/static/chunks/b.js", RUNTIME = "/_next/static/chunks/turbopack-1.js";
const PAGE = `<!DOCTYPE html><html><head><meta charSet="utf-8"/><link rel="preload" as="script" fetchPriority="low" href="${B}"/>`
  + `<script src="${A}" async=""></script><script src="${RUNTIME}" async=""></script><script src="/_next/static/chunks/old.js" noModule=""></script>`
  + `<script>theme("<script src=x>")</script></head><body><h1>T</h1><script type="application/ld+json">{"a":1}</script>`
  + `<script id="_R_">push()</script><script src="${B}" async=""></script><script>self.__next_f.push([1])</script></body></html>`;

describe("the page written by the build", () => {
  const out = withScriptsAfterPaint(PAGE);
  const tags = [...out.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);

  it("no Next file is a running script tag any more; each is preloaded once, in its old place and with its low priority", () => {
    expect(tags.filter((t) => t.includes("async"))).toEqual([]);
    for (const file of [A, B, RUNTIME]) expect(out.split(`<link rel="preload" as="script" fetchPriority="low" href="${file}"/>`)).toHaveLength(2);
    expect(out.indexOf(A)).toBeLessThan(out.indexOf("old.js"));
  });

  it("everything else stays: old-browser file, inline scripts, data, text", () => {
    const rest = PAGE.replace(`<script src="${B}" async=""></script>`, "")
      .replace(`<script src="${A}" async=""></script>`, `<link rel="preload" as="script" fetchPriority="low" href="${A}"/>`)
      .replace(`<script src="${RUNTIME}" async=""></script>`, `<link rel="preload" as="script" fetchPriority="low" href="${RUNTIME}"/>`)
      .replace("</body>", `<script>${starter([A, RUNTIME, B])}</script></body>`);
    expect(out).toBe(rest);
  });

  it("a second run changes nothing; a page without scripts stays as it is", () => {
    expect(withScriptsAfterPaint(out)).toBe(out);
    expect(withScriptsAfterPaint("<html><body>x</body></html>")).toBe("<html><body>x</body></html>");
  });

  it("an unknown form of tag stops the build", () => {
    for (const tag of [`<script src="${A}" async="" integrity="x"></script>`, `<script src="${A}"></script>`, `<script src="https://other.example/a.js" async=""></script>`]) {
      expect(() => withScriptsAfterPaint(`<html><body>${tag}</body></html>`), tag).toThrow(/unknown form/);
    }
    expect(() => withScriptsAfterPaint(`<html><script src="${A}" async=""></script></html>`)).toThrow(/no <\/body>/);
  });

  it("an address cannot end the inline script", () => {
    expect(starter(["/_next/static/chunks/</script>.js"])).not.toContain("</script");
    expect(starter([`${A}?a=1&amp;b=2`])).toContain(`${A}?a=1&b=2`);
  });

  it("writes every page of a build, and refuses a build without one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "after-paint-"));
    try {
      mkdirSync(path.join(dir, "server/app/en"), { recursive: true });
      expect(() => scriptsAfterPaint(dir)).toThrow(/no ready page/);
      for (const f of ["en.html", "en/lab.html"]) writeFileSync(path.join(dir, "server/app", f), PAGE);
      writeFileSync(path.join(dir, "server/app/en.rsc"), PAGE);
      expect(scriptsAfterPaint(dir)).toBe(2);
      expect(readFileSync(path.join(dir, "server/app/en/lab.html"), "utf8")).toBe(out);
      expect(readFileSync(path.join(dir, "server/app/en.rsc"), "utf8")).toBe(PAGE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is the last step of `pnpm build`, which every host and every job runs", () => {
    const { scripts } = JSON.parse(readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
    expect(scripts.build).toMatch(/&& next build && node scripts\/build\/scripts-after-paint\.mjs$/);
  });
});

describe("the starter in the browser", () => {
  type Entry = { name: string; startTime: number };
  let watchers: { type: string; tell: (e: Entry[]) => void; on: boolean }[] = [];
  let types: string[], hidden: boolean;
  const added = () => [...document.head.querySelectorAll<HTMLScriptElement>("script[async][src]")].map((s) => s.getAttribute("src"));
  const report = (type: string, ...entries: Entry[]) => watchers.filter((w) => w.on && w.type === type).forEach((w) => w.tell(entries));
  const painted = () => report("paint", { name: "first-paint", startTime: 100 }, { name: "first-contentful-paint", startTime: 100 });
  const run = () => { new Function(starter([A, B]))(); };

  beforeEach(() => {
    vi.useFakeTimers();
    watchers = [];
    types = ["paint", "largest-contentful-paint"];
    hidden = false;
    document.head.innerHTML = "";
    document.body.innerHTML = '<div id="root"></div>';
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    vi.stubGlobal("PerformanceObserver", class {
      static get supportedEntryTypes() { return types; }
      mine: (typeof watchers)[number] | null = null;
      constructor(private readonly call: (l: { getEntries: () => Entry[] }, o: unknown) => void) {}
      observe({ type }: { type: string }) { this.mine = { type, on: true, tell: (e) => this.call({ getEntries: () => e }, this) }; watchers.push(this.mine); }
      disconnect() { if (this.mine) this.mine.on = false; }
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("waits for the first paint of content, then adds every file once, in order, and takes its frame away", () => {
    run();
    expect(added()).toEqual([]);
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    report("paint", { name: "first-paint", startTime: 90 });
    expect(added()).toEqual([]);
    painted();
    expect(added()).toEqual([A, B]);
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    painted();
    vi.advanceTimersByTime(START_ANYWAY_MS * 2);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(added()).toEqual([A, B]);
  });

  it("page opened without 3D: waits for the paint of that page too, but not for ever", () => {
    document.body.innerHTML = '<div data-first-view="none"></div>';
    run();
    painted();
    report("largest-contentful-paint", { name: "", startTime: 100 });
    expect(added(), "the card's own paint is not the page").toEqual([]);
    report("largest-contentful-paint", { name: "", startTime: 160 });
    expect(added()).toEqual([A, B]);

    document.head.innerHTML = "";
    run();
    painted();
    vi.advanceTimersByTime(OPENED_PAGE_MS - 1);
    expect(added()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(added()).toEqual([A, B]);
  });

  it("3D can run: starts with the first paint", () => {
    document.body.innerHTML = '<div data-first-view="server"></div>';
    run();
    painted();
    expect(added()).toEqual([A, B]);
  });

  it.each([
    ["a tab in the background", () => { hidden = true; }],
    ["a browser that reports no paint", () => { types = []; }],
    ["a browser without the observer", () => { vi.stubGlobal("PerformanceObserver", undefined); }],
    ["a frame that cannot be opened", () => { vi.spyOn(HTMLIFrameElement.prototype, "contentDocument", "get").mockReturnValue(null); }],
  ])("%s: starts at once", (_name, make) => {
    make();
    run();
    expect(added()).toEqual([A, B]);
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });

  it("nothing painted, or the tab goes to the background: starts anyway", () => {
    run();
    vi.advanceTimersByTime(START_ANYWAY_MS);
    expect(added()).toEqual([A, B]);

    document.head.innerHTML = "";
    run();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(added()).toEqual([A, B]);
  });
});
