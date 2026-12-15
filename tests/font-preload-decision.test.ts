import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// WEB-008: IBM Plex Mono is not preloaded (six files delayed the mobile LCP); its late swap
// must not shift layout, so the stack carries a metric-matched local fallback face.
const root = path.resolve(__dirname, "..");
const layout = readFileSync(path.join(root, "src/app/[locale]/layout.tsx"), "utf8");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");

const block = (name: string) => {
  const start = layout.indexOf(`const ${name} = `);
  expect(start).toBeGreaterThan(-1);
  return layout.slice(start, layout.indexOf("});", start));
};

describe("font preload decision (WEB-008)", () => {
  it("Hanken Grotesk keeps its preload; IBM Plex Mono does not preload", () => {
    expect(block("hanken")).not.toContain("preload: false");
    expect(block("plexMono")).toContain("preload: false");
  });

  it("the mono stack uses the size-matched fallback face defined in globals.css", () => {
    expect(block("plexMono")).toContain('"Yula Mono Fallback"');
    const face = css.slice(css.indexOf('font-family: "Yula Mono Fallback"'));
    expect(face).toContain("size-adjust: 100%");
    expect(face).toContain("ascent-override: 102.5%");
    expect(face).toContain("descent-override: 27.5%");
  });
});
