// @vitest-environment jsdom
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DesignPreviewSection } from "@/components/projects/DesignPreviewSection";
import { DevelopmentPreviewSection } from "@/components/projects/DevelopmentPreviewSection";
import { designPreviews, developmentPreviews } from "@/data/product-presentations";
import {
  DESIGN_PREVIEW_SIZES,
  DESIGN_PREVIEW_WIDTHS,
  DEV_PREVIEW_SIZES,
  DEV_PREVIEW_WIDTHS,
  previewWebpPath,
  previewWebpSrcSet,
} from "@/lib/preview-webp";

afterEach(cleanup);

const root = join(__dirname, "..");
const file = (publicPath: string) => join(root, "public", publicPath);

function pngSize(publicPath: string) {
  const bytes = readFileSync(file(publicPath));
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Canvas size of a WebP file (lossy VP8, lossless VP8L or extended VP8X). */
function webpSize(publicPath: string) {
  const b = readFileSync(file(publicPath));
  expect(b.subarray(0, 4).toString("latin1"), publicPath).toBe("RIFF");
  expect(b.subarray(8, 12).toString("latin1"), publicPath).toBe("WEBP");
  const kind = b.subarray(12, 16).toString("latin1");
  if (kind === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind === "VP8X") return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  if (kind === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  throw new Error(`${publicPath}: unknown WebP chunk ${kind}`);
}

const designList = Object.entries(designPreviews).flatMap(([slug, list]) => list.map((p) => ({ slug, path: p.path, widths: DESIGN_PREVIEW_WIDTHS[slug] })));
const devList = Object.values(developmentPreviews).flatMap((list) => (list ?? []).map((p) => ({ path: p.path, widths: DEV_PREVIEW_WIDTHS })));
// The widest twin of every list is the master's own width ("full"); the others are downscales.
const twins = [...designList, ...devList].flatMap(({ path, widths }) =>
  widths.map((width) => ({ png: path, width, webp: previewWebpPath(path, width), full: width === Math.max(...widths) })),
);
const downscaled = twins.filter((t) => !t.full);
const fullWidth = twins.filter((t) => t.full);

describe("static WebP twins of the design and development previews (WEB-016)", () => {
  it("every design product has a width list and a sizes string", () => {
    for (const slug of Object.keys(designPreviews)) {
      expect(DESIGN_PREVIEW_WIDTHS[slug], slug).toBeDefined();
      expect(DESIGN_PREVIEW_SIZES[slug], slug).toBeTruthy();
    }
    expect(DEV_PREVIEW_SIZES).toMatch(/px$/);
  });

  it("covers 11 design previews and 4 development previews with three twins each (two downscales, one full width)", () => {
    expect(designList).toHaveLength(11);
    expect(devList).toHaveLength(4);
    expect(twins).toHaveLength(45);
    expect(downscaled).toHaveLength(30);
    expect(fullWidth).toHaveLength(15);
  });

  // The captures of three products stand on no page now; their files stay with their PNG.
  it.each([
    ...["gravita", "lissom", "jablab", "ostinato", "choreia"].map((slug) => `/projects/${slug}/preview-native-20261016-1206w.webp`),
    "/projects/lifeos/preview-onboarding-20261016-1206w.webp",
  ])("%s is as large as its PNG", (webp) => {
    expect(webpSize(webp)).toEqual(pngSize(webp.replace(/-1206w\.webp$/, ".png")));
  });

  it.each(twins)("$webp exists, is WebP, and keeps the PNG's aspect ratio at $width px", ({ png, width, webp, full }) => {
    expect(existsSync(file(png)), `${png} master stays`).toBe(true);
    expect(existsSync(file(webp)), webp).toBe(true);
    const source = pngSize(png);
    const size = webpSize(webp);
    expect(size.width).toBe(width);
    expect(Math.abs(size.height - Math.round((width * source.height) / source.width))).toBeLessThanOrEqual(1);
    if (full) {
      // No density is lost against the PNG: the widest twin has the master's own pixel size.
      expect(width).toBe(source.width);
      expect(size.height).toBe(source.height);
    } else {
      expect(width).toBeLessThan(source.width);
    }
  });

  it("the downscaled twins are a fraction of the PNG masters' bytes", () => {
    const masters = [...new Set(downscaled.map((t) => t.png))];
    const pngBytes = masters.reduce((sum, p) => sum + statSync(file(p)).size, 0);
    const webpBytes = downscaled.reduce((sum, t) => sum + statSync(file(t.webp)).size, 0);
    expect(webpBytes).toBeLessThan(pngBytes * 0.25);
  });

  it("each full-width twin is smaller than its PNG master, and together a fraction of the masters", () => {
    const masters = [...new Set(fullWidth.map((t) => t.png))];
    const pngBytes = masters.reduce((sum, p) => sum + statSync(file(p)).size, 0);
    const webpBytes = fullWidth.reduce((sum, t) => sum + statSync(file(t.webp)).size, 0);
    for (const t of fullWidth) expect(statSync(file(t.webp)).size, t.webp).toBeLessThan(statSync(file(t.png)).size);
    expect(webpBytes).toBeLessThan(pngBytes * 0.25);
  });

  it("previewWebpSrcSet lists every twin with its width descriptor", () => {
    expect(previewWebpSrcSet("/projects/x/a.png", [100, 200])).toBe("/projects/x/a-100w.webp 100w, /projects/x/a-200w.webp 200w");
  });
});

describe("components offer the twins first and keep the PNG as the img fallback", () => {
  it.each(Object.keys(designPreviews))("DesignPreviewSection %s", (slug) => {
    const { container } = render(createElement(DesignPreviewSection, { slug, locale: "en" }));
    const figures = container.querySelectorAll("figure");
    expect(figures).toHaveLength(designPreviews[slug].length);
    designPreviews[slug].forEach((preview, index) => {
      const picture = figures[index].querySelector("picture");
      const source = picture?.querySelector("source");
      const img = picture?.querySelector("img");
      expect(source?.getAttribute("type")).toBe("image/webp");
      expect(source?.getAttribute("srcset")).toBe(previewWebpSrcSet(preview.path, DESIGN_PREVIEW_WIDTHS[slug]));
      expect(source?.getAttribute("sizes")).toBe(DESIGN_PREVIEW_SIZES[slug]);
      expect(img?.getAttribute("src")).toBe(preview.path);
      expect(img?.getAttribute("loading")).toBe("lazy");
    });
  });

  it.each(Object.keys(developmentPreviews))("DevelopmentPreviewSection %s", (slug) => {
    const { container } = render(createElement(DevelopmentPreviewSection, { slug, locale: "en" }));
    const list = developmentPreviews[slug] ?? [];
    const figures = container.querySelectorAll("figure");
    expect(figures).toHaveLength(list.length);
    list.forEach((preview, index) => {
      const picture = figures[index].querySelector("picture");
      const source = picture?.querySelector("source");
      expect(source?.getAttribute("type")).toBe("image/webp");
      expect(source?.getAttribute("srcset")).toBe(previewWebpSrcSet(preview.path, DEV_PREVIEW_WIDTHS));
      expect(source?.getAttribute("sizes")).toBe(DEV_PREVIEW_SIZES);
      expect(picture?.querySelector("img")?.getAttribute("src")).toBe(preview.path);
    });
  });
});
