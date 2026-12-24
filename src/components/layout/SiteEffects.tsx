"use client";

import { useEffect } from "react";
import { startAnchorEntries } from "@/lib/anchor-entries";
import { startReveal } from "@/lib/reveal";
import { startSiteSmoothScroll } from "@/lib/smooth-scroll";

/** Mounted once in the locale layout: scroll reveal, site smooth scroll, and Back to a section of a page. */
export function SiteEffects() {
  useEffect(() => {
    const stopReveal = startReveal();
    const stopScroll = startSiteSmoothScroll();
    const stopEntries = startAnchorEntries();
    return () => {
      stopReveal();
      stopScroll();
      stopEntries();
    };
  }, []);
  return null;
}
