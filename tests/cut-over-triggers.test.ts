import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findTriggers, OUTSIDE, TRIGGERS, triggerProblems, triggerTable } from "../scripts/ops/cut-over-triggers.mjs";

/* YL-045: every timer and trigger is on the list of the day. A new one, in any spelling, is red until somebody decides. */
type Row = Record<"id" | "after" | "what" | "off" | "seen" | "back", string>;
const root = path.resolve(import.meta.dirname, "..");

it("the list and the checkout agree", () => {
  expect(triggerProblems(root)).toEqual([]);
});

it("every row says what it does, how it is stopped, how that is seen and how it comes back", () => {
  for (const row of [...TRIGGERS, ...OUTSIDE] as unknown as (Row & { name?: string })[]) {
    for (const key of ["after", "off", "seen", "back"] as const) expect(row[key], `${row.id ?? row.name} ${key}`).toBeTruthy();
    expect(["keeps", "opens", "off"]).toContain(row.after);
  }
});

it("both timers of the old host are off, and each has a successor", () => {
  const after = Object.fromEntries((TRIGGERS as unknown as Row[]).map((r) => [r.id, r.after]));
  expect(after["netlify/functions/mail-drain.ts · timer 0 * * * *"]).toBe("off");
  expect(after["netlify/functions/purge-daily.ts · timer 0 1 * * *"]).toBe("off");
  expect(after["workers/mail-trigger/wrangler.jsonc · timer */5 * * * *"]).toBe("opens");
  expect(after["workers/purge/wrangler.jsonc · timer 0 1 * * *"]).toBe("keeps");
});

it("the table names file and line", () => {
  const table = triggerTable(root) as string;
  expect(table).toMatch(/`netlify\/functions\/purge-daily\.ts:\d+` timer 0 1 \* \* \*/);
  expect(table.split("\n")).toHaveLength(2 + findTriggers(root).length + OUTSIDE.length);
});

describe("a new trigger is red", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "yl045-t-"));
    for (const part of ["netlify", "netlify.toml", "workers", ".github/workflows", "wrangler.jsonc", "wrangler.production.jsonc"]) cpSync(path.join(root, part), path.join(dir, part), { recursive: true });
    expect(triggerProblems(dir)).toEqual([]);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each<[string, string, string, RegExp]>([
    ["a workflow timer", ".github/workflows/new.yml", "on:\n  schedule:\n    - cron: '5 5 * * *'\n", /new\.yml · timer 5 5 \* \* \* is not on the list/],
    ["the same in one line", ".github/workflows/new.yaml", 'on: { schedule: [{ cron: "5 5 * * *" }] }\n', /new\.yaml · timer 5 5 \* \* \*/],
    ["a timer below the root", ".github/actions/x/new.yml", "on:\n  schedule:\n  - cron: 5 5 * * *\n", /timer 5 5 \* \* \*/],
    ["a prepared timer", ".github/workflows/new.yml", "on:\n  workflow_dispatch:\n  # schedule:\n  #   - cron: '5 5 * * *'\n", /prepared timer 5 5 \* \* \*/],
    ["a call from outside", ".github/workflows/new.yml", "on:\n  repository_dispatch:\n    types: [x]\n", /on repository_dispatch/],
    ["a Worker timer", "workers/new/wrangler.jsonc", '{ "triggers": { "crons": ["1 1 * * *"] } }', /workers\/new\/wrangler\.jsonc · timer 1 1 \* \* \*/],
    ["a Worker timer in toml", "workers/new/wrangler.toml", '[triggers]\ncrons = ["1 1 * * *"]\n', /timer 1 1 \* \* \*/],
    ["a host function with a timer", "netlify/functions/new.ts", 'export const config = { schedule: "@daily" };\n', /new\.ts · timer @daily/],
    ["a host function called by an event", "netlify/functions/deploy-succeeded.ts", "export default async () => new Response();\n", /deploy-succeeded\.ts · function without a timer/],
    ["a timer in the host's file", "netlify.toml", '[functions."x"]\nschedule = "@hourly"\n', /timer in schedule/],
    ["another host's file", "vercel.json", '{ "crons": [{ "path": "/api/purge" }] }', /vercel\.json · timer in crons/],
    ["a timer inside the server", "src/server/new.ts", "setInterval(() => {}, 1000);\n", /timer inside the server/],
  ])("%s", (_name, file, text, message) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
    expect(triggerProblems(dir).join("\n")).toMatch(message);
  });

  it("a trigger that is gone is red too", () => {
    rmSync(path.join(dir, "workers/purge"), { recursive: true });
    expect(triggerProblems(dir)).toEqual([expect.stringMatching(/workers\/purge.* on the list but not in the checkout/)]);
  });
});
