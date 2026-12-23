import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  composite, contrast, MIN_RATIO, parseBlocks, readGlobalsCss, TEXT_TOKENS, toRgb, toRgba, type Rgb, type Rgba,
} from "../scripts/contrast-audit";

// YL-043: the ground of the pages carries plus marks and a fine grid, fixed to the window, so every text comes to stand
// over them at some scroll position. brand-tokens.test.ts measures the plain grounds; here the text stands on a mark that
// lies on a grid line, at the brightest place of the glow. A mark counts with its whole strength: on a screen with two or
// more pixels per CSS pixel it fills whole pixels (with one it is spread over two and half as strong).

const css = readGlobalsCss();
const blocks = parseBlocks(css);
const strokes = (from: string) => {
  const marks = [...from.matchAll(/stroke='%23([0-9a-f]{3,6})' stroke-opacity='([\d.]+)'/g)];
  return marks.map(([, hex, alpha]): Rgba => [...toRgb(`#${hex!.length === 3 ? [...hex!].map((c) => c + c).join("") : hex}`), Number(alpha)]);
};
const only = <T>(list: T[], what: string): T => {
  if (list.length !== 1) throw new Error(`${what}: ${list.length} found, one expected`);
  return list[0]!;
};
const line = (from: string) => only([...from.matchAll(/linear-gradient\(90deg, (rgba\([^)]+\)) 1px/g)], "grid line")[1]!;
const glow = (from: string) => toRgb(only([...from.matchAll(/at [\d.]+% [\d.]+%, rgb\((\d+ \d+ \d+) \/ 1\) 0,/g)], "glow")[1]!);

const start = css.indexOf("--yula-plus-img:");
const [desk, phone] = css.slice(css.indexOf(':root[data-theme="dark"]:not(:has', start)).split("@media (max-width: 767px)");
const own = (name: string) => only(strokes(only([...css.slice(start).matchAll(new RegExp(`--${name}: url\\("([^"]+)"\\)`, "g"))], name)[1]!), name);
const glass = {
  light: [...toRgb(blocks.light["page-rgb"]!), Number(only([...css.matchAll(/^\.glass \{\s+background: rgb\(var\(--yula-page-rgb\) \/ ([\d.]+)\);/gm)], "light glass")[1])] as Rgba,
  dark: toRgba(only([...css.matchAll(/:root\[data-theme="dark"\] \.glass \{ background: rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\); \}/g)], "glass").slice(1).join(",").replace(/^(.*)$/, "rgba($1)")),
};

type Ground = { theme: "dark" | "light"; base: Rgb; grid: Rgba; mark: Rgba; cards: Record<string, Rgba | null> };
const layers = (theme: "dark" | "light") => ({
  "bare ground": null,
  surface: toRgba(blocks[theme].surface!),
  "surface-raised": toRgba(blocks[theme]["surface-raised"]!),
  "surface-inset": toRgba(blocks[theme]["surface-inset"]!),
});
const themeMark = (theme: "dark" | "light") => only(strokes(blocks[theme]["grid-image"]!), `${theme} grid-image`);
const GROUNDS: Record<string, Ground> = {
  "dark, desktop": { theme: "dark", base: glow(desk!), grid: toRgba(line(desk!)), mark: own("yula-plus-img"), cards: { ...layers("dark"), glass: glass.dark } },
  "dark, phone": { theme: "dark", base: glow(phone!.slice(0, 1200)), grid: toRgba(line(phone!.slice(0, 1200))), mark: own("yula-plus-img-mobile"), cards: { ...layers("dark"), glass: glass.dark } },
  // Without the theme script the token ground is used, without a glow.
  "dark, tokens": { theme: "dark", base: toRgb(blocks.dark["page-bg"]!), grid: toRgba(blocks.dark["grid-line"]!), mark: themeMark("dark"), cards: layers("dark") },
  light: { theme: "light", base: toRgb(blocks.light["page-bg"]!), grid: toRgba(blocks.light["grid-line"]!), mark: themeMark("light"), cards: { ...layers("light"), glass: glass.light } },
};

describe("text over the marks of the page ground", () => {
  it.each(Object.entries(GROUNDS))("%s: every text grey reaches 4.5:1, on the ground and on each card", (_name, { theme, base, grid, mark, cards }) => {
    const weak: string[] = [];
    for (const [card, wash] of Object.entries(cards)) {
      const marked = composite(composite(base, grid), mark);
      const ground = wash ? composite(marked, wash) : marked;
      for (const token of TEXT_TOKENS) {
        const ratio = contrast(toRgb(blocks[theme][token]!), ground);
        if (ratio < MIN_RATIO) weak.push(`${token} on ${card}: ${ratio.toFixed(2)} (${ground.join(" ")})`);
      }
    }
    expect(weak).toEqual([]);
  });

  // globals.css "fare etkileşimleri": a link or button under the mouse fades as a whole, its text with it.
  const hover = Number(only([...css.matchAll(/\.skip-link\):hover \{\s+opacity: ([\d.]+);/g)], "fade under the mouse")[1]);
  it.each(Object.entries(GROUNDS))("%s: a text still reaches 4.5:1 while the mouse is on it", (_name, { theme, base, grid, mark, cards }) => {
    const weak: string[] = [];
    for (const [card, wash] of Object.entries(cards)) {
      const marked = composite(composite(base, grid), mark);
      const ground = wash ? composite(marked, wash) : marked;
      for (const token of TEXT_TOKENS) {
        const ratio = contrast(composite(ground, [...toRgb(blocks[theme][token]!), hover]), ground);
        if (ratio < MIN_RATIO) weak.push(`${token} on ${card}: ${ratio.toFixed(2)}`);
      }
    }
    expect(weak).toEqual([]);
  });

  it.each(["DesignPreviewSection", "DevelopmentPreviewSection"])("the caption of a picture in its dark box: %s", (name) => {
    const source = readFileSync(`src/components/projects/${name}.tsx`, "utf8");
    const box = [0, 0, 0, Number(only([...source.matchAll(/<figure [^>]*bg-black\/(\d+)/g)], "box")[1]) / 100] as Rgba;
    const token = only([...source.matchAll(/<figcaption className="[^"]*text-(ink-\d+)/g)], "caption")[1]!;
    const weak = Object.entries(GROUNDS).map(([ground, { theme, base, grid, mark }]) =>
      [ground, contrast(toRgb(blocks[theme][token]!), composite(composite(composite(base, grid), mark), box))] as const);
    expect(weak.filter(([, ratio]) => ratio < MIN_RATIO)).toEqual([]);
  });

  it.each(Object.entries(GROUNDS))("%s: the marks are still drawn, at least as strong as the grid", (_name, { grid, mark }) => {
    expect(mark[3]).toBeGreaterThanOrEqual(grid[3]);
  });
});
