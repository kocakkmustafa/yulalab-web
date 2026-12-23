import { describe, expect, it } from "vitest";
import { runScenario } from "../scripts/ops/load/run";
import { SCENARIOS } from "../scripts/ops/load/scenarios";
import type { Sender } from "../scripts/ops/rehearsal/mailbox";
import { requireTestDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-110: scenarios of the load tool from their start to their verdict: the tool's own way, the site's real handlers,
 * made-up pages and few visitors. The built site under the whole load is load-scenarios.yml.
 */
async function walk(id: string, sender: Sender, built = sender) {
  const scenario = {
    ...SCENARIOS.find((one) => one.id === id)!,
    visitors: { stages: [{ sessions: 4, rampSeconds: 1, holdSeconds: 25 }], quietSeconds: 0, shares: { page: 4, read: 0, write: 0 } },
  };
  const { raw, verdict } = await runScenario(scenario, {
    sender, databaseUrl: requireTestDatabaseUrl(), read: () => ({ load: 1, freePercent: 90 }),
    command: ["--import", "tsx", "tests/helpers/rehearsal-site.ts", built, "pages"],
  });
  // How late this computer is, is not judged here: everything else is.
  return { raw, red: verdict.checks.filter((check) => !check.ok && !check.time).map(({ name, measured }) => `${name}: ${measured}`) };
}

describe("a scenario from start to verdict", { timeout: 300_000 }, () => {
  it.each([["mail-503", "google"], ["mail-503", "sendgrid"], ["mail-limit", "google"], ["mail-limit", "sendgrid"]] as const)("%s with %s: every mail leaves once in the end", async (id, sender) => {
    const { raw, red } = await walk(id, sender);
    expect([raw.stopped, red]).toEqual([null, []]);
    expect(raw.during!.mailsOpen > 0).toBe(id === "mail-503" && sender === "google"); // Only Google's 503 leaves it open.
  });
  it("quota-day: the day is filled and not passed", async () => {
    if (new Date().getUTCHours() === 23) return expect(walk("quota-day", "google")).rejects.toThrow("last hour of a day");
    const { raw, red } = await walk("quota-day", "google");
    expect([raw.stopped, red]).toEqual([null, []]);
  });
  it("a site that asks the other sender is red", async () => {
    expect((await walk("mail-503", "google", "sendgrid")).raw.stopped).toMatch(/^the site asked the other mail sender \d+ times$/);
  });
});
