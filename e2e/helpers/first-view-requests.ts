import { expect, test, type Page } from "@playwright/test";
import { PHONE } from "./first-view";

// YL-041b: what is requested before the first paint. The browser's own timeline decides: a request counts as
// "before the paint" when it STARTED before the first contentful paint of the page. That is the first paint of any
// content, not proof that the title is the painted element (that is checked in first-view-suite.ts and
// experience-first-view.spec.ts). It is the earliest cut, so the strictest one.

type Entry = { url: string; kind: string; startTime: number; encoded: number; transfer: number };
type Probe = { fcp: number | null; lcp: number | null; loaded: number; started: number[]; entries: Entry[] };

/** Code and data that must not be requested before the title is painted. */
export const THREE_MARKERS = ["WebGLRenderer"];
// framer-motion's animation features; this string is in domAnimation only.
// The prop-name list in the core chunk also has "whileInView"; only the feature code calls setActive on it.
export const MOTION_FEATURE_MARKERS = ['setActive("whileInView"'];
// Also the showcase textures three.js loads from the product folders (useShowcaseTextures.ts).
export const TEXTURE_URL = /\/projects\/[^/]+\/preview-native-|\/experience\/[^?]*\.(bin|webp|png|jpe?g|avif|ktx2|basis|glb|gltf|hdr|exr)(\?|$)|stella-dawn|values-band|yula-wordmark-sdf/;

async function probe(page: Page, path: string): Promise<Probe> {
  await page.addInitScript(() => {
    const w = window as unknown as { __fv: { fcp: number | null; lcp: number | null; started: number[] } };
    w.__fv = { fcp: null, lcp: null, started: [] };
    // When each script file of the build gets its tag; no file runs before that. A tag in the HTML counts when it is read.
    new MutationObserver((list) => {
      for (const { addedNodes } of list) for (const node of addedNodes) {
        if (node instanceof HTMLScriptElement && node.src.includes("/_next/static/") && !node.noModule) w.__fv.started.push(performance.now());
      }
    }).observe(document, { childList: true, subtree: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name === "first-contentful-paint") w.__fv.fcp = e.startTime;
    }).observe({ type: "paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__fv.lcp = e.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  await page.goto(path, { waitUntil: "load" });
  // Let the page settle past its own deferred work; the entries are read as a timeline, not as a moment.
  await page.waitForTimeout(6_000);
  return page.evaluate(() => {
    const w = window as unknown as { __fv: { fcp: number | null; lcp: number | null; started: number[] } };
    const kindOf = (r: PerformanceResourceTiming) => {
      if (/\.woff2?(\?|$)/.test(r.name)) return "font";
      if (/\.css(\?|$)/.test(r.name) || r.initiatorType === "css") return /\.woff2?/.test(r.name) ? "font" : "style";
      if (/\.js(\?|$)/.test(r.name) || r.initiatorType === "script") return "script";
      return r.initiatorType || "other";
    };
    const entries = performance.getEntriesByType("resource").map((r) => {
      const t = r as PerformanceResourceTiming;
      return { url: t.name, kind: kindOf(t), startTime: t.startTime, encoded: t.encodedBodySize, transfer: t.transferSize };
    });
    const [nav] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    return { fcp: w.__fv.fcp, lcp: w.__fv.lcp, loaded: nav.loadEventStart, started: w.__fv.started, entries };
  });
}

function table(entries: Entry[]) {
  const rows = entries.map((e) => `${e.kind.padEnd(7)} ${String(Math.round(e.encoded)).padStart(8)} B  @${Math.round(e.startTime)} ms  ${new URL(e.url).pathname}`);
  const sum = (k: string) => entries.filter((e) => e.kind === k).reduce((n, e) => n + e.encoded, 0);
  return [...rows, `total script ${sum("script")} B, style ${sum("style")} B, font ${sum("font")} B`].join("\n");
}

export function defineFirstViewRequests(mode: "3D off" | "3D on") {
  test.describe(`requests before the first paint, ${mode}`, () => {
    test.use({ viewport: PHONE, hasTouch: true });

    for (const [name, path] of [["tr", "/"], ["en", "/en"]] as const) {
      test(`${name}: listed, and no 3D code, texture or animation-feature chunk before the paint`, async ({ page }) => {
        const { fcp, lcp, loaded, started, entries } = await probe(page, path);
        expect(fcp, "first contentful paint was observed").not.toBeNull();
        const painted = Math.min(fcp!, lcp ?? fcp!);
        const before = entries.filter((e) => e.startTime < painted);
        const after = entries.filter((e) => e.startTime >= painted);
        const report = `${mode} ${path}: first paint at ${Math.round(painted)} ms (FCP ${Math.round(fcp!)}, LCP ${lcp === null ? "n/a" : Math.round(lcp)})\nBEFORE the paint:\n${table(before)}\nAFTER the paint:\n${table(after)}`;
        console.log(report);
        await test.info().attach("requests-before-paint.txt", { body: report, contentType: "text/plain" });

        expect(before.length, "some request started before the paint (the document's own CSS/JS/fonts)").toBeGreaterThan(0);
        expect(before.filter((e) => TEXTURE_URL.test(e.url)).map((e) => e.url), "textures before the paint").toEqual([]);
        const offenders: string[] = [];
        for (const e of before.filter((e) => e.kind === "script")) {
          const body = await (await page.request.get(e.url)).text();
          const hit = [...THREE_MARKERS, ...MOTION_FEATURE_MARKERS].find((m) => body.includes(m));
          if (hit) offenders.push(`${new URL(e.url).pathname} contains ${hit}`);
        }
        expect(offenders, "3D renderer or animation-feature code requested before the paint").toEqual([]);

        // YL-041 (scripts/build/scripts-after-paint.mjs): the files are asked for early, run after the paint, and `load` waits for them.
        expect(started.length, "script files get their tags").toBeGreaterThan(3);
        expect(started.filter((at) => at < fcp!), "scripts before the first paint").toEqual([]);
        expect(loaded, "load comes after the scripts were added").toBeGreaterThan(started[0]);
        expect(before.filter((e) => e.kind === "script").length, "script files are asked for before the paint").toBeGreaterThan(3);

        // YL-041: no page has the animation library any more, so its features are not asked for at any time.
        expect(loaded, "the page has loaded").toBeGreaterThan(0);
        const features: Entry[] = [];
        for (const e of entries.filter((e) => e.kind === "script")) {
          const body = await (await page.request.get(e.url)).text();
          if (MOTION_FEATURE_MARKERS.some((m) => body.includes(m))) features.push(e);
        }
        expect(entries.filter((e) => e.kind === "script").length, "scripts were read").toBeGreaterThan(3);
        expect(features.map((e) => new URL(e.url).pathname), "animation features").toEqual([]);

        // Every script the page has asked for in the end, not only the ones in its HTML: 176.6 KB (opening off) and 214.0 KB
        // (on) on 2026-12-17, 194.5 and 236.2 in the speed run of 2026-12-23. Never above the older of the two again.
        const all = entries.filter((e) => e.kind === "script").reduce((sum, e) => sum + e.encoded, 0);
        const limit = mode === "3D off" ? 180_000 : 219_000;
        console.log(`${mode} ${path}: all scripts ${all} / ${limit} B`);
        expect(all, "all scripts, before and after the first view").toBeLessThanOrEqual(limit);

        // The mono typeface (the only files next/font serves) is asked for after the first paint, and it is asked for.
        const mono = entries.filter((e) => e.kind === "font" && e.url.includes("/_next/static/media/"));
        expect(mono.length, "the mono typeface is asked for").toBeGreaterThan(0);
        expect(mono.filter((e) => e.startTime < fcp!).map((e) => new URL(e.url).pathname), "mono typeface before the paint").toEqual([]);
      });
    }
  });
}
