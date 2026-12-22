import { publicRegistry } from "@/data/public-registry";
import type { ProductPublicRecord, ProjectLink, ProjectStatus, SurfaceKind } from "@/lib/types";

// YL-022b: name, state and store addresses of a product are written once, in
// src/data/public-registry.ts. The ProjectConfig files take them from here
// instead of repeating them by hand.

export function recordOf(slug: string): ProductPublicRecord {
  const record = publicRegistry.find((r) => r.slug === slug);
  if (!record) throw new Error(`No public registry record for product: ${slug}`);
  return record;
}

export function nameFromRecord(slug: string): string {
  return recordOf(slug).name;
}

/** live, beta and research keep their word; an archived record has no page state. */
export function statusFromRecord(slug: string): ProjectStatus {
  const { lifecycle } = recordOf(slug);
  if (lifecycle === "archived") throw new Error(`${slug}: an archived product has no ProjectConfig status`);
  return lifecycle;
}

const SURFACE_OF = { appstore: "ios", playstore: "android" } as const satisfies Record<string, SurfaceKind>;

/**
 * The store link of one kind: the address of the live surface in the record,
 * `null` when the record has no live surface of that kind (never a guess).
 */
export function storeLinkFromRecord(slug: string, kind: keyof typeof SURFACE_OF): ProjectLink {
  const surface = recordOf(slug).surfaces.find((s) => s.kind === SURFACE_OF[kind]);
  return { kind, href: surface?.status === "live" ? surface.url : null };
}

/** True when the record names a surface of this store at all (live or coming-soon). */
export function recordNamesStore(slug: string, kind: keyof typeof SURFACE_OF): boolean {
  return recordOf(slug).surfaces.some((s) => s.kind === SURFACE_OF[kind] && (s.status === "live" || s.status === "coming-soon"));
}
