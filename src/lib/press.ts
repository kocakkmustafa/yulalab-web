import { PRESS_FILES, type PressFile } from "@/data/press";
import { publicRegistry, storeAddressReads } from "@/data/public-registry";
import { SCREEN_RECORDS, SCREEN_SLOTS, screenPath, type ScreenAltKey, type ScreenRecord } from "@/data/product-screens";
import { previewWebpPath } from "@/lib/preview-webp";
import { formatNumber } from "@/lib/locale-format";
import { sortByProductOrder } from "@/lib/product-index";
import type { ProductLifecycle } from "@/lib/types";

/** One product as the press page shows it: everything comes from the registry, nothing is written a second time. */
export type PressProduct = {
  slug: string;
  name: string;
  lifecycle: ProductLifecycle;
  /** Apple store address, only for a surface the registry marks live. */
  appStoreUrl: string | null;
  /** Live version and the date it was read, only when the Apple read has both. */
  version: { value: string; readOn: string } | null;
  files: PressFile[];
};

export function pressProducts(): PressProduct[] {
  return sortByProductOrder(publicRegistry.filter((r) => r.lifecycle !== "archived")).map((record) => {
    const ios = record.surfaces.find((s) => s.kind === "ios" && s.status === "live" && s.url);
    const read = storeAddressReads.find((r) => r.product === record.slug && r.store === "apple" && !r.notRead);
    return {
      slug: record.slug,
      name: record.name,
      lifecycle: record.lifecycle,
      appStoreUrl: ios?.url ?? null,
      version: ios && read?.liveVersion && read.verifiedAt ? { value: read.liveVersion, readOn: read.verifiedAt } : null,
      files: PRESS_FILES.filter((f) => f.product === record.slug),
    };
  });
}

/**
 * A real app screen on the press page (YL-024 c / YL-108). It is the site's own file under public/projects/<slug>/iphone-*
 * (no second copy), shown only for a slot with a complete record; with no record there is no screen and the page does not change.
 */
export type PressScreen = { slug: string; id: string; altKey: ScreenAltKey; path: string; thumb: string; record: ScreenRecord };

export function pressScreens(records: Readonly<Record<string, ScreenRecord>> = SCREEN_RECORDS): PressScreen[] {
  return SCREEN_SLOTS.flatMap((slot) => {
    const path = screenPath(slot);
    const record = records[path];
    return record ? [{ slug: slot.slug, id: slot.id, altKey: slot.altKey, path, thumb: previewWebpPath(path, 480), record }] : [];
  });
}

export function pressDownloadPath(file: PressFile): string {
  return `/brand/press/${file.file}`;
}

/** A small picture for the page; the download is always the file itself. */
export function pressThumb(file: PressFile): { src: string; width: number; height: number } {
  if (file.origin === "icon") return { src: file.original.replace(/icon\.png$/, "icon-512.webp"), width: 512, height: 512 };
  if (file.origin === "mark") return { src: pressDownloadPath(file), width: 96, height: 96 };
  return { src: pressDownloadPath(file), width: file.width ?? 256, height: file.height ?? 256 };
}

/** Size with the language's own decimal mark and Latin digits; the unit is the plain KB / MB every language reads. */
export function formatBytes(bytes: number, locale = "en"): string {
  const number = (value: number, digits: number) =>
    formatNumber(value, `${locale}-u-nu-latn`, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${number(bytes / 1024, 0)} KB`;
  return `${number(bytes / (1024 * 1024), 1)} MB`;
}
