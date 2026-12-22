// YL-022b: the product rows of README.md, written from the one record
// (src/data/public-registry.ts) and the ProjectConfig category. Nothing here is typed by hand.
import { projects } from "../../src/data/projects";
import { publicRegistry, storeAddressReads } from "../../src/data/public-registry";
import type { ProductLifecycle } from "../../src/lib/types";

export const ROWS_START = "<!-- registry-rows:start (written by scripts/write-readme-rows.ts; do not edit by hand) -->";
export const ROWS_END = "<!-- registry-rows:end -->";

const WORD: Record<ProductLifecycle, string> = { live: "Live", beta: "Beta", research: "In research", archived: "Archived" };

/** One row per product, in site order. Research products: no version, no store. Google Play (not read): nothing. */
export function renderRows(): string {
  const lines = [
    "| Slug | Product | Category | Status | Version | Store |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const project of projects) {
    const record = publicRegistry.find((r) => r.slug === project.slug);
    if (!record) throw new Error(`no registry record for ${project.slug}`);
    const ios = record.surfaces.find((s) => s.kind === "ios" && s.status === "live");
    const version = ios ? storeAddressReads.find((r) => r.product === record.slug && r.store === "apple")?.liveVersion : null;
    const store = ios ? `[App Store](${ios.url})` : "";
    lines.push(`| \`${record.slug}\` | ${record.name} | ${project.category.en} | ${WORD[record.lifecycle]} | ${version ?? ""} | ${store} |`);
  }
  return lines.join("\n");
}

/** README text with the block between the two marks replaced by the rows. Throws when a mark is missing. */
export function withRows(readme: string): string {
  const a = readme.indexOf(ROWS_START);
  const b = readme.indexOf(ROWS_END);
  if (a < 0 || b < a) throw new Error("README.md: the two registry-rows marks are missing or out of order");
  return `${readme.slice(0, a + ROWS_START.length)}\n${renderRows()}\n${readme.slice(b)}`;
}
