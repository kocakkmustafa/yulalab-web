/** One answer: how long it took, and how many times the form waited for the database before it came. */
export type Timed = { ms: number; trips: number };

const usual = (all: readonly number[]) => {
  const sorted = [...all].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};

/**
 * YL-071, YL-092: what somebody could learn from the time of an answer about whether an address is known. Empty: nothing.
 * `known` by the state of the request, `fresh` for new addresses, asked in turns on a line where one way back takes `trip` ms.
 *
 * - trips: counted and not timed, so no busy computer moves them, and ONE answer with another number is enough.
 * - the usual time (median) of all known addresses and of each state alone: half of the answers of a state must be moved.
 * - early answers: a busy computer makes none, so two are enough. One alone may be luck.
 * - late answers: a busy computer makes them for both kinds; a sixth more of the known ones than of the new ones, or the reverse, is no luck.
 */
export function tellsApart(known: Readonly<Record<string, readonly Timed[]>>, fresh: readonly Timed[], trip: number): string[] {
  const all = Object.values(known).flat();
  const said: string[] = [];
  const trips = [...new Set(fresh.map((one) => one.trips))];
  for (const [state, answers] of Object.entries(known)) {
    if (trips.length !== 1 || answers.some((one) => one.trips !== trips[0])) said.push(`trips: ${state} ${answers.map((one) => one.trips)}, new ${trips}`);
  }
  const middle = usual(fresh.map((one) => one.ms));
  for (const [state, answers] of [["all", all], ...Object.entries(known)] as [string, readonly Timed[]][]) {
    const its = usual(answers.map((one) => one.ms));
    if (Math.abs(its - middle) >= trip / 2) said.push(`usual time: ${state} ${its.toFixed(1)}, new ${middle.toFixed(1)}`);
  }
  const early = (answers: readonly Timed[]) => answers.filter((one) => one.ms <= middle - trip / 2).length;
  const late = (answers: readonly Timed[]) => answers.filter((one) => one.ms >= middle + trip / 2).length;
  if (early(all) > 1 || early(fresh) > 1) said.push(`early answers: known ${early(all)}, new ${early(fresh)}`);
  if (Math.abs(late(all) / all.length - late(fresh) / fresh.length) > 1 / 6) said.push(`late answers: known ${late(all)} of ${all.length}, new ${late(fresh)} of ${fresh.length}`);
  return said;
}
