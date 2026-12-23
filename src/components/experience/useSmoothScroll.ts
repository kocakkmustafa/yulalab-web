"use client";

import type Lenis from "lenis";
import { useEffect } from "react";

// Wheel inertia for the immersive journey only. Lenis drives the native
// window scroll, so useExperienceProgress keeps reading window.scrollY and
// the instant restorations/anchor jumps elsewhere still land on real pixels.
// Touch input keeps the platform's own momentum (syncTouch stays off), and
// the caller disables this for reduced motion, capture and the static view.
export const SMOOTH_SCROLL_LERP = 0.1;

export function useSmoothScroll(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    // Fetched when the journey runs, not with the page. If it does not come, the browser's own scroll stays.
    let ended = false;
    let lenis: Lenis | null = null;
    void import("lenis").then(({ default: Smooth }) => {
      if (ended) return;
      lenis = new Smooth({
        lerp: SMOOTH_SCROLL_LERP,
        smoothWheel: true,
        wheelMultiplier: 1,
        anchors: true,
        autoRaf: true,
      });
    }).catch(() => {});

    return () => {
      ended = true;
      lenis?.destroy();
    };
  }, [enabled]);
}
