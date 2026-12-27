"use client";

import { useEffect } from "react";
import { afterPaint } from "@/lib/after-paint";
import { startAnchorEntries } from "@/lib/anchor-entries";
import { startReveal } from "@/lib/reveal";
import { startSiteSmoothScroll } from "@/lib/smooth-scroll";

/** Mounted once in the locale layout: scroll reveal, site smooth scroll, and Back to a section of a page. */
export function SiteEffects() {
  useEffect(() => {
    let stopReveal = () => {};
    // It asks where every element stands; before the next frame that makes the browser lay the page out for the question alone.
    const cancelReveal = afterPaint(() => { stopReveal = startReveal(); });
    const stopScroll = startSiteSmoothScroll();
    const stopEntries = startAnchorEntries();
    return () => {
      cancelReveal();
      stopReveal();
      stopScroll();
      stopEntries();
    };
  }, []);
  return null;
}
