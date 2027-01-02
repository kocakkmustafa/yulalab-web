/** When the run stops by itself, and the verdict from its figures: no clock, no file, no network. */
import { GOOD, NARROW, STOP } from "./limits";

export type Kind = "page" | "file" | "health";
export type Outcome = "ok" | "server" | "broken" | "timeout" | "wrong" | "legal" | "429" | "1015" | "1102" | "1103";
export type Sample = { step: number; kind: Kind; /** Of the answer, since the start. */ at: number; ms: number; outcome: Outcome; legal?: boolean; path?: string; madeOnDemand?: boolean };

export function percentile(values: readonly number[], share: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]);
}

const REFUSALS = new Set<Outcome>(["429", "1015", "1102", "1103"]);
/** The stop line. `samples` in the order the answers came; the reason of the first point that holds, or null. */
export function stopReason(samples: readonly Sample[], now: number, pages: number, maxPages: number): string | null {
  const refused = samples.find((s) => REFUSALS.has(s.outcome));
  if (refused) return `the host answered ${refused.outcome}`;
  const wrong = samples.find((s) => s.outcome === "legal");
  if (wrong) return `a support or legal page was wrong${wrong.path ? `: ${wrong.path}` : ""}`;
  const recent = samples.filter((s) => s.at > now - STOP.windowMs);
  const unwanted = recent.filter((s) => s.outcome !== "ok").length;
  if (unwanted >= STOP.unwanted) return `${unwanted} unwanted answers within 30 s`;
  const health = samples.filter((s) => s.kind === "health").slice(-STOP.healthInARow);
  if (health.length === STOP.healthInARow && health.every((s) => s.outcome !== "ok")) return "health not ok twice in a row";
  // "p95 over 2 s for 30 s": more than one page in twenty of the last 30 s, and never on one or two pages alone.
  const late = recent.filter((s) => s.kind === "page");
  const slow = late.filter((s) => s.ms > STOP.slowMs).length;
  if (slow >= STOP.slowAtLeast && slow > late.length * 0.05) return "p95 of the pages over 2 s for the last 30 s";
  if (pages >= maxPages) return `${maxPages} pages sent`;
  return null;
}

export type Sender = { processorShare: number; standstillP99Ms: number; standstillMaxMs: number; peakMbit: number; lineMbit: number | null; loadAtStart: number };
export function narrowPlaces(sender: Sender): string[] {
  return [
    sender.processorShare > NARROW.processorShare ? "the sender's processor" : "",
    sender.standstillP99Ms > NARROW.standstillP99Ms ? "the sender's own loop stood still" : "",
    sender.lineMbit !== null && sender.peakMbit > sender.lineMbit * NARROW.lineShare ? "the sender's line" : "",
    sender.loadAtStart >= NARROW.loadAtStart ? "the computer was busy at the start" : "",
  ].filter(Boolean);
}

export type State = "holds" | "red" | "not proven";
export type Check = { name: string; state: State; measured: string };
export type Verdict = { verdict: "passed" | "failed" | "not proven"; why: string[]; checks: Check[] };

type About = { stopped: string | null; shortened: boolean; steps: number; sender: Sender; /** Support and legal pages never read well. */ unread: number };
export function judge(samples: readonly Sample[], { stopped, shortened, steps, sender, unread }: About): Verdict {
  const narrow = narrowPlaces(sender);
  /** A slow time is the site's only when the sender had room and its line is known. */
  const slowState: State = narrow.length || sender.lineMbit === null ? "not proven" : "red";
  const time = (name: string, ok: boolean | null, measured: string): Check => ({ name, measured, state: ok === null ? "not proven" : ok ? "holds" : slowState });
  const errors = samples.filter((s) => s.outcome !== "ok").length;
  const pageMs = (step?: number) => samples.filter((s) => s.kind === "page" && s.outcome === "ok" && (step === undefined || s.step === step)).map((s) => s.ms);
  const p95 = percentile(pageMs(), 0.95);
  const [first, last] = [pageMs(0), pageMs(steps - 1)];
  const before = percentile(first, 0.5);
  const after = percentile(last, 0.5);
  /** Both: so that a few milliseconds on a fast page are no finding. */
  const slower = before !== null && after !== null && after > before * GOOD.aloneAfterTimes && after - before > GOOD.aloneAfterMs;
  const legal = samples.filter((s) => s.legal);
  // A failed read before the steps is an unwanted error, counted above; it says nothing about the words.
  const wrong = legal.filter((s) => s.outcome === "legal" || (s.step >= 0 && s.outcome !== "ok")).length;
  const onDemand = samples.filter((s) => s.madeOnDemand).length;
  const checks: Check[] = [
    { name: "unwanted errors under 0.5 %", measured: `${errors} of ${samples.length}`, state: !samples.length ? "not proven" : errors / samples.length < GOOD.errorShareBelow ? "holds" : "red" },
    time("pages p95 at most 500 ms", p95 === null ? null : p95 <= GOOD.pageP95Ms, `${p95 ?? "none"} ms`),
    {
      name: "support and legal pages word for word", measured: `${wrong} wrong of ${legal.length}${unread ? `, ${unread} pages never read` : ""}`,
      state: wrong ? "red" : legal.length && !unread ? "holds" : "not proven",
    },
    { name: "no page made on demand", measured: `${onDemand}`, state: onDemand ? "red" : samples.length ? "holds" : "not proven" },
    time("one alone afterwards as quick as before", before === null || after === null ? null : !slower,
      `median ${before ?? "none"} ms before, ${after ?? "none"} ms after (p95, shown only: ${percentile(first, 0.95) ?? "none"} and ${percentile(last, 0.95) ?? "none"} ms)`),
  ];
  const why = [
    ...(stopped ? [`stopped: ${stopped}`] : []),
    ...(shortened ? ["a shortened run"] : []),
    ...(narrow.length ? [`narrow: ${narrow.join(", ")}`] : []),
    ...(sender.lineMbit === null ? ["the line was not measured"] : []),
  ];
  const verdict = stopped || checks.some((c) => c.state === "red") ? "failed"
    : shortened || checks.some((c) => c.state === "not proven") ? "not proven" : "passed";
  return { verdict, why, checks };
}
