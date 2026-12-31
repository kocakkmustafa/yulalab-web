import type Lenis from "lenis";
import { afterFirstView } from "@/lib/after-first-view";

/** Referans olcumu: tek tekerlek 300 px ~ 1 sn atalet (lerp ~0.1). */
export const SITE_SMOOTH_LERP = 0.1;

const EXPERIENCE = '[data-yula-experience="true"]';

/**
 * Smooth wheel scrolling only where it is welcome: no reduced-motion request,
 * a fine hover pointer (touch keeps the platform's native momentum), and not on
 * the immersive home journey, which runs its own Lenis (useSmoothScroll).
 */
export function smoothScrollAllowed(win: Window): boolean {
  const mq = (query: string) => Boolean(win.matchMedia?.(query).matches);
  if (mq("(prefers-reduced-motion: reduce)")) return false;
  if (!mq("(hover: hover) and (pointer: fine)")) return false;
  if (win.document.querySelector(EXPERIENCE)) return false;
  return true;
}

/**
 * Keeps at most one site-level Lenis alive and yields to the experience when
 * its root appears. `anchors` stays off: #hash links and the skip link use the
 * browser's own jump, which honours scroll-margin, focus and the fixed header.
 */
export function startSiteSmoothScroll(win: Window = window): () => void {
  let lenis: Lenis | null = null;
  let loading = false;
  let stopped = false;
  let firstViewDone = false;

  // WEB-008: Lenis is fetched only where it runs (fine pointer, motion allowed), after
  // hydration; phones and the first-load JS never carry it. YL-041b: and once the first view is
  // done or the visitor acts, whichever comes first.
  const sync = () => {
    const allowed = smoothScrollAllowed(win);
    if (allowed && firstViewDone && !lenis && !loading) {
      loading = true;
      void import("lenis").then(({ default: LenisClass }) => {
        loading = false;
        if (stopped || lenis || !smoothScrollAllowed(win)) return;
        lenis = new LenisClass({ lerp: SITE_SMOOTH_LERP, smoothWheel: true, anchors: false, autoRaf: true });
      }, () => {
        // A failed chunk load leaves native scrolling; the next sync may try again.
        loading = false;
      });
    } else if (!allowed && lenis) {
      lenis.destroy();
      lenis = null;
    }
  };

  // A glide under way keeps writing its own positions: it pulls the page back from a jump to a section, and from the
  // place that Back brings back. So it ends first, and the browser does the rest.
  const rest = () => {
    if (lenis?.isScrolling !== "smooth") return;
    lenis.stop();
    lenis.start();
  };
  const onClick = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link?.hash && link.pathname === win.location.pathname && link.search === win.location.search) rest();
  };
  // Before anything on the page hears the click (SectionLink keeps its own from the browser).
  win.addEventListener("click", onClick, true);
  // Back, Forward, and a #name typed into the address.
  win.addEventListener("popstate", rest);

  const cancelWait = afterFirstView(() => {
    firstViewDone = true;
    sync();
  }, win);
  let frame = 0;
  const mo = new MutationObserver(() => {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      sync();
    });
  });
  mo.observe(win.document.body, { childList: true, subtree: true });
  const queries = ["(prefers-reduced-motion: reduce)", "(hover: hover) and (pointer: fine)"].map((q) => win.matchMedia?.(q));
  for (const q of queries) q?.addEventListener?.("change", sync);

  return () => {
    stopped = true;
    cancelWait();
    win.removeEventListener("click", onClick, true);
    win.removeEventListener("popstate", rest);
    mo.disconnect();
    if (frame) win.cancelAnimationFrame(frame);
    for (const q of queries) q?.removeEventListener?.("change", sync);
    lenis?.destroy();
    lenis = null;
  };
}
