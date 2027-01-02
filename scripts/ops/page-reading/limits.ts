/** The figures of the reading run (docs/operations/page-reading.md). A run may go below a ceiling, never above it. */
export const CEILING = { visitors: 150, pagesPerSecond: 25, pages: 7_500 } as const;
export const TIMEOUT_MS = 10_000;
export const HEALTH_EVERY_MS = 15_000;

export const THINK_MS = { min: 5_000, max: 15_000 } as const;
export const ALONE_THINK_MS = { min: 1_000, max: 2_000 } as const;
/** A step ends after its time, or, with one visitor alone, after that visitor's pages. */
export type Step = { name: string; visitors: number; think?: Readonly<{ min: number; max: number }> } & ({ seconds: number; pages?: never } | { pages: number; seconds?: never });
export const STEPS: readonly Step[] = [
  { name: "one alone, before", visitors: 1, pages: 100, think: ALONE_THINK_MS },
  { name: "50 visitors", visitors: 50, seconds: 120 },
  { name: "150 visitors", visitors: 150, seconds: 300 },
  { name: "one alone, after", visitors: 1, pages: 100, think: ALONE_THINK_MS },
];
/** New visitors of a step arrive evenly over its first seconds, which count as part of it. */
export const RAMP_SECONDS = 30;

/** A support or legal page that cannot be read before the steps is tried this often, then the run does not start. */
export const FIRST_READ = { tries: 3, pauseMs: 2_000 } as const;
export const STOP = { windowMs: 30_000, unwanted: 5, slowMs: 2_000, slowAtLeast: 3, healthInARow: 2 } as const;
export const GOOD = { errorShareBelow: 0.005, pageP95Ms: 500, aloneAfterTimes: 1.5, aloneAfterMs: 50 } as const;
/** From here on the sender itself was the narrow place, and a slow time says nothing about the site. */
export const NARROW = { processorShare: 0.7, standstillP99Ms: 50, lineShare: 0.7, loadAtStart: 2 } as const;
