/**
 * YL-092: every wait of the rehearsal has an end, and the end says what was waited for. An act that stands still ends by
 * itself with its name and the steps it was in, instead of standing until somebody stops the whole job.
 */
const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;

/** Waits for `work`, at most `ms`. What comes after that is nobody's any more, a late error included. */
export async function within<T>(what: string, ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const end = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`waited ${seconds(ms)} for ${what}`)), ms); });
  try {
    return await Promise.race([work, end]);
  } finally {
    clearTimeout(timer);
  }
}

/** The steps of one act: what is being waited for now, and what ended last. */
export type Steps = ReturnType<typeof startSteps>;
export function startSteps() {
  const open = new Map<number, { what: string; since: number }>();
  let count = 0;
  let last = "";
  let over: Error | undefined;
  let stop: (error: Error) => void = () => {};
  const where = () => {
    const now = performance.now();
    const waiting = [...open.values()].map(({ what, since }) => `${what} (${seconds(now - since)})`);
    return `in: ${waiting.join(", ") || "no step"}; ended last: ${last || "nothing"}`;
  };
  return {
    where,
    /** One step. After the end of the act no new one begins, so nothing it left behind goes on. */
    async step<T>(what: string, ms: number, work: () => Promise<T>): Promise<T> {
      if (over) throw over;
      const nr = count += 1;
      open.set(nr, { what, since: performance.now() });
      try {
        return await within(what, ms, work());
      } finally {
        open.delete(nr);
        last = what;
      }
    },
    /** The whole act. Its error names where it stood. */
    async act<T>(ms: number, work: () => Promise<T>): Promise<T> {
      if (over) throw over;
      const stopped = new Promise<never>((_, reject) => { stop = reject; });
      const timer = setTimeout(() => this.end(`not at its end after ${seconds(ms)}`), ms);
      try {
        return await Promise.race([work(), stopped]);
      } finally {
        clearTimeout(timer);
        over ??= new Error("the act is over");
      }
    },
    /** Ends the act now, from wherever it stands. */
    end(why: string) {
      if (over) return;
      over = new Error(`${why}; ${where()}`);
      stop(over);
    },
  };
}
