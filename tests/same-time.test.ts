import { describe, expect, it } from "vitest";
import { onlySuspicion, tellsApart, usual, type Timed } from "./helpers/same-time";

/** The rule behind "takes the same time for a known address as for a new one" (request-foreign), on made-up answers. */
const TRIP = 40;
const STATES = ["queued", "sent", "verified", "completed", "expired"];
/** Six answers per state and thirty for new addresses, as the test takes them (`turns` 18: with the second look); `change` moves single known ones. */
function answers(change: (state: string, turn: number, nth: number) => Partial<Timed> = () => ({}), fresh: (nth: number) => Partial<Timed> = () => ({}), turns = 6) {
  let nth = 0;
  const known = Object.fromEntries(STATES.map((state) => [state, Array.from({ length: turns }, (_, turn): Timed => {
    nth += 1;
    return { ms: 245 + (nth % 4), trips: 6, ...change(state, turn, nth) };
  })]));
  return [known, Array.from({ length: 5 * turns }, (_, i): Timed => ({ ms: 245 + (i % 4), trips: 6, ...fresh(i) })), TRIP] as const;
}

/** Chance: one of `each` answers late by up to 150 ms. Both kinds get the same delays, each in its own order. */
const busy = (nth: number, each: number, of: number): Partial<Timed> => ((nth * 37) % of < of / each ? { ms: 250 + ((nth * 11) % of) * (150 / of) } : {});

describe("what the time of an answer gives away", () => {
  it.each<[string, Parameters<typeof answers>]>([
    ["nothing at all", []],
    ["one lucky answer, a trip faster", [(_s, _t, nth) => (nth === 8 ? { ms: 206 } : {})]],
    ["a busy computer: every fifth answer late, of both kinds", [(_s, _t, nth) => busy(nth, 5, 30), (i) => busy(7 * i + 3, 5, 30)]],
    ["a very busy computer: two of three answers late, in all answers of the second look", [(_s, _t, nth) => busy(nth, 1.5, 90), (i) => busy(7 * i + 3, 1.5, 90), 18]],
  ])("sees nothing: %s", (_what, made) => {
    expect(tellsApart(...answers(...made))).toEqual([]);
  });

  it.each<[string, string, Parameters<typeof answers>]>([
    ["one single answer with a question less, at the usual time", "trips", [(_s, _t, nth) => (nth === 8 ? { trips: 5 } : {})]],
    ["one new address with a question more", "trips", [undefined, (i) => (i === 3 ? { trips: 7 } : {})]],
    ["one state always faster", "early", [(state) => (state === "sent" ? { ms: 206 } : {})]],
    ["one state always slower", "slower: expired", [(state) => (state === "expired" ? { ms: 287 } : {})]],
    ["one state faster in a third of the cases", "early", [(state, turn) => (state === "sent" && turn % 3 === 0 ? { ms: 206 } : {})]],
    ["every known address faster in a third of the cases", "early", [(_s, turn) => (turn % 3 === 0 ? { ms: 206 } : {})]],
    ["every known address slower in a third of the cases", "slower: known", [(_s, turn) => (turn % 3 === 0 ? { ms: 287 } : {})]],
    ["new addresses faster in a third of the cases", "early", [undefined, (i) => (i % 3 === 0 ? { ms: 206 } : {})]],
    ["new addresses always slower", "slower: new against known", [undefined, () => ({ ms: 287 })]],
  ])("sees %s", (_what, reason, made) => {
    expect(tellsApart(...answers(...made)).join("\n")).toContain(reason);
  });

  /** Of the forms with an open request, one after the other through the states, those that `hit` names. */
  const some = (hit: (nth: number) => boolean) => (state: string, turn: number): Partial<Timed> =>
    (STATES.indexOf(state) < 3 && hit(3 * turn + STATES.indexOf(state) + 1) ? { ms: 287 } : {});
  it.each<[string, string, Parameters<typeof answers>[0]]>([
    ["two of five open requests", "open", some((nth) => nth % 5 < 2)],
    ["every fourth open request", "open", some((nth) => nth % 4 === 0)],
    ["every third open request", "open", some((nth) => nth % 3 === 0)],
    ["every second answer of one state", "sent", (state, turn) => (state === "sent" && turn % 2 ? { ms: 287 } : {})],
    ["every open request, half a trip only", "open", (state) => (STATES.indexOf(state) < 3 ? { ms: 267 } : {})],
  ])("sees a delay without a question more, in the first answers and in all of the second look: %s", (_what, who, change) => {
    const first = tellsApart(...answers(change));
    expect(first.length).toBeGreaterThan(0);
    expect(tellsApart(...answers(change, undefined, 18)).join("\n")).toContain(`slower: ${who}`);
  });

  it("takes back a suspicion that was chance: the same late answers, and none in the second look", () => {
    const chance = (state: string, turn: number): Partial<Timed> => (state === "sent" && turn < 2 ? { ms: 300 } : {});
    expect(onlySuspicion(tellsApart(...answers(chance)))).toBe(true);
    expect(tellsApart(...answers(chance, undefined, 18))).toEqual([]);
  });

  it.each<[string, Parameters<typeof answers>[0]]>([
    ["every known address, eleven times", (_s, turn, nth) => (turn < 2 || nth === 3 ? { ms: 287 } : {})],
    ["two of three open requests", (state, turn) => (STATES.indexOf(state) < 3 && turn < 4 ? { ms: 287 } : {})],
    ["one state, three of six", (state, turn) => (state === "sent" && turn < 3 ? { ms: 287 } : {})],
  ])("a clear delay on a steady computer gets no second look that could hide it when it stops: %s", (_what, change) => {
    const first = tellsApart(...answers(change));
    expect(first.join("\n")).toContain("surely slower");
    expect(onlySuspicion(first)).toBe(false);
  });

  it("chance alone: of 400 made-up runs on a busy computer, every sixth answer late, at most 2 % are red in the end", () => {
    let seed = 1;
    const chance = () => { seed = (seed * 48_271) % 2_147_483_647; return seed / 2_147_483_647; };
    const late = (): Partial<Timed> => (chance() < 1 / 6 ? { ms: 250 + 150 * chance() } : {});
    let red = 0;
    let looks = 0;
    for (let run = 0; run < 400; run += 1) {
      const [known, fresh] = answers(late, late, 18);
      const first = tellsApart(Object.fromEntries(STATES.map((state) => [state, known[state].slice(0, 6)])), fresh.slice(0, 30), TRIP);
      if (onlySuspicion(first)) looks += 1;
      if (onlySuspicion(first) ? tellsApart(known, fresh, TRIP).length : first.length) red += 1;
    }
    expect(looks).toBeGreaterThan(20); // it had to decide
    expect(red).toBeLessThanOrEqual(8);
  });

  it("no second look for what no busy computer makes, or for nothing", () => {
    expect(onlySuspicion(tellsApart(...answers()))).toBe(false);
    expect(onlySuspicion(tellsApart(...answers(() => ({ trips: 7, ms: 287 }))))).toBe(false);
    expect(onlySuspicion(tellsApart(...answers((state) => (state === "sent" ? { ms: 206 } : {}))))).toBe(false);
  });

  it("the usual time is the middle one", () => {
    expect(usual([{ ms: 9, trips: 6 }, { ms: 1, trips: 6 }, { ms: 3, trips: 6 }, { ms: 5, trips: 6 }])).toBe(4);
  });
});
