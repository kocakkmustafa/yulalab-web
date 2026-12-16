import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// WEB-008: IBM Plex Mono is not preloaded (six files delayed the mobile LCP); its late swap
// must not shift layout, so the stack carries a metric-matched local fallback face, and code
// points Plex Mono lacks (Arabic) keep the Arial face they always had.
const root = path.resolve(__dirname, "..");
const layout = readFileSync(path.join(root, "src/app/[locale]/layout.tsx"), "utf8");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");

// Expected unicode-range of "Yula Mono Fallback": the code points that the twelve emitted
// IBM Plex Mono woff2 subset files really contain (cmap tables, restricted to each file's own
// unicode-range), 836 in total. It must be recomputed whenever the font package / its subsets
// change (read the built CSS and the woff2 files in .next/static/media).
const PLEX_MONO_CODE_POINTS = 836;
const PLEX_MONO_RANGE =
  "U+0000, U+000D, U+0020-007E, U+00A0-017F, U+018F, U+0192, U+01A0-01A1, U+01AF-01B0, U+01CD-01DC, U+01FA-01FF, U+0218-021B, U+0237, U+0259, U+02BB-02BC, U+02C6-02C7, U+02DA, U+02DC-02DD, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0400-045F, U+0472-0473, U+0490-049D, U+04A0-04A5, U+04AA-04AB, U+04AE-04B3, U+04B6-04BB, U+04C0-04C2, U+04CF-04D9, U+04DC-04DF, U+04E2-04E9, U+04EE-04F5, U+04F8-04F9, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+2013-2014, U+2018-201A, U+201C-201E, U+2020, U+2022, U+2026, U+2032-2033, U+2039-203A, U+2044, U+20A1, U+20A4, U+20A6, U+20A8-20AE, U+20B1-20B2, U+20B4-20B5, U+20B8-20BA, U+20BD, U+20BF, U+2113, U+2116, U+2122, U+2191, U+2193, U+2212, U+2215, U+2500-259F";
const ARABIC_BLOCKS: Array<[number, number]> = [
  [0x0590, 0x08ff],
  [0xfb1d, 0xfdff],
  [0xfe70, 0xfefe],
];

const parseRange = (text: string) => {
  const set = new Set<number>();
  for (const part of text.split(",")) {
    const m = part.trim().match(/^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/);
    expect(m, `bad unicode-range token "${part.trim()}"`).not.toBeNull();
    const lo = parseInt(m![1], 16);
    const hi = m![2] ? parseInt(m![2], 16) : lo;
    for (let c = lo; c <= hi; c++) set.add(c);
  }
  return set;
};
const formatRange = (set: Set<number>) => {
  const runs: Array<[number, number]> = [];
  for (const c of [...set].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && last[1] === c - 1) last[1] = c;
    else runs.push([c, c]);
  }
  const hex = (n: number) => `U+${n.toString(16).toUpperCase().padStart(4, "0")}`;
  return runs.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b).slice(2)}`)).join(", ");
};

// Comments are removed first so that a comment can never satisfy an assertion.
const stripJs = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const stripCss = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");

const block = (name: string) => {
  const start = layout.indexOf(`const ${name} = `);
  expect(start).toBeGreaterThan(-1);
  return stripJs(layout.slice(start, layout.indexOf("});", start)));
};

// The body of one @font-face, cut at its own closing brace.
const face = (family: string) => {
  const stripped = stripCss(css);
  const start = stripped.indexOf(`font-family: "${family}"`);
  expect(start).toBeGreaterThan(-1);
  const open = stripped.lastIndexOf("@font-face", start);
  expect(open).toBeGreaterThan(-1);
  expect(stripped.slice(open, start)).toMatch(/^@font-face\s*\{\s*$/);
  return stripped.slice(start, stripped.indexOf("}", start));
};

describe("font preload decision (WEB-008)", () => {
  it("Hanken Grotesk keeps its preload; IBM Plex Mono does not preload", () => {
    expect(block("hanken")).not.toMatch(/preload:\s*false/);
    expect(block("plexMono")).toMatch(/^\s*preload:\s*false,\s*$/m);
    expect(block("plexMono")).not.toMatch(/preload:\s*true/);
    // WEB-008 round 4: `subsets` picks only the PRELOADED Hanken files; no locale is Vietnamese.
    expect(block("hanken")).toMatch(/^\s*subsets:\s*\["latin",\s*"latin-ext"\],\s*$/m);
  });

  it("the mono stack is exactly the two Yula faces, then the generic fonts, with the generated fallback off", () => {
    const plex = block("plexMono");
    expect(plex).toMatch(/^\s*adjustFontFallback:\s*false,\s*$/m);
    expect(plex).toMatch(
      /^\s*fallback:\s*\[\s*"Yula Mono Fallback",\s*"Yula Mono Glyph Fallback",\s*"ui-monospace",\s*"monospace"\s*\],\s*$/m,
    );
  });

  it("Yula Mono Fallback is a Courier-based face matched to Plex Mono and limited to Plex Mono's code points", () => {
    const f = face("Yula Mono Fallback");
    expect(f).toMatch(/src:\s*local\("Courier New"\)/);
    expect(f).not.toContain('local("Arial")');
    expect(f).toMatch(/size-adjust:\s*99\.98%;/);
    expect(f).toMatch(/ascent-override:\s*102\.52%;/);
    expect(f).toMatch(/descent-override:\s*27\.51%;/);
    expect(f).toMatch(/line-gap-override:\s*0%;/);
    const range = f.match(/unicode-range:\s*([^;]+);/);
    expect(range).not.toBeNull();
    const points = parseRange(range![1]);
    // Arabic (and its presentation forms) and the arrow U+2192 must stay outside, or they land in
    // Courier New for good.
    for (const [lo, hi] of ARABIC_BLOCKS) {
      const hit = [...points].filter((c) => c >= lo && c <= hi);
      expect(hit, `unicode-range intersects U+${lo.toString(16)}-${hi.toString(16)}`).toEqual([]);
    }
    expect(points.has(0x2192)).toBe(false);
    // The exact list: restoring a rare code point (Plex Mono has no glyph, Courier New does) is red.
    expect(points.size).toBe(PLEX_MONO_CODE_POINTS);
    expect(formatRange(points)).toBe(PLEX_MONO_RANGE);
  });

  it("Yula Mono Glyph Fallback is the Arial face Next used to generate", () => {
    const f = face("Yula Mono Glyph Fallback");
    expect(f).toMatch(/src:\s*local\("Arial"\);/);
    expect(f).toMatch(/size-adjust:\s*134\.59%;/);
    expect(f).toMatch(/ascent-override:\s*76\.16%;/);
    expect(f).toMatch(/descent-override:\s*20\.43%;/);
    expect(f).toMatch(/line-gap-override:\s*0%;/);
    expect(f).not.toContain("unicode-range");
  });
});
