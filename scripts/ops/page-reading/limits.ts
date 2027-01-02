/** The figures of the reading run (docs/operations/page-reading.md). A run may go below a ceiling, never above it. */
export const CEILING = { visitors: 150, pagesPerSecond: 25, pages: 7_500 } as const;
export const TIMEOUT_MS = 10_000;
export const HEALTH_EVERY_MS = 15_000;

export type Step = { name: string; visitors: number; seconds: number };
export const STEPS: readonly Step[] = [
  { name: "one alone, before", visitors: 1, seconds: 60 },
  { name: "50 visitors", visitors: 50, seconds: 120 },
  { name: "150 visitors", visitors: 150, seconds: 300 },
  { name: "one alone, after", visitors: 1, seconds: 60 },
];
/** New visitors of a step arrive spread over this long, not in the same instant. */
export const RAMP_SECONDS = 10;
export const THINK_MS = { min: 5_000, max: 15_000 } as const;

export const STOP = { windowMs: 30_000, unwanted: 5, slowMs: 2_000, slowAtLeast: 3, healthInARow: 2 } as const;
export const GOOD = { errorShareBelow: 0.005, pageP95Ms: 500, aloneAfterTimes: 1.5 } as const;
/** From here on the sender itself was the narrow place, and a slow time says nothing about the site. */
export const NARROW = { processorShare: 0.7, standstillP99Ms: 50, lineShare: 0.7, loadAtStart: 2 } as const;
