/**
 * YL-092: is the new state slower than the old one? Both on this one computer, in turns, the order changed from round to round.
 *   pnpm exec tsx scripts/ops/load/compare.ts <scenario> --old <directory> --new <directory> --out <directory> [--rounds 3] [--scale 0.05] [--worker]
 * Both directories are built checkouts with the same `scripts/ops/load/`. Every run is a whole run of `run.ts` there.
 *
 * The rule, written before the first run (docs/operations/load-scenarios.md, "Two commits on one machine"):
 *   Compared are the p50 and the p95 of pages, reads and submissions, new minus old of the same round.
 *   A difference counts from 20 % of the old state's median, and from a tenth of the limit (p95) or a twentieth (p50) on.
 *   slower: the median difference counts, and the new state was behind in every round but at most one of five.
 *   not slower: the median difference does not count, and it counts in at most a third of the rounds.
 *   machine too slow to judge: neither; or a run was stopped, shortened (--scale), was late itself or left a time out; or the old state's
 *   p95 is over twice its limit; or the empty machine was 15 % faster before the runs of one state than of the other.
 *   A new state that loses or doubles something is "wrong", whatever its times are. The limits themselves stay in evaluate.ts
 *   and are shown for every run.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { MAX_CLIENT_LAG_MS, percentile, type RawReport, type RequestClass, type Verdict } from "./evaluate";
import { SCENARIOS } from "./scenarios";

export const STATES = ["old", "new"] as const;
export type State = (typeof STATES)[number];
/** The machine with nothing on it: fixed work on one core, the same on every core at once, and the median of 40 small writes that wait for the disk. */
export type Reference = { oneCoreMs: number; allCoresMs: number; diskMs: number };
export type Run = { round: number; state: State; reference: Reference; load: number; raw: RawReport | null; verdict: Verdict | null };
export type Outcome = "slower" | "not slower" | "machine too slow to judge" | "wrong";
type Row = { name: string; old: number[]; new: number[]; difference: number; counts: number; outcome: Outcome };

/** The order of a round: old first, then new first, and so on. */
export const orderOf = (round: number): readonly State[] => (round % 2 ? STATES : [...STATES].reverse());
const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length ? (sorted[Math.floor(middle)] + sorted[Math.ceil(middle) - 1]) / 2 : NaN;
};

export function compareRuns(runs: readonly Run[], limits: { readP95Ms?: number; writeP95Ms?: number }, rounds: number): { outcome: Outcome; why: string[]; rows: Row[] } {
  const why: string[] = [];
  const wrong: string[] = [];
  const of = (state: State) => runs.filter((run) => run.state === state).sort((a, b) => a.round - b.round);
  for (const state of STATES) {
    if (of(state).map((run) => run.round).join() !== Array.from({ length: rounds }, (_, i) => i + 1).join()) why.push(`the ${state} state has not one run in each of ${rounds} rounds`);
  }
  if (rounds < 3) why.push("a judgement needs three rounds");
  for (const { round, state, raw, verdict } of runs) {
    const run = `round ${round}, ${state}`;
    const bad = verdict?.checks.filter((check) => !check.ok && !check.time).map((check) => check.name) ?? [];
    if (state === "new" && bad.length) wrong.push(`${run}: ${bad.join(", ")}`);
    if (!raw || !verdict) why.push(`${run}: no report`);
    else if (raw.stopped !== null) why.push(`${run}: stopped, ${raw.stopped}`);
    else if (state === "old" && bad.length) why.push(`${run}: ${bad.join(", ")}`);
    if (raw && raw.scale !== 1) why.push(`${run}: a rehearsal, not the whole scenario`);
    if (raw && !((raw.machine?.clientLagP99Ms ?? Infinity) <= MAX_CLIENT_LAG_MS)) why.push(`${run}: the tool itself was late`);
  }
  for (const name of ["oneCoreMs", "allCoresMs"] as const) {
    const [old, fresh] = STATES.map((state) => median(of(state).map((run) => run.reference[name])));
    if (!(Math.max(old, fresh) <= 1.15 * Math.min(old, fresh))) why.push(`the empty machine was not the same for both states (${name}: ${old.toFixed(0)} and ${fresh.toFixed(0)})`);
  }

  const rows: Row[] = [];
  for (const [kind, limit] of [["page", limits.readP95Ms], ["read", limits.readP95Ms], ["write", limits.writeP95Ms]] as const satisfies readonly (readonly [RequestClass, number | undefined])[]) {
    if (limit === undefined) continue;
    for (const [figure, share] of [["p50Ms", 1 / 20], ["p95Ms", 1 / 10]] as const) {
      const [old, fresh] = STATES.map((state) => of(state).map((run) => run.raw?.figures?.[kind]?.[figure] ?? NaN));
      const name = `${kind} ${figure.slice(0, 3)}`;
      const differences = old.map((ms, i) => (fresh[i] ?? NaN) - ms);
      const difference = median(differences);
      const counts = Math.max(0.2 * median(old), share * limit);
      let outcome: Outcome = "machine too slow to judge";
      if (!differences.length || fresh.length !== old.length || differences.some(Number.isNaN)) why.push(`${name}: a time is missing`);
      else if (figure === "p95Ms" && median(old) > 2 * limit) why.push(`${name}: the old state alone takes over twice the limit here`);
      else if (difference > counts && differences.filter((d) => d <= 0).length <= Math.floor(differences.length / 5)) outcome = "slower";
      else if (difference <= counts && differences.filter((d) => d > counts).length <= differences.length / 3) outcome = "not slower";
      else why.push(`${name}: the rounds do not agree`);
      rows.push({ name, old, new: fresh, difference, counts, outcome });
    }
  }
  if (!rows.length) why.push("the scenario has no limit for a time");
  if (wrong.length) return { outcome: "wrong", why: [...wrong, ...why], rows };
  // What a doubtful machine shows is no finding, in either direction.
  if (why.length) return { outcome: "machine too slow to judge", why, rows };
  const slower = rows.filter((row) => row.outcome === "slower");
  return { outcome: slower.length ? "slower" : "not slower", why: slower.map((row) => `${row.name}: ${row.difference.toFixed(0)} ms more, ${row.counts.toFixed(0)} would count`), rows };
}

export function table({ outcome, why, rows }: ReturnType<typeof compareRuns>, runs: readonly Run[], machine: string): string {
  const list = (values: readonly number[]) => values.map((ms) => (Number.isNaN(ms) ? "missing" : ms.toFixed(0))).join(" ");
  return [
    `NEW AGAINST OLD: ${outcome.toUpperCase()}`, ...why.map((line) => `  ${line}`), `machine: ${machine}`, "",
    "time in ms | old, by round | new, by round | median difference | counts from | says",
    ...rows.map((row) => [row.name, list(row.old), list(row.new), row.difference.toFixed(0), row.counts.toFixed(0), row.outcome].join(" | ")), "",
    "round | state | limits | red | one core ms | all cores ms | disk ms | load before",
    ...runs.map((run) => [run.round, run.state, run.verdict?.verdict ?? "no report", run.verdict?.checks.filter((check) => !check.ok).map((check) => `${check.name} ${check.measured}`).join(", ") || "-",
      run.reference.oneCoreMs.toFixed(0), run.reference.allCoresMs.toFixed(0), run.reference.diskMs.toFixed(1), run.load.toFixed(1)].join(" | ")),
  ].join("\n");
}

/** Fixed work: 192 MiB through SHA-256, in pieces, as text that a worker thread can run too. */
const WORK = `const { createHash } = require("node:crypto"); const piece = Buffer.alloc(65_536, 7); const from = performance.now();
  const hash = createHash("sha256"); for (let i = 0; i < 3_072; i += 1) hash.update(piece); hash.digest(); require("node:worker_threads").parentPort.postMessage(performance.now() - from);`;
const work = () => new Promise<number>((resolve, reject) => { new Worker(WORK, { eval: true }).once("message", resolve).once("error", reject); });
export async function measureMachine(directory: string): Promise<Reference> {
  const one = [await work(), await work(), await work()];
  const all = await Promise.all(cpus().map(work));
  const file = path.join(directory, "disk-probe");
  const handle = openSync(file, "w");
  const writes: number[] = [];
  for (let i = 0; i < 40; i += 1) {
    const from = performance.now();
    writeSync(handle, Buffer.alloc(8_192, i));
    fsyncSync(handle);
    writes.push(performance.now() - from);
  }
  closeSync(handle);
  rmSync(file);
  return { oneCoreMs: Math.min(...one), allCoresMs: Math.max(...all), diskMs: percentile(writes, 50)! };
}

/** What both states are measured with must be the same, or the tools are compared and not the states. */
export function toolOf(root: string): string {
  const folder = path.join(root, "scripts/ops/load");
  const hash = createHash("sha256");
  for (const name of readdirSync(folder).sort()) hash.update(name).update(readFileSync(path.join(folder, name)));
  return hash.digest("hex");
}

/** Measuring only: one more round under other conditions, on the same machine. They stand beside the verdict and do not enter it. */
const DAY = { LOAD_ONE_BY_ONE: "1", LOAD_DISTANCE_MS: "2" };
const BESIDE: { name: string; env: Record<string, string>; states: State[] }[] = [
  // The runtime gets a tenth less processor time than it needs while the second and the third group of forms arrive.
  { name: "day, runtime squeezed", env: { ...DAY, LOAD_SQUEEZE: "114-234" }, states: ["old", "new"] },
  { name: "2 ms away, in one trip", env: { LOAD_DISTANCE_MS: "2" }, states: ["new"] },
  { name: "2 ms away, in one trip, second", env: { LOAD_DISTANCE_MS: "2" }, states: ["new"] },
  { name: "2 ms away, in one trip, third", env: { LOAD_DISTANCE_MS: "2" }, states: ["new"] },
];
const LAST_START_MS = 100 * 60_000; // The job ends after 150 minutes, and a job that is cut off keeps no report.
/** The forms of one run: times, what had no answer and what the site said about it. */
function formsOf(folder: string, name: string, state: State): string {
  const report = readdirSync(folder).find((one) => one.endsWith(".json"));
  if (!report) return `${name} | ${state} | no report`;
  const { raw, log } = JSON.parse(readFileSync(path.join(folder, report), "utf8")) as { raw: RawReport; log: Record<string, number> };
  const write = raw.figures?.write;
  const [query, connection] = [raw.separate?.queryMs, raw.separate?.waitMs].map((one) => `${one?.p50Ms?.toFixed(1)}/${one?.p95Ms?.toFixed(1)}`);
  const words = Object.entries(log).filter(([line]) => /timeout|unavailable|uncertain|lost|database/i.test(line)).map(([line, times]) => `${times} x ${line}`).slice(0, 6).join("; ");
  return [name, state, `${write?.ok} of ${write?.requests}`, ...[write?.p50Ms, write?.p95Ms, write?.maxMs].map((ms) => ms?.toFixed(0)), query, connection,
    JSON.stringify(write?.errors ?? {}), raw.stopped ?? "-", words || "-"].join(" | ");
}

async function main() {
  const args = process.argv.slice(2).filter((one) => one !== "--worker");
  const worker = args.length < process.argv.length - 2;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { old: { type: "string" }, new: { type: "string" }, out: { type: "string" }, rounds: { type: "string", default: "3" }, scale: { type: "string", default: "1" } } });
  const scenario = SCENARIOS.find((one) => one.id === positionals[0]);
  const rounds = Number(values.rounds);
  if (!scenario || positionals.length !== 1 || !values.old || !values.new || !values.out || !/^[1-9]$/.test(values.rounds)) {
    throw new Error("usage: compare.ts <scenario> --old <directory> --new <directory> --out <directory> [--rounds 1..9] [--scale 0..1] [--worker]");
  }
  const roots = { old: path.resolve(values.old), new: path.resolve(values.new) };
  const out = path.resolve(values.out);
  if (toolOf(roots.old) !== toolOf(roots.new)) throw new Error("the two checkouts do not have the same scripts/ops/load: copy the new one into the old one before the build");
  mkdirSync(out, { recursive: true });
  const machine = `${cpus()[0]?.model ?? "unknown"}, ${cpus().length} cores`;
  const runs: Run[] = [];
  const from = performance.now();
  const forms = ["conditions | state | forms answered | p50 | p95 | longest, ms | question p50/p95 | connection p50/p95 | errors | stopped | the site's words"];
  const runOne = async (round: number, state: State, name: string, env: Record<string, string>) => {
    // The build and the run before must not weigh on this one. What is left stands in the table.
    for (let i = 0; i < 60 && loadavg()[0] >= 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 5_000));
    const folder = path.join(out, `${scenario.id}-${name.replace(/\W+/g, "-")}-${round}-${state}`);
    mkdirSync(folder);
    const load = loadavg()[0];
    const reference = await measureMachine(folder);
    // The scale goes along as it is; the report then says itself that it was a rehearsal.
    const done = spawnSync(process.execPath, ["--import", "tsx", "scripts/ops/load/run.ts", scenario.id, "--out", folder, "--scale", values.scale, ...(worker ? ["--worker"] : [])],
      { cwd: roots[state], env: { ...process.env, ...env, LOAD_PULSE: path.join(folder, "pulse.jsonl") }, encoding: "utf8", timeout: 45 * 60_000, maxBuffer: 1 << 26 });
    writeFileSync(path.join(folder, "run.txt"), `${done.stdout}${done.stderr}`);
    const report = readdirSync(folder).find((name) => name.endsWith(".json"));
    const { raw, verdict } = report ? JSON.parse(readFileSync(path.join(folder, report), "utf8")) as { raw: RawReport; verdict: Verdict } : { raw: null, verdict: null };
    if (env === DAY) runs.push({ round, state, reference, load, raw, verdict });
    forms.push(formsOf(folder, name, state));
    console.log(`${new Date().toISOString()} ${name}, round ${round}, ${state}: ${verdict?.verdict ?? `no report\n${done.stderr.trim().split("\n").slice(-12).join("\n")}`}`);
  };
  for (let round = 1; round <= rounds; round += 1) for (const state of orderOf(round)) await runOne(round, state, "as judged, the day", DAY);
  for (const { name, env, states } of BESIDE) for (const state of states) {
    if (performance.now() - from > LAST_START_MS) forms.push(`${name} | ${state} | not run, no time left`);
    else await runOne(1, state, name, env);
  }
  console.log(`${forms.join("\n")}\n`);
  const result = compareRuns(runs, scenario.limits, rounds);
  writeFileSync(path.join(out, `${scenario.id}-compared.json`), JSON.stringify({ machine, scale: values.scale, runtime: worker ? "Workers" : "Node", ...result, runs }, null, 2));
  console.log(table(result, runs, machine));
  process.exitCode = result.outcome === "not slower" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "comparison failed");
    process.exitCode = 1;
  });
}
