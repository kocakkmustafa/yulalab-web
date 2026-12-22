/**
 * Static WebP twins of the design and development previews (WEB-016).
 *
 * The PNG originals are the evidence: tests pin their SHA-256 and they stay exactly as they are. Next to each one
 * sit three pre-generated WebP renditions (`<name>-<width>w.webp`, quality 90; the five Braavolabs boards 64, written by
 * `scripts/pictures/render.mjs`): two lanczos3 downscales and one
 * at the master's own width (no resampling), so a high-density screen is never served less resolution than the
 * PNG had. The page offers them through `<picture>`; measured on 2026-12-04, one twin is 2-36% of its PNG's bytes
 * (the 38 downscaled twins together 15%, the 19 full-width twins together 12%, all 57 together 28%) and nothing is
 * transformed at request time (no image-CDN work, no credit use). The PNG remains the `<img src>` fallback.
 *
 * The widths and the `sizes` strings follow the layout: DesignPreviewSection sits in the `max-w-6xl` product
 * page (1152 px, 24/40 px side padding, figure padding 12 px from `sm`); DevelopmentPreviewSection draws a
 * phone capture with `object-contain` inside a 680 px-high box, so the visible picture is at most 313 px wide.
 * tests/preview-webp-twins.test.ts keeps files, dimensions and these tables in step.
 */

/** Design previews (11 PNG): one entry per product with previews. */
export const DESIGN_PREVIEW_WIDTHS: Readonly<Record<string, readonly number[]>> = {
  // The last width of every list is the master PNG's own width (1170 / 1500 px).
  lifeos: [750, 1080, 1170],
  braavolabs: [828, 1200, 1500],
};

export const DESIGN_PREVIEW_SIZES: Readonly<Record<string, string>> = {
  // Two columns from `sm` (640 px); the container stops growing at 1152 px.
  lifeos: "(min-width: 1152px) 504px, (min-width: 640px) calc((100vw - 64px) / 2), 100vw",
  // One column; container padding plus figure padding.
  braavolabs: "(min-width: 1152px) 1048px, (min-width: 1024px) calc(100vw - 104px), (min-width: 640px) calc(100vw - 72px), 100vw",
};

/** Dated development previews (8 PNG, 1206 × 2622 phone captures); 1206 is the master's own width. */
export const DEV_PREVIEW_WIDTHS: readonly number[] = [480, 828, 1206];

/** 680 px box height x (1206 / 2622) = 312.8 px of visible picture. */
export const DEV_PREVIEW_SIZES = "313px";

/** `/projects/x/name.png` → `/projects/x/name-<width>w.webp`. */
export function previewWebpPath(pngPath: string, width: number): string {
  return pngPath.replace(/\.png$/, `-${width}w.webp`);
}

/** `srcset` value for one PNG preview and the widths of its twins. */
export function previewWebpSrcSet(pngPath: string, widths: readonly number[]): string {
  return widths.map((width) => `${previewWebpPath(pngPath, width)} ${width}w`).join(", ");
}
