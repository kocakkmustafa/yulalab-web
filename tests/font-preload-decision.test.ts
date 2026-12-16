import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// WEB-008: IBM Plex Mono is not preloaded (six files delayed the mobile LCP); its late swap
// must not shift layout, so the stack carries a metric-matched local fallback face, and code
// points Plex Mono lacks (Arabic) keep the Arial face they always had.
const root = path.resolve(__dirname, "..");
const layout = readFileSync(path.join(root, "src/app/[locale]/layout.tsx"), "utf8");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");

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
    expect(range![1]).toContain("U+0000-02FF");
    // Arabic and the arrow U+2192 must stay outside, or they land in Courier New for good.
    expect(range![1]).not.toMatch(/U\+06|U\+0600|U\+2192|U\+FB5|U\+FE7/);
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
