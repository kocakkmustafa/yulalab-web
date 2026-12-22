"use client";

import { useEffect, useRef } from "react";
import { attributionEnabled, track } from "@/lib/analytics/client";
import type { EventName } from "@/lib/analytics/events";
import { CHOICE_EVENT } from "@/lib/measurement-choice";

/**
 * Fires a single view event when a page mounts.
 *
 * The `fired` ref is not defensive noise: React 19 StrictMode mounts
 * effects twice in development, and without the guard every local session
 * would report exactly double the product views — a bug that would look
 * like real traffic once the numbers were in a dashboard.
 *
 * Without the visitor's yes nothing is sent; a yes given on this page counts
 * the view that is still open, once.
 */
export function TrackView({ event, product }: { event: EventName; product?: string }) {
  const fired = useRef(false);
  useEffect(() => {
    if (!attributionEnabled()) return;
    const view = () => {
      // A page opened in advance is asked about when it is shown.
      if ((document as Document & { prerendering?: boolean }).prerendering) return;
      if (!fired.current) fired.current = track({ event, product });
    };
    view();
    document.addEventListener("prerenderingchange", view);
    window.addEventListener(CHOICE_EVENT, view);
    return () => {
      document.removeEventListener("prerenderingchange", view);
      window.removeEventListener(CHOICE_EVENT, view);
    };
  }, [event, product]);
  return null;
}
