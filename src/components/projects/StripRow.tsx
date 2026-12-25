"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * The scrolling row of the project strip. It starts so that the current product is whole: on a phone the third card
 * is cut at the edge otherwise. Set at once, without movement, only sideways and only when the card is cut.
 */
export function StripRow({ current, className, children }: { current: string; className: string; children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    const card = row?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    if (!row || !card) return;
    const box = row.getBoundingClientRect();
    if (card.left >= box.left && card.right <= box.right) return;
    // To the content edge, where the first card stands: the right one in Arabic.
    const { direction, paddingLeft, paddingRight } = getComputedStyle(row);
    row.scrollLeft += direction === "rtl" ? card.right - (box.right - parseFloat(paddingRight)) : card.left - (box.left + parseFloat(paddingLeft));
  }, [current]);
  return (
    <ul
      ref={ref}
      role="list"
      className={className}
      // The list bleeds to both viewport edges while its first card stays on the content edge: negative margin and equal padding.
      // The room above, taken back by the margin, keeps the focus ring of a card from being cut off by the scroll box.
      style={{ scrollbarWidth: "none", marginInline: "calc(50% - 50vw)", paddingInline: "calc(50vw - 50%)" }}
    >
      {children}
    </ul>
  );
}
