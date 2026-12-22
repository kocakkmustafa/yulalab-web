// YL-108: the files on the press page. Only files whose origin is recorded (docs/product-visual-provenance.md, YL-082).
// Each press file is a byte copy of `original` (a file the site already carries); tests/press-page.test.ts proves the copy,
// the size, the pixel size and that every capture is a recorded development capture.
// Names, state, version and dates of products are NOT written here: they come from src/data/public-registry.ts.
export type PressOrigin = "mark" | "icon" | "logo" | "capture";

export type PressFile = {
  /** File name under public/press. */
  file: string;
  /** Registry slug, or null for the Yula Lab mark. */
  product: string | null;
  origin: PressOrigin;
  format: "PNG" | "SVG";
  /** Bytes; tests compare with the real file. */
  bytes: number;
  /** Pixels; null for a vector. */
  width: number | null;
  height: number | null;
  /** The site file this is a byte copy of (path under public/). */
  original: string;
};

export const PRESS_FILES: readonly PressFile[] = [
  { file: "yula-lab-mark.svg", product: null, origin: "mark", format: "SVG", bytes: 309, width: null, height: null, original: "/icon.svg" },
  { file: "lifeos-icon.png", product: "lifeos", origin: "icon", format: "PNG", bytes: 655570, width: 1024, height: 1024, original: "/projects/lifeos/icon.png" },
  { file: "lifeos-screen-onboarding-20261016.png", product: "lifeos", origin: "capture", format: "PNG", bytes: 309354, width: 1206, height: 2622, original: "/projects/lifeos/preview-onboarding-20261016.png" },
  { file: "braavolabs-icon.png", product: "braavolabs", origin: "icon", format: "PNG", bytes: 649233, width: 1024, height: 1024, original: "/projects/braavolabs/icon.png" },
  { file: "braavolabs-logo.png", product: "braavolabs", origin: "logo", format: "PNG", bytes: 87659, width: 256, height: 256, original: "/projects/braavolabs/logo.png" },
  { file: "ostinato-icon.png", product: "ostinato", origin: "icon", format: "PNG", bytes: 873077, width: 1024, height: 1024, original: "/projects/ostinato/icon.png" },
  { file: "ostinato-screen-home-20261016.png", product: "ostinato", origin: "capture", format: "PNG", bytes: 1612397, width: 1206, height: 2622, original: "/projects/ostinato/preview-native-20261016.png" },
  { file: "ostinato-screen-lesson-20261016.png", product: "ostinato", origin: "capture", format: "PNG", bytes: 1296745, width: 1206, height: 2622, original: "/projects/ostinato/preview-written-lesson-20261016.png" },
];

/**
 * The page is reachable only while this switch is "1". It is OFF. With it off the address is a real 404 and
 * nothing links to it (no navigation, sitemap or footer entry).
 */
export function pressPageEnabled(value = process.env.NEXT_PUBLIC_PRESS_PAGE_ENABLED): boolean {
  return value === "1";
}

/**
 * The rules of use. Not approved: the wording waits for the founder's word, so the page says only that the rules
 * are being confirmed and that one asks first. When the wording is approved it is added here, in 14 languages,
 * and this flag changes in the same commit.
 */
export const PRESS_USE_RULES_APPROVED = false;
