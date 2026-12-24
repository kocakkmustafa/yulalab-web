"use client";

import { SectionLink } from "@/components/common/SectionLink";

/**
 * YL-028: a link to a product's questions on the same page. next/link, not a plain anchor: the router ignores Back to a
 * history entry it did not write. The router scrolls but leaves the focus on the link, so the focus is moved here and
 * the next Tab goes on inside the product.
 */
export function ProductSectionLink({ slug, children }: { slug: string; children: React.ReactNode }) {
  return (
    <SectionLink
      href={`#${slug}`}
      prefetch={false}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        document.getElementById(slug)?.focus({ preventScroll: true });
      }}
      className="inline-flex min-h-11 items-center underline underline-offset-4 focusable"
    >
      {children}
    </SectionLink>
  );
}
