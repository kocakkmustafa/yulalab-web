/**
 * YL-092: is the new state slower than the old one? Both on this one computer, in turns, the order changed from round to round.
 *   pnpm exec tsx scripts/ops/load/compare.ts <scenario> --old <directory> --new <directory> --out <directory> [--rounds 5] [--scale 0.05] [--worker]
 *   pnpm exec tsx scripts/ops/load/compare.ts <scenario> --again <scenario>-compared.json     the runs of then, judged by the rule of now
 * Both directories are built checkouts with the same `scripts/ops/load/`. Every run is a whole run of `run.ts` there.
 *
 * The rule (docs/operations/load-scenarios.md, "Two commits on one machine"). "Not slower" is a claim and needs its own proof;
 * what is neither proven slower nor proven not slower is "not decided".
 *   Compared are the p50 and the p95 of pages, reads and submissions, new minus old of the same round.
 *   A difference counts from 20 % of the old state's median, and from a tenth of the limit (p95) or a twentieth (p50) on.
 *   slower: the median difference counts, and the new state was behind in every round but at most one of five. Three rounds are enough.
 *   not slower: five rounds or more (were the true difference one that counts, all five would stay below it by chance in 1 of 32
 *   cases; with three rounds in 1 of 8); the difference counts in NO round; the rounds of one state lie no further apart than what
 *   counts; the old state keeps its own limit here; and the new state is not behind in every round by half of what counts or more.
 *   not decided: everything else, with the reason. Also, whatever the times say: a run was stopped, shortened (--scale), was late
 *   itself or left a time out; the old state's p95 is over twice its limit; the computer was not quiet before a run; or the empty
 *   machine was not the same before the two runs of a round.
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
export type Outcome = "slower" | "not slower" | "not decided" | "wrong";
type Row = { name: string; old: number[]; new: number[]; difference: number; counts: number; outcome: Outcome; open?: string };

/** So many rounds "not slower" needs; "slower" needs three. */
export const ROUNDS_FOR_NOT_SLOWER = 5;
/** From this load on `main` waits before a run, and a run that began all the same decides nothing. */
const BUSY = 2;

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
  for (const run of runs) if (!(run.load < BUSY)) why.push(`round ${run.round}, ${run.state}: the computer was not quiet before it (load ${run.load.toFixed(1)})`);
  for (const old of of("old")) {
    const fresh = of("new").find((run) => run.round === old.round);
    if (!fresh) continue;
    // The disk answers in fractions of a millisecond, where a tenth more or less says nothing.
    for (const [name, times, least] of [["oneCoreMs", 1.15, 0], ["allCoresMs", 1.15, 0], ["diskMs", 1.5, 0.5]] as const) {
      const [low, high] = [old.reference[name], fresh.reference[name]].sort((a, b) => a - b);
      if (!(high <= times * low || high - low <= least)) why.push(`round ${old.round}: the empty machine was not the same for both states (${name}: ${old.reference[name].toFixed(1)} and ${fresh.reference[name].toFixed(1)})`);
    }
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
      const behind = differences.filter((d) => d > 0).length >= differences.length - Math.floor(differences.length / 5);
      const apart = Math.max(...[old, fresh].map((values) => Math.max(...values) - Math.min(...values)));
      let outcome: Outcome = "not decided";
      let open: string | undefined;
      if (!differences.length || fresh.length !== old.length || differences.some(Number.isNaN)) why.push(`${name}: a time is missing`);
      else if (figure === "p95Ms" && median(old) > 2 * limit) {
        open = "the old state alone takes over twice the limit here";
        why.push(`${name}: ${open}`);
      }
      else if (difference > counts && behind) outcome = "slower";
      else if (figure === "p95Ms" && median(old) > limit) open = "the machine is too slow, the old state alone misses the limit here";
      else if (differences.some((d) => d > counts)) open = `behind by more than what counts in ${differences.filter((d) => d > counts).length} of ${differences.length} rounds`;
      else if (behind && difference >= counts / 2) open = "behind again and again, though by less than what counts";
      else if (apart > counts) open = `the rounds of one state lie ${apart.toFixed(0)} ms apart`;
      else if (rounds < ROUNDS_FOR_NOT_SLOWER) open = `${rounds} rounds are too few, "not slower" needs ${ROUNDS_FOR_NOT_SLOWER}`;
      else outcome = "not slower";
      rows.push({ name, old, new: fresh, difference, counts, outcome, ...(open ? { open } : {}) });
    }
  }
  if (!rows.length) why.push("the scenario has no limit for a time");
  if (wrong.length) return { outcome: "wrong", why: [...wrong, ...why], rows };
  // What a doubtful machine shows is no finding, in either direction.
  if (why.length) return { outcome: "not decided", why, rows };
  const slower = rows.filter((row) => row.outcome === "slower");
  if (slower.length) return { outcome: "slower", why: slower.map((row) => `${row.name}: ${row.difference.toFixed(0)} ms more, ${row.counts.toFixed(0)} would count`), rows };
  const undecided = rows.filter((row) => row.open);
  return { outcome: undecided.length ? "not decided" : "not slower", why: undecided.map((row) => `${row.name}: ${row.open}`), rows };
}

export function table({ outcome, why, rows }: ReturnType<typeof compareRuns>, runs: readonly Run[], machine: string): string {
  const list = (values: readonly number[]) => values.map((ms) => (Number.isNaN(ms) ? "missing" : ms.toFixed(0))).join(" ");
  return [
    `NEW AGAINST OLD: ${outcome.toUpperCase()}`, ...why.map((line) => `  ${line}`), `machine: ${machine}`, "",
    "time in ms | old, by round | new, by round | median difference | counts from | says",
    ...rows.map((row) => [row.name, list(row.old), list(row.new), row.difference.toFixed(0), row.counts.toFixed(0), row.open ? `${row.outcome}: ${row.open}` : row.outcome].join(" | ")), "",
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

async function main() {
  const args = process.argv.slice(2).filter((one) => one !== "--worker");
  const worker = args.length < process.argv.length - 2;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { old: { type: "string" }, new: { type: "string" }, out: { type: "string" }, again: { type: "string" }, rounds: { type: "string", default: "5" }, scale: { type: "string", default: "1" } } });
  const scenario = SCENARIOS.find((one) => one.id === positionals[0]);
  const rounds = Number(values.rounds);
  if (scenario && positionals.length === 1 && values.again && !values.old && !values.new && !values.out && !worker) {
    const { machine, runs } = JSON.parse(readFileSync(values.again, "utf8")) as { machine: string; runs: Run[] };
    if (runs.some((run) => run.raw && run.raw.scenario !== scenario.id)) throw new Error("these runs are of another scenario");
    const result = compareRuns(runs, scenario.limits, Math.max(0, ...runs.map((run) => run.round)));
    console.log(table(result, runs, machine));
    process.exitCode = result.outcome === "not slower" ? 0 : 1;
    return;
  }
  if (!scenario || positionals.length !== 1 || values.again !== undefined || !values.old || !values.new || !values.out || !/^[1-9]$/.test(values.rounds)) {
    throw new Error("usage: compare.ts <scenario> --old <directory> --new <directory> --out <directory> [--rounds 1..9] [--scale 0..1] [--worker], or: compare.ts <scenario> --again <file>");
  }
  const roots = { old: path.resolve(values.old), new: path.resolve(values.new) };
  const out = path.resolve(values.out);
  if (toolOf(roots.old) !== toolOf(roots.new)) throw new Error("the two checkouts do not have the same scripts/ops/load: copy the new one into the old one before the build");
  mkdirSync(out, { recursive: true });
  const machine = `${cpus()[0]?.model ?? "unknown"}, ${cpus().length} cores`;
  const runs: Run[] = [];
  for (let round = 1; round <= rounds; round += 1) for (const state of orderOf(round)) {
    // The build and the run before must not weigh on this one. What is left stands in the table.
    for (let i = 0; i < 60 && loadavg()[0] >= BUSY; i += 1) await new Promise((resolve) => setTimeout(resolve, 5_000));
    const folder = path.join(out, `${scenario.id}-${round}-${state}`);
    mkdirSync(folder);
    const load = loadavg()[0];
    const reference = await measureMachine(folder);
    // The scale goes along as it is; the report then says itself that it was a rehearsal.
    const done = spawnSync(process.execPath, ["--import", "tsx", "scripts/ops/load/run.ts", scenario.id, "--out", folder, "--scale", values.scale, ...(worker ? ["--worker"] : [])],
      { cwd: roots[state], encoding: "utf8", timeout: 45 * 60_000, maxBuffer: 1 << 26 });
    writeFileSync(path.join(folder, "run.txt"), `${done.stdout}${done.stderr}`);
    const report = readdirSync(folder).find((name) => name.endsWith(".json"));
    const { raw, verdict } = report ? JSON.parse(readFileSync(path.join(folder, report), "utf8")) as { raw: RawReport; verdict: Verdict } : { raw: null, verdict: null };
    runs.push({ round, state, reference, load, raw, verdict });
    console.log(`${new Date().toISOString()} round ${round}, ${state}: ${verdict?.verdict ?? `no report\n${done.stderr.trim().split("\n").slice(-12).join("\n")}`}`);
  }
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
