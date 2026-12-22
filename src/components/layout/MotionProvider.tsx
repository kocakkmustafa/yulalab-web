"use client";

import { LazyMotion, MotionConfig } from "framer-motion";
import type { ReactNode } from "react";
import { afterFirstView } from "@/lib/after-first-view";

// WEB-008: the animation features (domAnimation, ~18 KB gzip) load as their own chunk instead of
// with the first-load JS, so they no longer compete with the first paint on a slow link.
// YL-041b: and not before the first view is done or the visitor acts (afterFirstView). Until they arrive `m` components render their static state; nothing on the
// site animates on first load (PageTransition starts with initial={false}).
const importMotionFeatures = () => import("@/lib/motion-features").then((mod) => mod.default);
const loadMotionFeatures = () =>
  new Promise<Awaited<ReturnType<typeof importMotionFeatures>>>((resolve, reject) => {
    afterFirstView(() => importMotionFeatures().then(resolve, reject));
  });

/**
 * Site-wide Framer Motion provider.
 *
 * `reducedMotion="user"` makes every Framer Motion animation on the site
 * (ProductShot, ProjectCard, page transitions) respect prefers-reduced-motion:
 * transform/scale animations resolve instantly, opacity still cross-fades.
 *
 * `LazyMotion` + `domAnimation` + `strict` ships only the animation, exit and
 * hover/tap/focus/in-view features instead of the full `motion` bundle, and
 * `strict` turns any leftover `motion.*` component into an error, so every
 * consumer must use the minimal `m.*` components. `domMax` (layout, drag) is
 * not needed: nothing here uses `layout`, `layoutId` or `drag`.
 *
 * This is a client file because `domAnimation` holds functions, which cannot
 * cross the server → client boundary as a prop of the (server) locale layout.
 * The features load asynchronously (WEB-008, see loadMotionFeatures above);
 * the first animation that can run is a route exit after a click. The press
 * itself asks for the chunk if nothing did before; a page change that is
 * faster than the chunk shows the new page without the exit fade.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadMotionFeatures} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}
