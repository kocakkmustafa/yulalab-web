import { developmentPreviews } from "@/data/product-presentations";
import { PRESS_FILES, type PressFile } from "@/data/press";
import { publicRegistry, storeAddressReads } from "@/data/public-registry";
import { previewWebpPath } from "@/lib/preview-webp";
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

export function pressDownloadPath(file: PressFile): string {
  return `/press/${file.file}`;
}

/** The recorded development capture a press screen is a copy of (date and alt text come from there). */
export function pressCaptureRecord(file: PressFile) {
  if (file.origin !== "capture" || !file.product) return undefined;
  return developmentPreviews[file.product]?.find((p) => p.path === file.original);
}

/** A small picture for the page; the download is always the file itself. */
export function pressThumb(file: PressFile): { src: string; width: number; height: number } {
  if (file.origin === "capture") return { src: previewWebpPath(file.original, 480), width: 480, height: 1044 };
  if (file.origin === "icon") return { src: file.original.replace(/icon\.png$/, "icon-512.webp"), width: 512, height: 512 };
  if (file.origin === "mark") return { src: pressDownloadPath(file), width: 96, height: 96 };
  return { src: pressDownloadPath(file), width: file.width ?? 256, height: file.height ?? 256 };
}

/** Size with the language's own decimal mark and Latin digits; the unit is the plain KB / MB every language reads. */
export function formatBytes(bytes: number, locale = "en"): string {
  const number = (value: number, digits: number) =>
    new Intl.NumberFormat(`${locale}-u-nu-latn`, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${number(bytes / 1024, 0)} KB`;
  return `${number(bytes / (1024 * 1024), 1)} MB`;
}
