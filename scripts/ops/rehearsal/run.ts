/**
 * YL-080: the rehearsal of the opening day, on this computer only (docs/operations/opening-rehearsal.md).
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts build            the settings the build needs, NAME=value
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts build resting    the same with the forms closed
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts order            every switch in the order it goes on
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts before           the oldest commit that may be put back while the forms are open
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts sender commit|google|ses|sendgrid|other   writes the mail switch of THIS checkout, a throw-away one
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts walk --out <directory> --resting <checkout with the resting build> --other <checkout built with the other sender> --before <checkout of an earlier commit, built with the forms open> [--act <name>] [--scene] [--worker]
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts walk ... --part <name,name>   only these acts, with an exit of their own
 *   pnpm exec tsx scripts/ops/rehearsal/run.ts join --out <directory> <directory of each part ...>   one report and the verdict over all of them
 * The mails go to the sender this checkout was built with: `src/data/mail-provider-switch.ts`.
 * --scene: this computer has a graphics card, so the opening must be the 3D scene. Without it the scene is "not measured here".
 * --worker: the same acts against the Worker builds (`.open-next`) of the four checkouts in the Workers runtime, not `next start`.
 * There is no option for an address: the tool starts the site itself and talks to that process only.
 * Exit 0 passed, 1 red. With --act one act is walked, to look at a fault; the whole is then never "passed".
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Browser } from "@playwright/test";
import { refuseSettingsFiles, startPostgres } from "../load/stand";
import { actClosing, actForms, actHalfSets, actPaths, actStaff } from "./acts";
import { actOneBack } from "./back-act";
import { actMailFaults, actOtherSender } from "./mail-acts";
import { otherThan, type Sender } from "./mailbox";
import { type Act, ACTS, check, joinReports, pathsCsv, type PathRow, type Report, toMarkdown, verdict } from "./record";
import { type Day, openBrowser, openDay } from "./stage";
import { startSteps, within } from "./steps";
import { BUILD, OLDEST_WAY_BACK, orderOf, RESTING_BUILD, STAY_OFF } from "./switches";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const TITLES: Record<(typeof ACTS)[number], string> = {
  paths: "Act 1: the deletion requests", forms: "Act 2: the opening, the count and the business forms", staff: "Act 3: our side",
  closing: "Act 4: closing in the middle of traffic", "half-sets": "Act 5: half of the switches",
  "mail-faults": "Act 6: a mail sender with faults", "other-sender": "Act 7: the other mail sender takes over and hands back",
  "one-back": "Act 8: one version back with open forms, and forward again",
};

type Options = { postgres: string; sender: Sender; browser: Browser | null; resting: readonly string[] | null; /** A build with the other sender. */ other: readonly string[] | null; /** Who that is, when it is not `otherThan`. */ otherSender?: Sender; /** An earlier commit, built with the forms open. */ before: readonly string[] | null; /** The commits both builds must name. */ commits?: readonly [later: string, before: string]; command?: readonly string[]; only?: readonly string[]; scene?: boolean; /** The pages lie ready as files, as on Cloudflare. */ files?: boolean; traces?: string; onAct?: (walked: { acts: Act[]; paths: PathRow[] }) => void; /** Somebody ends the walk from outside. */ stopped?: AbortSignal; /** Of one act, in place of its own. */ limitMs?: number };
/** Of each act, in seconds: far above what it needs (docs/operations/opening-rehearsal.md), far below the end of the job. */
export const LIMITS: Record<(typeof ACTS)[number], number> = { paths: 300, forms: 300, staff: 180, closing: 300, "half-sets": 300, "mail-faults": 240, "other-sender": 240, "one-back": 240 };
/** Every act on a day of its own. An act that breaks off is red with its reason; the others are walked all the same. */
export async function walk({ postgres, sender, browser, resting, other, otherSender, before, commits, command, only = ACTS, scene = false, files = false, traces, onAct, stopped, limitMs }: Options): Promise<{ acts: Act[]; paths: PathRow[] }> {
  const acts: Act[] = [];
  const paths: PathRow[] = [];
  const act = async (id: (typeof ACTS)[number], play: (day: Day) => Promise<Omit<Act, "id" | "title" | "seconds">>) => {
    if (!only.includes(id) || stopped?.aborted) return;
    const from = performance.now();
    const done = (rest: Omit<Act, "id" | "title" | "seconds">) => acts.push({ id, title: TITLES[id], seconds: Math.round((performance.now() - from) / 1_000), ...rest });
    let day: Day | undefined;
    const steps = startSteps();
    const end = () => steps.end("stopped from outside");
    stopped?.addEventListener("abort", end);
    try {
      done(await steps.act(limitMs ?? LIMITS[id] * 1_000, async () => {
        day = await openDay({ name: id.replace("-", "_"), postgres, sender, otherSender, worker: files, command, traces, steps });
        return play(day);
      }));
    } catch (error) {
      const { checks = [], counts = {}, lines = [], notMeasured } = day?.notes ?? {};
      const broke = check("walked to its end", false, error instanceof Error ? error.message.slice(0, 600) : "broke off");
      done({ checks: [broke, ...checks], counts, lines: [...lines, ...day?.log().slice(-10) ?? []], ...(notMeasured ? { notMeasured } : {}) });
    } finally {
      stopped?.removeEventListener("abort", end);
      onAct?.({ acts, paths }); // Before the goodbyes: they take their time, and somebody may be stopping us.
      const left = await day?.close() ?? [];
      if (left.length) acts[acts.length - 1].checks.push(check("what the act opened has ended", false, `still there after 20 s: ${left.join(", ")}`));
    }
    console.log(`${id}: ${acts[acts.length - 1].checks.filter(({ ok }) => !ok).length} red of ${acts[acts.length - 1].checks.length} checks, ${acts[acts.length - 1].seconds} s`);
    onAct?.({ acts, paths });
  };
  if (browser) {
    await act("paths", (day) => actPaths(day, browser, paths));
    await act("forms", (day) => actForms(day, browser, scene, files));
  }
  await act("staff", actStaff);
  await act("closing", (day) => actClosing(day, browser, resting));
  await act("half-sets", actHalfSets);
  await act("mail-faults", actMailFaults);
  await act("other-sender", (day) => actOtherSender(day, other));
  await act("one-back", (day) => actOneBack(day, before, commits));
  return { acts, paths };
}

const SWITCH = "src/data/mail-provider-switch.ts";
const NAMED = /(MAIL_PROVIDER: MailProvider = ")(sendgrid|google|ses)(";)/g;
/** The sender a text of the switch file names; exactly one. */
export function senderIn(text: string): Sender {
  const [found, ...more] = text.matchAll(NAMED);
  if (!found || more.length) throw new Error(`rehearsal: ${SWITCH} names no sender, or several`);
  return found[2] as Sender;
}
export const withSender = (text: string, sender: Sender) => { senderIn(text); return text.replace(NAMED, `$1${sender}$3`); };
const senderOf = (root: string) => senderIn(readFileSync(path.join(root, SWITCH), "utf8"));
const committed = () => {
  const { status, stdout } = spawnSync("git", ["show", `HEAD:${SWITCH}`], { cwd: ROOT, encoding: "utf8" });
  return status === 0 ? senderIn(stdout) : "nothing that can be read";
};
/** Of this checkout only. `commit` changes nothing: the switch stays as it is. */
function setSender(wanted: string | undefined) {
  const now = senderOf(ROOT);
  const sender = wanted === "commit" ? now : wanted === "other" ? otherThan(now) : wanted === "google" || wanted === "ses" || wanted === "sendgrid" ? wanted : null;
  if (!sender) throw new Error("usage: run.ts sender commit|google|ses|sendgrid|other");
  const file = path.join(ROOT, SWITCH);
  if (sender !== now) writeFileSync(file, withSender(readFileSync(file, "utf8"), sender));
  console.log(`mail sender ${sender}, the commit says ${committed()}`);
}

const lines = (settings: Readonly<Record<string, string>>) => Object.entries(settings).map(([name, value]) => `${name}=${value}`).join("\n");

function writeReport(out: string, report: Report) {
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "rehearsal.json"), JSON.stringify(report, null, 2));
  writeFileSync(path.join(out, "rehearsal.md"), toMarkdown(report));
  writeFileSync(path.join(out, "paths.csv"), pathsCsv(report.paths));
}
function conclude(report: Report) {
  const { passed, lost, red, notMeasured } = verdict(report);
  console.log(`${passed ? "PASSED" : "RED"}${report.part ? ` (only ${report.part.join(", ")})` : ""}: ${report.paths.length} paths, ${lost} lost records${notMeasured.map((one) => `; ${one}: not measured here`).join("")}\n${red.map((one) => `- ${one}`).join("\n")}`);
  process.exitCode = passed ? 0 : 1;
}

async function main() {
  const { values, positionals: [what, which, ...more] } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, resting: { type: "string" }, other: { type: "string" }, before: { type: "string" }, act: { type: "string" }, part: { type: "string" }, scene: { type: "boolean" }, worker: { type: "boolean" } } });
  if (what === "build" && (!which || which === "resting")) return console.log(lines(which ? RESTING_BUILD : BUILD));
  if (what === "before") return console.log(OLDEST_WAY_BACK);
  if (what === "sender") return setSender(which);
  if (what === "order") {
    console.log(orderOf(senderOf(ROOT)).map((step, i) => `${i + 1}. ${step.name}${step.needs.length ? ` (first ${step.needs.join(", ")})` : ""}: ${step.why}`).join("\n"));
    return console.log(`Stay off:\n${Object.entries(STAY_OFF).map(([name, why]) => `- ${name}: ${why}`).join("\n")}`);
  }
  if (what === "join" && values.out && which) {
    const report = joinReports([which, ...more].map((one) => JSON.parse(readFileSync(path.join(one, "rehearsal.json"), "utf8")) as Report), process.env.YULA_BUILD_SHA ?? null);
    writeReport(values.out, report);
    return conclude(report);
  }
  const only = values.part?.split(",") ?? (values.act ? [values.act] : undefined);
  if (what !== "walk" || !values.out || (values.act && values.part) || only?.some((id) => !(ACTS as readonly string[]).includes(id))) throw new Error("usage: run.ts build [resting] | order | before | sender commit|google|ses|sendgrid|other | walk --out <directory> --resting <checkout> --other <checkout> --before <checkout> [--act <name> | --part <name,name>] [--scene] [--worker] | join --out <directory> <directory of a part ...>");
  refuseSettingsFiles();
  const buildOf = (root: string) => readFileSync(path.join(root, ".next/BUILD_ID"), "utf8").trim();
  const build = `${values.worker ? "in the Workers runtime, " : ""}build ${buildOf(ROOT)}${values.resting ? `, resting build ${buildOf(values.resting)}` : ""}${values.other ? `, with the other sender ${buildOf(values.other)}` : ""}`;
  // Not the build of --before: every part must say the same here, and only one gets it. Its commit is a check of the act.
  const startOf = (root: string | undefined) => root ? values.worker ? [path.resolve(root, "scripts/ops/load/worker-site.mjs")] : [path.resolve(root, "node_modules/next/dist/bin/next"), "start", path.resolve(root), "-H", "127.0.0.1", "-p"] : null;
  const sender = senderOf(ROOT);
  if (values.resting && senderOf(values.resting) !== sender) throw new Error("rehearsal: the resting build has another mail sender");
  if (values.other && senderOf(values.other) === sender) throw new Error("rehearsal: --other has the same mail sender");
  if (values.before && senderOf(values.before) !== sender) throw new Error("rehearsal: the version before has another mail sender");
  const startedAt = new Date().toISOString();
  const postgres = await within("PostgreSQL", 120_000, startPostgres());
  let browser: Browser | undefined;
  const stop = async () => {
    if (browser) await within("the end of the browser", 20_000, browser.close()).catch(() => {});
    await within("the end of PostgreSQL", 60_000, postgres.stop());
  };
  // The act ends itself first, and its connections with it. PostgreSQL goes last: under open connections every one of them is an error.
  const outside = new AbortController();
  const interrupted = () => {
    outside.abort();
    setTimeout(() => void stop().catch(() => {}).finally(() => process.exit(1)), 40_000).unref();
  };
  // An error outside of every wait. Its name only: a printed error of the database driver can hold the connection.
  const stray = (error: unknown) => {
    console.error(`the rehearsal: ${error instanceof Error ? error.name : "an error"} outside of every step`);
    interrupted();
  };
  process.on("SIGINT", interrupted).on("SIGTERM", interrupted).on("uncaughtException", stray).on("unhandledRejection", stray);
  try {
    browser = await openBrowser(values.scene);
    const out = values.out;
    // After every act: a walk that is stopped leaves what it saw, and says which acts are missing.
    const write = (walked: { acts: Act[]; paths: PathRow[] }) => {
      const report: Report = { startedAt, commit: process.env.YULA_BUILD_SHA ?? null, build, sender: `${sender} (the commit says ${committed()})`, ...(values.part ? { part: only } : {}), ...walked };
      writeReport(out, report);
      return report;
    };
    const report = write(await walk({ postgres: postgres.url, sender, browser, ...(values.worker ? { command: startOf(ROOT)!, files: true } : {}), resting: startOf(values.resting), other: startOf(values.other), ...(values.other ? { otherSender: senderOf(values.other) } : {}), before: startOf(values.before), commits: [process.env.YULA_BUILD_SHA ?? "no YULA_BUILD_SHA", OLDEST_WAY_BACK], scene: values.scene, traces: out, onAct: write, stopped: outside.signal, ...(only ? { only } : {}) }));
    conclude(report);
  } finally {
    await stop();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "the rehearsal failed");
    process.exitCode = 1;
  }).finally(() => process.exit()); // Nothing left over may hold the process.
}
