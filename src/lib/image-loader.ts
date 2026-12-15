/**
 * WEB-180-E: custom `next/image` loader. Points an <Image> at the WebP variants that
 * scripts/build/image-variants.mjs wrote to public/_img at build time, so no `/_next/image`
 * address exists and nothing is resized at request time.
 *
 * The manifest ({ "/public/path.png": masterWidth }) is inlined by next.config.mjs as
 * YULA_IMG_VARIANTS. A source that is not in it (SVG, remote, query string, dev server before the
 * script ran) is returned unchanged.
 */

/** Must equal LADDER in scripts/build/image-variants.mjs (tests/image-variants.test.ts keeps them in step). */
export const LADDER = [64, 128, 256, 384, 640, 828, 1080, 1200, 1920] as const;

type Manifest = Record<string, number>;

function widthsFor(natural: number): number[] {
  const widths: number[] = LADDER.filter((w) => w <= natural);
  if (natural < LADDER[LADDER.length - 1] && !widths.includes(natural)) widths.push(natural);
  return widths;
}

export function createImageLoader(manifest: Manifest) {
  return ({ src, width }: { src: string; width: number; quality?: number }): string => {
    const natural = Object.prototype.hasOwnProperty.call(manifest, src) ? manifest[src] : 0;
    if (!natural) return src;
    const widths = widthsFor(natural);
    const pick = widths.find((w) => w >= width) ?? widths[widths.length - 1];
    return `/_img${src.replace(/\.[^./]+$/, "")}-${pick}w.webp`;
  };
}

function readManifest(): Manifest {
  try {
    const parsed: unknown = JSON.parse(process.env.YULA_IMG_VARIANTS || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Manifest) : {};
  } catch {
    return {};
  }
}

export default createImageLoader(readManifest());
