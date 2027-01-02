/**
 * The reading run from the command line (docs/operations/page-reading.md).
 *   pnpm exec tsx scripts/ops/page-reading/run.ts --out <directory> [--port 3000] [--line <Mbit/s>] [--scale 0..1]
 *   pnpm exec tsx scripts/ops/page-reading/run.ts --out <directory> --public --line <Mbit/s>
 * Ctrl-C stops at once. One run only.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { judge, type Verdict } from "./judge";
import { RAMP_SECONDS, type Step, STEPS } from "./limits";
import { createRun, type Run } from "./sender";
import { localTarget, publicTarget, RefusedError, type Target } from "./target";

const ROOT = path.resolve(import.meta.dirname, "../../..");

export function readArguments(args: readonly string[]) {
  const { values } = parseArgs({
    args: [...args], strict: true, allowPositionals: false,
    options: { out: { type: "string" }, port: { type: "string" }, public: { type: "boolean", default: false }, line: { type: "string" }, scale: { type: "string", default: "1" } },
  });
  const scale = Number(values.scale);
  const line = values.line === undefined ? null : Number(values.line);
  if (!values.out) throw new RefusedError("--out <directory outside the repository> is needed");
  if (!(scale > 0 && scale <= 1)) throw new RefusedError("--scale only shortens: above 0, at most 1");
  if (line !== null && !(line > 0)) throw new RefusedError("--line is the measured line in Mbit/s");
  if (values.public && values.port !== undefined) throw new RefusedError("the public site has no port to name");
  return { out: values.out, port: Number(values.port ?? 3000), public: values.public, line, scale };
}

/** The report never goes into the repository; a link into it counts as well. */
export function outsideRepository(out: string, root = ROOT): string {
  const real = (target: string): string => {
    try { return realpathSync(target); } catch { const up = path.dirname(target); return up === target ? target : path.join(real(up), path.basename(target)); }
  };
  const folder = real(path.resolve(out));
  const from = path.relative(real(root), folder);
  if (!from.startsWith(`..${path.sep}`) && from !== ".." && !path.isAbsolute(from)) throw new RefusedError("the report goes outside the repository");
  return folder;
}

export const shorten = (one: Step, scale: number): Step =>
  one.seconds === undefined ? { ...one, pages: Math.ceil(one.pages * Math.min(scale, 1)) } : { ...one, seconds: one.seconds * Math.min(scale, 1) };

export function text(target: Target, result: Run, verdict: Verdict): string {
  const { sender } = result;
  return [
    `${verdict.verdict.toUpperCase()}${verdict.why.length ? ` (${verdict.why.join("; ")})` : ""}`,
    `target: ${target.public ? "the public site" : "this computer"}`,
    ...verdict.checks.map((c) => `${c.state === "holds" ? "ok        " : c.state === "red" ? "RED       " : "not proven"} ${c.name}: ${c.measured}`),
    "",
    ...result.steps.map((s) => `${s.name}: ${s.seconds} s, ${s.pages} pages of ${s.requests} requests, p50 ${s.p50 ?? "-"} / p95 ${s.p95 ?? "-"} / p99 ${s.p99 ?? "-"} ms, errors ${Object.entries(s.errors).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`),
    "",
    `pages sent: ${result.pagesSent}; legal and support pages kept: ${result.legalPagesKept}`,
    `visitors open at once: ${result.visitorsAtOnce}; requests open at once: ${result.requestsAtOnce}`,
    `sender: processor ${Math.round(sender.processorShare * 100)} % of one core, loop standstill p99 ${sender.standstillP99Ms} ms (most ${sender.standstillMaxMs} ms), received at most ${sender.peakMbit} Mbit/s of ${sender.lineMbit ?? "an unmeasured line"}, load at start ${sender.loadAtStart}`,
    `stopped: ${result.stopped ?? "no"}`,
  ].join("\n");
}

async function main() {
  const args = readArguments(process.argv.slice(2));
  const out = outsideRepository(args.out);
  const target = args.public
    ? await publicTarget({
      env: process.env, isTerminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
      ask: async (question) => {
        const line = createInterface({ input: process.stdin, output: process.stdout });
        try { return await line.question(question); } finally { line.close(); }
      },
    })
    : localTarget(args.port);
  mkdirSync(out, { recursive: true });
  const { run, stop } = createRun(target, {
    steps: STEPS.map((one) => shorten(one, args.scale)), rampSeconds: RAMP_SECONDS * args.scale, lineMbit: args.line,
  });
  process.on("SIGINT", () => stop("stopped by hand")).on("SIGTERM", () => stop("stopped by hand"));
  const startedAt = new Date().toISOString();
  const result = await run();
  const verdict = judge(result.samples, { stopped: result.stopped, shortened: args.scale < 1, steps: STEPS.length, sender: result.sender, unread: result.legalPagesUnread });
  const file = path.join(out, `page-reading-${startedAt.replaceAll(":", "")}`);
  const report = text(target, result, verdict);
  writeFileSync(`${file}.json`, JSON.stringify({ startedAt, node: process.version, public: target.public, scale: args.scale, verdict, ...result }, null, 2));
  writeFileSync(`${file}.txt`, `${report}\n`);
  console.log(`${report}\n${file}.json`);
  process.exitCode = verdict.verdict === "passed" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "page reading failed");
    process.exitCode = 1;
  });
}
