"use client";

import { LazyMotion, MotionConfig, domAnimation } from "framer-motion";
import type { ReactNode } from "react";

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
 * The features are bundled synchronously (not `() => import(...)`), so the
 * first animation never waits for an extra chunk.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}
