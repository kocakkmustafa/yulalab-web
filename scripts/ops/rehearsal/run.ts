/**
 * YL-080: the rehearsal of the opening day, on this computer only (docs/operations/opening-rehearsal.md).
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts build            the settings the build needs, NAME=value
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts build resting    the same with the forms closed
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts order            every switch in the order it goes on
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts walk --out <directory> --resting <checkout with the resting build> [--act <name>] [--scene]
 * --scene: this computer has a graphics card, so the opening must be the 3D scene. Without it the scene is "not measured here".
 * There is no option for an address: the tool starts the site itself and talks to that process only.
 * Exit 0 passed, 1 red. With --act one act is walked, to look at a fault; the whole is then never "passed".
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Browser } from "@playwright/test";
import { refuseSettingsFiles, startPostgres } from "../load/stand";
import { actClosing, actForms, actHalfSets, actPaths, actStaff } from "./acts";
import { type Act, ACTS, check, pathsCsv, type PathRow, type Report, toMarkdown, verdict } from "./record";
import { type Day, openBrowser, openDay } from "./stage";
import { BUILD, ORDER, RESTING_BUILD, STAY_OFF } from "./switches";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const TITLES: Record<(typeof ACTS)[number], string> = {
  paths: "Act 1: the deletion requests", forms: "Act 2: the opening, the count and the business forms", staff: "Act 3: our side",
  closing: "Act 4: closing in the middle of traffic", "half-sets": "Act 5: half of the switches",
};

type Options = { postgres: string; browser: Browser | null; resting: readonly string[] | null; command?: readonly string[]; only?: readonly string[]; scene?: boolean; traces?: string; onAct?: (walked: { acts: Act[]; paths: PathRow[] }) => void };
/** Every act on a day of its own. An act that breaks off is red with its reason; the others are walked all the same. */
export async function walk({ postgres, browser, resting, command, only = ACTS, scene = false, traces, onAct }: Options): Promise<{ acts: Act[]; paths: PathRow[] }> {
  const acts: Act[] = [];
  const paths: PathRow[] = [];
  const act = async (id: (typeof ACTS)[number], play: (day: Day) => Promise<Omit<Act, "id" | "title" | "seconds">>) => {
    if (!only.includes(id)) return;
    const from = performance.now();
    const done = (rest: Omit<Act, "id" | "title" | "seconds">) => acts.push({ id, title: TITLES[id], seconds: Math.round((performance.now() - from) / 1_000), ...rest });
    let day: Day | undefined;
    try {
      day = await openDay({ name: id.replace("-", "_"), postgres, command, traces });
      done(await play(day));
    } catch (error) {
      done({ checks: [check("walked to its end", false, error instanceof Error ? error.message.slice(0, 400) : "broke off")], counts: {}, lines: day?.log().slice(-10) ?? [] });
    } finally {
      await day?.close();
    }
    console.log(`${id}: ${acts[acts.length - 1].checks.filter(({ ok }) => !ok).length} red of ${acts[acts.length - 1].checks.length} checks, ${acts[acts.length - 1].seconds} s`);
    onAct?.({ acts, paths });
  };
  if (browser) {
    await act("paths", (day) => actPaths(day, browser, paths));
    await act("forms", (day) => actForms(day, browser, scene));
  }
  await act("staff", actStaff);
  await act("closing", (day) => actClosing(day, browser, resting));
  await act("half-sets", actHalfSets);
  return { acts, paths };
}

const lines = (settings: Readonly<Record<string, string>>) => Object.entries(settings).map(([name, value]) => `${name}=${value}`).join("\n");

async function main() {
  const { values, positionals: [what, which] } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, resting: { type: "string" }, act: { type: "string" }, scene: { type: "boolean" } } });
  if (what === "build" && (!which || which === "resting")) return console.log(lines(which ? RESTING_BUILD : BUILD));
  if (what === "order") {
    console.log(ORDER.map((step, i) => `${i + 1}. ${step.name}${step.needs.length ? ` (first ${step.needs.join(", ")})` : ""}: ${step.why}`).join("\n"));
    return console.log(`Stay off:\n${Object.entries(STAY_OFF).map(([name, why]) => `- ${name}: ${why}`).join("\n")}`);
  }
  if (what !== "walk" || !values.out || (values.act && !(ACTS as readonly string[]).includes(values.act))) throw new Error("usage: run.ts build [resting] | order | walk --out <directory> --resting <checkout> [--act <name>] [--scene]");
  refuseSettingsFiles();
  const buildOf = (root: string) => readFileSync(path.join(root, ".next/BUILD_ID"), "utf8").trim();
  const build = `build ${buildOf(ROOT)}${values.resting ? `, resting build ${buildOf(values.resting)}` : ""}`;
  const resting = values.resting ? [path.resolve(values.resting, "node_modules/next/dist/bin/next"), "start", path.resolve(values.resting), "-H", "127.0.0.1", "-p"] : null;
  const startedAt = new Date().toISOString();
  const postgres = await startPostgres();
  let browser: Browser | undefined;
  const stop = async () => { await browser?.close().catch(() => {}); await postgres.stop(); };
  const interrupted = () => void stop().finally(() => process.exit(1));
  process.once("SIGINT", interrupted).once("SIGTERM", interrupted);
  try {
    browser = await openBrowser(values.scene);
    const out = values.out;
    mkdirSync(out, { recursive: true });
    // After every act: a walk that is stopped leaves what it saw, and says which acts are missing.
    const write = (walked: { acts: Act[]; paths: PathRow[] }) => {
      const report: Report = { startedAt, commit: process.env.YULA_BUILD_SHA ?? null, build, ...walked };
      writeFileSync(path.join(out, "rehearsal.json"), JSON.stringify(report, null, 2));
      writeFileSync(path.join(out, "rehearsal.md"), toMarkdown(report));
      writeFileSync(path.join(out, "paths.csv"), pathsCsv(report.paths));
      return report;
    };
    const report = write(await walk({ postgres: postgres.url, browser, resting, scene: values.scene, traces: out, onAct: write, ...(values.act ? { only: [values.act] } : {}) }));
    const { passed, lost, red, notMeasured } = verdict(report);
    console.log(`${passed ? "PASSED" : "RED"}: ${report.paths.length} paths, ${lost} lost records${notMeasured.map((one) => `; ${one}: not measured here`).join("")}\n${red.map((one) => `- ${one}`).join("\n")}`);
    process.exitCode = passed ? 0 : 1;
  } finally {
    process.off("SIGINT", interrupted).off("SIGTERM", interrupted);
    await stop();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "the rehearsal failed");
    process.exitCode = 1;
  }).finally(() => process.exit()); // Nothing left over may hold the process.
}
