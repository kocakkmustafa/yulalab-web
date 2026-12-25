/** One answer: how long it took, and how many times the form waited for the database before it came. */
export type Timed = { ms: number; trips: number };

/**
 * YL-071, YL-092: what somebody could learn from the time of an answer about whether an address is known. Empty: nothing.
 * `known` by the state of the request, `fresh` for new addresses, asked in turns on a line where one way back takes `trip` ms.
 *
 * - trips: counted and not timed, so no busy computer moves them, and ONE answer with another number is enough.
 * - early: faster than EVERY answer of the other kind by half a trip. A busy computer only makes answers later. Two are enough; one
 *   may be luck.
 * - late: half a trip above the floor. A busy computer makes them for both kinds, so the shares are compared: a quarter more for all
 *   known addresses than for new ones (or the reverse), or two thirds more for one state.
 */
export function tellsApart(known: Readonly<Record<string, readonly Timed[]>>, fresh: readonly Timed[], trip: number): string[] {
  const all = Object.values(known).flat();
  const said: string[] = [];
  const trips = [...new Set(fresh.map((one) => one.trips))];
  for (const [state, answers] of Object.entries(known)) {
    if (trips.length !== 1 || answers.some((one) => one.trips !== trips[0])) said.push(`trips: ${state} ${answers.map((one) => one.trips)}, new ${trips}`);
  }
  const early = (answers: readonly Timed[], others: readonly Timed[]) => {
    const limit = Math.min(...others.map((one) => one.ms)) - trip / 2;
    return answers.filter((one) => one.ms <= limit).length;
  };
  if (early(all, fresh) > 1 || early(fresh, all) > 1) said.push(`early: known ${early(all, fresh)}, new ${early(fresh, all)}`);
  // The floor is the second fastest answer of all: the first may be the lucky one.
  const floor = [...all, ...fresh].map((one) => one.ms).sort((a, b) => a - b)[1];
  const late = (answers: readonly Timed[]) => answers.filter((one) => one.ms >= floor + trip / 2).length / answers.length;
  const percent = (part: number) => `${Math.round(part * 100)} %`;
  if (Math.abs(late(all) - late(fresh)) > 1 / 4) said.push(`late: known ${percent(late(all))}, new ${percent(late(fresh))}`);
  for (const [state, answers] of Object.entries(known)) {
    if (late(answers) - late(fresh) > 2 / 3) said.push(`late: ${state} ${percent(late(answers))}, new ${percent(late(fresh))}`);
  }
  return said;
}
