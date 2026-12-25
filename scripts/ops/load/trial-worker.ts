/**
 * YL-092: lays the finished Worker build of this checkout into a folder of its own, ready to be deployed BY A PERSON as the
 * trial's Worker and as no other. It signs in nowhere, deploys nothing and holds no secret: the access to the database lies in the
 * Hyperdrive configuration, everything else is made up. docs/operations/load-scenarios.md, "On the host".
 *   pnpm exec tsx scripts/ops/load/trial-worker.ts <new folder> --hyperdrive <id> --database <name> --schema <name> --intake-role <name> [--region <provider:region>]
 *
 * What differs from the day: the name; no guard of the production profile, which would refuse every other name; a workers.dev address;
 * the request limit and the proof of work are off; one database access, so no mail run and no count; the mail settings are made up,
 * because the data request form does not open without any. The region is asked for only when the committed profile names none.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { MAIL_PROVIDER } from "../../../src/data/mail-provider-switch";
import { copyBuild } from "../../cloudflare-local.mjs";
import { startBoxes } from "../rehearsal/mailbox";
import { siteSettings } from "./stand";
import { TRIAL_WORKER } from "./target";
import { HEALTH_SECRET } from "./trial";
import { TRIAL_SCHEMA } from "./trial-database";

type Config = Record<string, unknown> & { vars?: Record<string, string>; placement?: unknown };
export type TrialPlace = { hyperdrive: string; database: string; schema: string; intakeRole: string; region?: string };
/** What the build itself was made with, and the demo pages. Every other line of the committed profile belongs to the real site. */
const OF_THE_BUILD = /^(NEXT_PUBLIC_[A-Z0-9_]+|[A-Z]+_DEMO_ENABLED)$/;
/** The settings of the stand that a trial takes over. */
const FROM_THE_STAND = /^(DATA_REQUEST_TOKEN_CURRENT_(KEY_ID|SECRET)|SENDGRID_(API_KEY|TEMPLATE_[A-Z_]+)|MAIL_GOOGLE_(KEY|USER)|YULA_(MAIL_FROM|FROM_NAME|REPLY_TO|LEADS_INTERNAL_ADDRESS))$/;

export function trialConfig(committed: Config, place: TrialPlace, mail: Record<string, string>): Config {
  const { hyperdrive, database, schema, intakeRole, region } = place;
  if (!/^[0-9a-f]{32}$/.test(hyperdrive)) throw new Error("--hyperdrive is the id of the trial's configuration: 32 of 0-9 and a-f");
  for (const [name, value] of Object.entries({ database, schema, "intake-role": intakeRole })) if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error(`--${name} is not a plain name`);
  if (!TRIAL_SCHEMA.test(schema)) throw new Error("--schema is not the one of a trial (load_trial_...)");
  if (Boolean(committed.placement) === Boolean(region)) throw new Error(committed.placement ? "the committed profile names the place already: leave --region out" : "the committed profile names no place: --region is needed");
  if (region && !/^(aws|gcp|azure):[a-z0-9-]+$/.test(region)) throw new Error("--region looks like aws:eu-central-1");
  // build: the guard of the production profile. routes and the like cannot come along either: only what is named here does.
  const kept = Object.fromEntries(["main", "find_additional_modules", "base_dir", "rules", "compatibility_date", "compatibility_flags", "assets", "limits"].filter((name) => name in committed).map((name) => [name, committed[name]]));
  const stand = siteSettings({ url: "postgres://hyperdrive.invalid/none", schema, role: { intake: intakeRole, mail: "-", purge: "-", tally: "-" } }, "").base;
  return {
    ...kept, name: TRIAL_WORKER, workers_dev: true, preview_urls: false, placement: committed.placement ?? { region },
    hyperdrive: [{ binding: "YULA_INTAKE_HYPERDRIVE", id: hyperdrive }],
    vars: {
      ...Object.fromEntries(Object.entries(committed.vars ?? {}).filter(([name]) => OF_THE_BUILD.test(name))),
      ...Object.fromEntries(Object.entries({ ...stand, ...mail }).filter(([name]) => FROM_THE_STAND.test(name))),
      LEADS_ENABLED: "1", REQUEST_GATE_ENABLED: "0", ALTCHA_ENABLED: "0", YULA_HEALTH_SECRET: HEALTH_SECRET,
      YULA_DATABASE_SCHEMA: schema, YULA_INTAKE_DATABASE_URL: `postgres://${intakeRole}@hyperdrive.invalid/${database}`,
    },
  };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { hyperdrive: { type: "string" }, database: { type: "string" }, schema: { type: "string" }, "intake-role": { type: "string" }, region: { type: "string" } } });
  const { hyperdrive, database, schema, "intake-role": intakeRole, region } = values;
  if (positionals.length !== 1 || !hyperdrive || !database || !schema || !intakeRole) throw new Error("usage: trial-worker.ts <new folder> --hyperdrive <id> --database <name> --schema <name> --intake-role <name> [--region <provider:region>]");
  const folder = path.resolve(positionals[0]);
  if (existsSync(folder)) throw new Error("the folder is there already: name a new one");
  const baked = readFileSync(path.resolve(import.meta.dirname, "../../../.open-next/cloudflare/next-env.mjs"), "utf8");
  if (baked.replace(/export const \w+ = \{\};?/g, "").trim()) throw new Error("the build holds settings of an .env file; build again without it");
  const boxes = await startBoxes(() => {}); // Only for the made-up settings in the form the build's sender asks for.
  const mail = boxes[MAIL_PROVIDER].settings;
  await Promise.all([boxes.google.stop(), boxes.sendgrid.stop()]);
  copyBuild(folder, { profile: "production" });
  const file = path.join(folder, "wrangler.json");
  writeFileSync(file, JSON.stringify(trialConfig(JSON.parse(readFileSync(file, "utf8")) as Config, { hyperdrive, database, schema, intakeRole, region }, mail), null, 2));
  // A page that lies ready as a file never reaches the Worker; the trial has to know it from one made on demand.
  appendFileSync(path.join(folder, ".open-next/assets/_headers"), "\n/*\n  x-nextjs-cache: HIT\n");
  console.log(`READY for a person to deploy, as ${TRIAL_WORKER} and nothing else: ${file}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "trial Worker not laid out");
    process.exitCode = 1;
  });
}
