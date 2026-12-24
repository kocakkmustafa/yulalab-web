"use client";

import NextLink from "next/link";
import type { ComponentProps, MouseEvent } from "react";

/**
 * A router link to a section of the same page. Chosen again while the address already ends in its #name, next/link does
 * not scroll, and it keeps the name for the next page, which then does not start at its top (YL-085, Next 16.5). So the
 * second choice does not reach the router: this link scrolls itself. In the running opening Lenis already goes there.
 */
export function SectionLink({ href, onClick, ...props }: Omit<ComponentProps<typeof NextLink>, "href"> & { href: `#${string}` }) {
  const choose = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (window.location.hash !== href) return;
    event.preventDefault();
    const eased = document.documentElement.classList.contains("lenis") && event.currentTarget.closest("[data-yula-experience]");
    if (!eased) document.getElementById(href.slice(1))?.scrollIntoView();
  };
  return <NextLink {...props} href={href} onClick={choose} />;
}
