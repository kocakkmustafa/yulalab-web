"use client";

import { useEffect } from "react";
import { parseLayer } from "@/lib/product-universe";

/** `/projects?katman=<slug>` opened a panel in the older list; here it leads to the row of that product. */
export function ShowLinkedProduct({ slugs }: { slugs: string[] }) {
  useEffect(() => {
    const slug = parseLayer(window.location.search, slugs);
    const row = slug ? document.getElementById(slug) : null;
    if (!row) return;
    row.scrollIntoView({ behavior: "instant", block: "start" });
    row.querySelector("a")?.focus({ preventScroll: true });
    // Once, for the address the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
