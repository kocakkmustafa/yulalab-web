"use client";

import NextLink from "next/link";
import type { ComponentProps, MouseEvent } from "react";

/**
 * The click of a router link whose #name is on the page that is open. Chosen while the router's own address already
 * has that name, next/link does not scroll, and it keeps the name for the next page, which then does not start at its
 * top (YL-085, Next 16.5). The router's address is not the visible one after a plain anchor, so the click never
 * reaches the router: the address is written here (Next follows pushState) and the page goes to the section. In the
 * running opening Lenis already goes there. A link to another page, or without a #name, is left to the router.
 */
export function goToSection(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const { hash, pathname, search } = event.currentTarget;
  if (!hash || pathname !== window.location.pathname || search !== window.location.search) return;
  event.preventDefault();
  if (window.location.hash !== hash) window.history.pushState(null, "", hash);
  if (document.documentElement.classList.contains("lenis") && event.currentTarget.closest("[data-yula-experience]")) return;
  // After the menu that held the link has closed and given the page its scrolling back.
  requestAnimationFrame(() => document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView());
}

/** A router link to a section of the same page. */
export function SectionLink({ href, onClick, ...props }: Omit<ComponentProps<typeof NextLink>, "href"> & { href: `#${string}` }) {
  return (
    <NextLink
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        goToSection(event);
      }}
    />
  );
}
