import { DEV_PREVIEW_WIDTHS } from "@/lib/preview-webp";
import records from "./product-screens-records.json";
import released from "./product-screens-released.json";

/**
 * YL-024: the places for the REAL screens of LifeOS and Braavolabs (iPhone simulator, made-up data).
 *
 * A slot is only a place with its size and its alt text key. A picture is shown on a product page when, and
 * only when, `SCREENS_IN_RELEASE` marks it (below) and `SCREEN_RECORDS` holds a complete record for its file:
 * where it was captured, with what build, that all data is made up, who holds the rights and who confirmed the use. tests/product-screens-yl024.test.tsx
 * refuses a file under `public/projects/<slug>/iphone-*` without such a record, and a record that does not
 * match its file. A product without records or marks shows no app screens at all. The press page needs the record only.
 *
 * To fill the slots: `node scripts/screens/intake.mjs` (docs/screens-intake.md) checks the six raw captures, writes the PNGs
 * and their three WebP twins (`iphone-<id>-480w.webp`, `-828w.webp`, `-1206w.webp`) into `public/projects/<slug>/` and the
 * records into `product-screens-records.json`. Nobody types a record by hand.
 */
export const SCREEN_SIZE = { width: 1206, height: 2622 } as const;
export const SCREEN_TWIN_WIDTHS = DEV_PREVIEW_WIDTHS;
/** One screen PNG stays under this; the twins are what a phone downloads. */
export const SCREEN_MAX_PNG_BYTES = 1_800_000;

export type ScreenProduct = "lifeos" | "braavolabs";
export type ScreenAltKey =
  | "lifeosToday"
  | "lifeosFocus"
  | "lifeosHealth"
  | "braavolabsApprovals"
  | "braavolabsAudit"
  | "braavolabsBudget";

export type ScreenSlot = { id: string; slug: ScreenProduct; altKey: ScreenAltKey };

export const SCREEN_SLOTS: readonly ScreenSlot[] = [
  { id: "today", slug: "lifeos", altKey: "lifeosToday" },
  { id: "focus", slug: "lifeos", altKey: "lifeosFocus" },
  { id: "health-score", slug: "lifeos", altKey: "lifeosHealth" },
  { id: "approval-queue", slug: "braavolabs", altKey: "braavolabsApprovals" },
  { id: "activity-audit", slug: "braavolabs", altKey: "braavolabsAudit" },
  { id: "settings-budget", slug: "braavolabs", altKey: "braavolabsBudget" },
];

/** Straight in the product's folder: the header rules take `/projects/<slug>/<file>` for a file and anything deeper for a page. */
export const screenPath = (slot: ScreenSlot) => `/projects/${slot.slug}/iphone-${slot.id}.png`;

export type ScreenRecord = {
  /** Public path of the PNG, equal to `screenPath(slot)`. */
  path: string;
  /** sha256 (hex) of the PNG bytes. */
  sha256: string;
  /** Size of the PNG in bytes (the press page shows it next to the download). */
  bytes: number;
  width: number;
  height: number;
  /** How the capture was made. */
  origin: "ios-simulator" | "device";
  /** Tool and system, e.g. "Xcode Simulator, iPhone 17 Pro, iOS 26.1". */
  tool: string;
  /** Commit or build number of the app that was captured. */
  build: string;
  /** ISO date of the capture. */
  capturedAt: string;
  /** Must be exactly "made-up": every name, number and entry on the screen is invented. */
  data: "made-up";
  /** Who holds the rights to the picture. */
  rightHolder: string;
  /** Why the site may use it (own app, own capture). */
  rightBasis: string;
  /** ISO date and name of the person who confirmed the use of this picture (roadmap YL-024: usage confirmation). */
  usageConfirmedAt: string;
  usageConfirmedBy: string;
};

/** One record for each picture that is in; written by scripts/screens/intake.mjs. */
export const SCREEN_RECORDS: Readonly<Record<string, ScreenRecord>> = records as unknown as Readonly<Record<string, ScreenRecord>>;

/**
 * The mark "in the released version": somebody compared the picture with the source of the version people can install.
 * It is written by hand after that comparison (docs/screens-intake.md), never by the intake command, and it holds for exactly
 * these bytes and this version: a new capture or a new release needs a new comparison.
 */
export type ScreenRelease = {
  /** sha256 (hex) of the compared PNG, equal to the one in its record. */
  sha256: string;
  /** The released version, as the store shows it. */
  version: string;
  /** Commit of the app that was read, `<product>@<commit>`. */
  source: string;
  /** ISO date of the comparison. */
  checkedAt: string;
};

export const SCREENS_IN_RELEASE: Readonly<Record<string, ScreenRelease>> = released;

/** True only for a recorded picture whose mark belongs to the same file. */
export function inReleasedVersion(path: string): boolean {
  const record = SCREEN_RECORDS[path];
  return record !== undefined && SCREENS_IN_RELEASE[path]?.sha256 === record.sha256;
}
