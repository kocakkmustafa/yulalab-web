import { describe, expect, it } from "vitest";
import { runScenario } from "../scripts/ops/load/run";
import { SCENARIOS } from "../scripts/ops/load/scenarios";
import type { Sender } from "../scripts/ops/rehearsal/mailbox";
import { requireTestDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-110: scenarios of the load tool from their start to their verdict: the tool's own way, the site's real handlers and
 * made-up pages. Same submissions and limits, but sent faster, with four visitors for a few seconds and a mail run every
 * second. `mail-503` with both senders, because only there they differ. Every scenario with each sender, at its own pace on
 * the built site, is load-scenarios.yml.
 */
const VISITORS = 4;
/** In turn, not by chance: the first four turns alone meet a support and a legal page, however slow the computer is. */
const WAY = ["/", "/support", "/privacy", "/contact"];
/** Times the scenario's own pace. All forms share one connection and wait 5 s for it at most: a slow runner must keep up. */
const FASTER: Record<string, number> = { "mail-503": 3, "quota-day": 2 };

async function walk(id: string, sender: Sender, built = sender, holdSeconds = 6) {
  const whole = SCENARIOS.find((one) => one.id === id)!;
  const scenario = {
    ...whole, writes: whole.writes!.map((plan) => ({ ...plan, perSecond: plan.perSecond * FASTER[id] })),
    visitors: { stages: [{ sessions: VISITORS, rampSeconds: 0.5, holdSeconds }], quietSeconds: 0, shares: { page: VISITORS, read: 0, write: 0 } },
  };
  const { raw, verdict } = await runScenario(scenario, {
    sender, databaseUrl: requireTestDatabaseUrl(), read: () => ({ load: 1, freePercent: 90 }), way: WAY, mailEverySeconds: 1,
    command: ["--import", "tsx", "tests/helpers/rehearsal-site.ts", built, "pages"],
  });
  // How late this computer is, is not judged here: everything else is.
  return { raw, red: verdict.checks.filter((check) => !check.ok && !check.time).map(({ name, measured }) => `${name}: ${measured}`) };
}

describe("a scenario from start to verdict", { timeout: 180_000 }, () => {
  it.each(["google", "ses", "sendgrid"] as const)("mail-503 with %s: every mail leaves once in the end", async (sender) => {
    const { raw, red } = await walk("mail-503", sender);
    expect([raw.stopped, red]).toEqual([null, []]);
    expect(raw.during!.mailsOpen > 0).toBe(sender !== "sendgrid"); // SendGrid's 503 is a clear "not taken".
    expect(raw.legal!.answers).toBeGreaterThanOrEqual(2);
  });
  it("quota-day: the day is filled and not passed", async () => {
    if (new Date().getUTCHours() === 23) return expect(walk("quota-day", "google")).rejects.toThrow("last hour of a day");
    const { raw, red } = await walk("quota-day", "google");
    expect([raw.stopped, red]).toEqual([null, []]);
  });
  it("a site that asks the other sender is red", async () => {
    expect((await walk("mail-503", "google", "sendgrid", 2)).raw.stopped).toMatch(/^the site asked the other mail sender \d+ times$/);
  });
});
