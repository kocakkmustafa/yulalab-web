import { DEV_PREVIEW_WIDTHS } from "@/lib/preview-webp";
import records from "./product-screens-records.json";

/**
 * YL-024: the places for the REAL screens of LifeOS and Braavolabs (iPhone simulator, made-up data).
 *
 * A slot is only a place with its size and its alt text key. A picture is shown on a product page when, and
 * only when, `SCREEN_RECORDS` holds a complete record for its file: where it was captured, with what build,
 * that all data is made up, who holds the rights and who confirmed the use. tests/product-screens-yl024.test.tsx
 * refuses a file under `public/projects/<slug>/screens/` without such a record, and a record that does not
 * match its file. Until the founder's captures exist both lists are empty and no page changes.
 *
 * To fill the slots: `node scripts/screens/intake.mjs` (docs/screens-intake.md) checks the six raw captures, writes the PNGs
 * and their three WebP twins (`<id>-480w.webp`, `-828w.webp`, `-1206w.webp`) into `public/projects/<slug>/screens/` and the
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

export const screenPath = (slot: ScreenSlot) => `/projects/${slot.slug}/screens/${slot.id}.png`;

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

/** Empty until the real captures exist (they need a simulator run with made-up data); written by scripts/screens/intake.mjs. */
export const SCREEN_RECORDS: Readonly<Record<string, ScreenRecord>> = records as unknown as Readonly<Record<string, ScreenRecord>>;
