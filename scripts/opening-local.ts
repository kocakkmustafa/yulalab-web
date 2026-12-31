/**
 * A trial of the checks of the full opening on this computer: the built site with every form on, a database of its own
 * with every migration and pretended mail senders (the stand of the opening rehearsal), all thrown away afterwards.
 * Then the reading and the browser walk run against it. There is no option for another address.
 *
 *   env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) pnpm build
 *   pnpm exec tsx scripts/opening-local.ts [--off NAME=VALUE ...]
 *
 * --off starts the site with another value for one of its settings, to see the checks go red: --off LEADS_ENABLED=0 or
 * --off ALTCHA_ENABLED=0 turns the reading red. Pages are already built, so a switch that only a page reads changes
 * nothing here (STUDIO_ENABLED=false stays green). A name that the site is not given is refused.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { startPostgres } from "./ops/load/stand";
import { senderIn } from "./ops/rehearsal/run";
import { HEALTH_SECRET, openDay } from "./ops/rehearsal/stage";

const ROOT = path.resolve(import.meta.dirname, "..");

const run = (args: string[], env: Record<string, string>) => new Promise<number>((resolve) => {
  spawn("pnpm", ["exec", ...args], { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } }).once("close", (code) => resolve(code ?? 1));
});

async function main(argv: string[]) {
  const off: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = (argv[i] === "--off" ? argv[i + 1] ?? "" : "").split("=");
    if (!name || value === undefined) throw new Error("usage: opening-local.ts [--off NAME=VALUE ...]");
    off[name] = value;
  }
  const postgres = await startPostgres();
  try {
    const sender = senderIn(readFileSync(path.join(ROOT, "src/data/mail-provider-switch.ts"), "utf8"));
    const day = await openDay({ name: "reading", postgres: postgres.url, sender, traces: path.join(ROOT, "test-results") });
    try {
      const unknown = Object.keys(off).filter((name) => !(name in day.on));
      if (unknown.length) throw new Error(`--off: the site is not given ${unknown.join(", ")}`);
      day.storeCompletionKey();
      const site = await day.start(off);
      const reading = await run(["node", "scripts/opening-reading.mjs", site.address], { YULA_HEALTH_SECRET: HEALTH_SECRET });
      const walk = await run(["playwright", "test", "--config", "e2e/opening-day.playwright.config.ts"], { OPENING_URL: site.address });
      console.log(`reading: exit ${reading}; walk: exit ${walk}`);
      return reading || walk;
    } finally {
      await day.close();
    }
  } finally {
    await postgres.stop();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => { console.error(error instanceof Error ? error.message : "the trial failed"); process.exit(1); },
);
