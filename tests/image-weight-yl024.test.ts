import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * YL-024 (compression and size of the pictures that exist): a person never downloads a multi-megabyte PNG
 * where a WebP twin can be served. Each committed twin is a real WebP of the width its name says, far smaller
 * than its original; an original over 300 KB that a page shows through `<picture>` has all its twins; and
 * no original grows past the ceiling unnoticed.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const PROJECTS = path.join(ROOT, "public/projects");
const requireNext = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
const sharp = requireNext("sharp") as (f: string) => { metadata(): Promise<{ format?: string; width?: number }> };

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const all = files(PROJECTS);
const size = (f: string) => statSync(f).size;
const TWIN = /^(.*)-(\d+)w\.webp$/;
const twins = all.filter((f) => TWIN.test(path.basename(f)));
const KB = 1024;

describe("committed WebP twins", () => {
  it("exist (the check is not vacuous)", () => {
    expect(twins.length).toBeGreaterThanOrEqual(20);
  });

  it.each(twins.map((f) => [path.relative(ROOT, f), f]))("%s is a WebP of the width in its name, and light", async (_name, f) => {
    const [, base, width] = TWIN.exec(path.basename(f))!;
    const meta = await sharp(f).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(Number(width));
    expect(size(f), "a served twin stays under 200 KB").toBeLessThanOrEqual(200 * KB);
    const original = path.join(path.dirname(f), `${base}.png`);
    expect(existsSync(original), `original ${base}.png`).toBe(true);
    expect(size(f), "twin is at most 40% of the original").toBeLessThanOrEqual(size(original) * 0.4);
  });
});

describe("originals", () => {
  const rasters = all.filter((f) => /\.(png|jpe?g)$/i.test(f));
  it("none is over 1.8 MB", () => {
    for (const f of rasters) expect(size(f), path.relative(ROOT, f)).toBeLessThanOrEqual(1800 * KB);
  });
  it("every product screen over 300 KB (design and development previews) has twins at 3 or more widths", () => {
    const screens = rasters.filter((f) => /(design-preview|design-board|preview-native|preview-written|preview-onboarding)/.test(path.basename(f)) && size(f) > 300 * KB);
    expect(screens.length).toBeGreaterThan(5);
    for (const f of screens) {
      const base = f.replace(/\.(png|jpe?g)$/i, "");
      const found = twins.filter((t) => t.startsWith(`${base}-`));
      expect(found.length, path.relative(ROOT, f)).toBeGreaterThanOrEqual(3);
    }
  });
  it("a new original over 800 KB is noticed: only the known app icons and captures are that heavy", () => {
    const known = new Set([
      "brand/yulalab-banner.png",
      ...["choreia", "gravita", "jablab", "lissom", "lifeos", "braavolabs", "ostinato", "burunfarki"].map((s) => `projects/${s}/icon.png`),
      "brand/press/ostinato-icon.png", // byte copy of projects/ostinato/icon.png, a download of the press page (YL-108)
      "projects/choreia/preview-native-20261016.png",
      "projects/ostinato/preview-native-20261016.png",
      "projects/ostinato/preview-written-lesson-20261016.png",
      "projects/gravita/preview-native-20261016.png",
      "projects/lissom/preview-native-20261016.png",
      "projects/lifeos/design-preview-01-onboarding.png",
      "projects/lifeos/design-preview-02-today.png",
    ]);
    const heavy = files(path.join(ROOT, "public")).filter((f) => /\.(png|jpe?g)$/i.test(f) && size(f) > 800 * KB);
    for (const f of heavy) {
      const rel = path.relative(path.join(ROOT, "public"), f);
      if (/^projects\/(lifeos|braavolabs)\/iphone-[a-z-]+\.png$/.test(rel)) continue; // app screens: own limit (SCREEN_MAX_PNG_BYTES) checked by the screens test
      expect(known.has(rel), `${path.relative(ROOT, f)} is new and heavy`).toBe(true);
    }
  });
});
