import type { ProjectStatus } from "@/lib/types";

/**
 * Status → `status.*` message key. Deliberately NOT in a "use client" file:
 * a server component (ProjectStrip) that imports a non-component value from a
 * client module receives a client reference, so `STATUS_PILL_KEY[status]` was
 * `undefined` there and `t(undefined)` threw MISSING_MESSAGE at build time
 * (WEB-087). Keep this module free of the "use client" directive.
 *
 * Mirrors the public registry lifecycle (tests/status-pill.test.tsx pins the
 * mapping), so a pill or label can only say "Live" / "Beta" where the
 * registry does; no new claim is made here.
 */
export const STATUS_PILL_KEY: Record<ProjectStatus, "live" | "beta" | "research" | "comingSoon"> = {
  live: "live",
  beta: "beta",
  research: "research",
  "coming-soon": "comingSoon",
  "in-development": "comingSoon",
};
