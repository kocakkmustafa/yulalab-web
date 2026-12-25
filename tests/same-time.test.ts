import { describe, expect, it } from "vitest";
import { tellsApart, type Timed } from "./helpers/same-time";

/** The rule behind "takes the same time for a known address as for a new one" (request-foreign), on made-up answers. */
const TRIP = 40;
const STATES = ["queued", "sent", "verified", "completed", "expired"];
/** Six answers per state and thirty for new addresses, as the test takes them; `change` moves single known ones. */
function answers(change: (state: string, turn: number, nth: number) => Partial<Timed> = () => ({}), fresh: (nth: number) => Partial<Timed> = () => ({})) {
  let nth = 0;
  const known = Object.fromEntries(STATES.map((state) => [state, Array.from({ length: 6 }, (_, turn): Timed => {
    nth += 1;
    return { ms: 245 + (nth % 4), trips: 6, ...change(state, turn, nth) };
  })]));
  return [known, Array.from({ length: 30 }, (_, i): Timed => ({ ms: 245 + (i % 4), trips: 6, ...fresh(i) })), TRIP] as const;
}

describe("what the time of an answer gives away", () => {
  it.each<[string, Parameters<typeof answers>]>([
    ["nothing at all", []],
    ["one lucky answer, a trip faster", [(_s, _t, nth) => (nth === 8 ? { ms: 206 } : {})]],
    ["a busy computer: every fifth answer late, of both kinds", [(_s, _t, nth) => (nth % 5 ? {} : { ms: 390 }), (i) => (i % 5 ? {} : { ms: 420 })]],
    ["a very busy computer: two of three answers late, by different times", [(_s, turn, nth) => (turn % 3 ? { ms: 270 + 7 * nth } : {}), (i) => (i % 3 ? { ms: 275 + 5 * i } : {})]],
  ])("sees nothing: %s", (_what, made) => {
    expect(tellsApart(...answers(...made))).toEqual([]);
  });

  it.each<[string, string, Parameters<typeof answers>]>([
    ["one single answer with a question less, at the usual time", "trips", [(_s, _t, nth) => (nth === 8 ? { trips: 5 } : {})]],
    ["one new address with a question more", "trips", [undefined, (i) => (i === 3 ? { trips: 7 } : {})]],
    ["one state always faster", "early", [(state) => (state === "sent" ? { ms: 206 } : {})]],
    ["one state always slower", "late: expired", [(state) => (state === "expired" ? { ms: 287 } : {})]],
    ["one state faster in a third of the cases", "early", [(state, turn) => (state === "sent" && turn % 3 === 0 ? { ms: 206 } : {})]],
    ["every known address faster in a third of the cases", "early", [(_s, turn) => (turn % 3 === 0 ? { ms: 206 } : {})]],
    ["every known address slower in a third of the cases", "late: known", [(_s, turn) => (turn % 3 === 0 ? { ms: 287 } : {})]],
    ["new addresses faster in a third of the cases", "early", [undefined, (i) => (i % 3 === 0 ? { ms: 206 } : {})]],
    ["new addresses always slower", "late: known", [undefined, () => ({ ms: 287 })]],
  ])("sees %s", (_what, reason, made) => {
    expect(tellsApart(...answers(...made)).join("\n")).toContain(reason);
  });
});
