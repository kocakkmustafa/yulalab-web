import { caseStudies } from "@/data/case-studies";
import { publicRegistry } from "@/data/public-registry";
import { publishableCaseStudies, type CaseStudy } from "@/lib/case-studies";
import { firstPublicLink, isComingSoon, isResearch, storeLinksOf } from "@/lib/store-slots";
import type { ProductPublicRecord, ProjectConfig } from "@/lib/types";

export type ProductExampleRecord = { study: CaseStudy; href: string };

/**
 * YL-107 (WEB-078): the example of use a product page may show, or null. Two conditions, both read from the records:
 * the case passes the gate of src/lib/case-studies.ts (written right, proof, measured figure, open window), and the
 * product can be used today at a public address. Today no case is on record, so no page shows one.
 */
export function productExample(
  project: ProjectConfig,
  studies: CaseStudy[] = caseStudies,
  registry: ProductPublicRecord[] = publicRegistry,
  now: Date = new Date(),
): ProductExampleRecord | null {
  if (isResearch(project) || isComingSoon(project)) return null;
  const href = firstPublicLink(project, project.primaryCtaKind ?? "web") ?? storeLinksOf(project)[0]?.href;
  const study = publishableCaseStudies(studies, registry, now).find(({ productSlug }) => productSlug === project.slug);
  return href && study ? { study, href } : null;
}
