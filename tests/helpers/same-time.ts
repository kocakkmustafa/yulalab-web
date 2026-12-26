/** One answer: how long it took, and how many times the form waited for the database before it came. */
export type Timed = { ms: number; trips: number };

const OPEN = ["queued", "sent", "verified"];

/**
 * YL-071, YL-092: what somebody could learn from the time of an answer about whether an address is known. Empty: nothing.
 * `known` by the state of the request, `fresh` for new addresses, asked in turns on a line where one way back takes `trip` ms.
 *
 * - trips: counted and not timed, so no busy computer moves them, and ONE answer with another number is enough.
 * - early: faster than EVERY answer of the other kind by half a trip. A busy computer only makes answers later. Two are enough; one
 *   may be luck.
 * - slower: a share of one kind lies behind the other kind by more than 3/8 of a trip: an eighth of all known addresses, a fifth of
 *   those with an open request or a third of one state; or as many new ones behind these. Chance on a busy computer can look like
 *   this in few answers, so it is a suspicion first: see `onlySuspicion`.
 * - surely slower: a quarter, a third or a half, while the answers of one kind show a steady computer. That was not chance.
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
  const step = (trip * 3) / 8;
  const groups: [string, readonly Timed[], number, number][] = [
    ["known", all, 1 / 8, 1 / 4],
    ["open", OPEN.flatMap((state) => known[state]), 1 / 5, 1 / 3],
    ...Object.entries(known).map(([state, answers]): [string, readonly Timed[], number, number] => [state, answers, 1 / 3, 1 / 2]),
  ];
  const quiet = steady(all, step) || steady(fresh, step);
  for (const [name, answers, mark, sure] of groups) {
    for (const [who, share] of [[name, behind(answers, fresh, step)], [`new against ${name}`, behind(fresh, answers, step)]] as const) {
      if (share > mark - 1e-9) said.push(`${quiet && share > sure - 1e-9 ? "surely slower" : "slower"}: ${who} ${Math.round(share * 100)} %`);
    }
  }
  return said;
}

/** Only what a busy computer makes too: take more answers, once, and judge ALL of them. A delay that goes on stays in them, chance gets smaller. */
export const onlySuspicion = (said: readonly string[]) => said.length > 0 && said.every((one) => one.startsWith("slower: "));

/** The share of `answers` that is late by more than `step` while `others` are not, taken where it is largest. */
function behind(answers: readonly Timed[], others: readonly Timed[], step: number): number {
  const later = (some: readonly Timed[], than: number) => some.filter((one) => one.ms > than).length / some.length;
  return Math.max(...others.map(({ ms }) => later(answers, ms + step) - later(others, ms)));
}

/** At most one answer is later than the usual one by more than `step`. */
const steady = (answers: readonly Timed[], step: number) => answers.filter((one) => one.ms > usual(answers) + step).length <= 1;

/** The usual time: the middle one. */
export function usual(answers: readonly Timed[]): number {
  const sorted = answers.map((one) => one.ms).sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}
