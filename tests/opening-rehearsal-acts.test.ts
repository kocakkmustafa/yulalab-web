import { beforeAll, describe, expect, it } from "vitest";
import type { Act } from "../scripts/ops/rehearsal/record";
import { walk } from "../scripts/ops/rehearsal/run";
import { requireTestDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-080: the acts of the opening rehearsal that need no page, against the real route handlers with every migration. The
 * build, the browser and the 42 paths are walked by opening-rehearsal.yml.
 *
 * YL-110: with both mail senders, whichever of them `src/data/mail-provider-switch.ts` names today.
 */
const standIn = (sender: string) => ["--import", "tsx", "tests/helpers/rehearsal-site.ts", sender];

describe.each([["google", "sendgrid"], ["sendgrid", "google"]] as const)("acts without a page, mails through %s", (sender, other) => {
  let acts: Act[];
  beforeAll(async () => {
    ({ acts } = await walk({ postgres: requireTestDatabaseUrl(), sender, browser: null, resting: standIn(sender), other: standIn(other), command: standIn(sender) }));
  }, 900_000);

  it.each(["staff", "closing", "half-sets", "mail-faults", "other-sender"])("%s", (id) => {
    const act = acts.find((one) => one.id === id);
    expect(act?.checks.length).toBeGreaterThan(0);
    expect(act?.checks.filter(({ ok }) => !ok).map(({ name, says }) => `${name}: ${says}`).join("\n")).toBe("");
  });
});
