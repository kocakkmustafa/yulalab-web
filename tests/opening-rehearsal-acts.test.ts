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
const standIn = (sender: string, ...words: string[]) => ["--import", "tsx", "tests/helpers/rehearsal-site.ts", sender, ...words];
const redOf = (act?: Act) => act?.checks.filter(({ ok }) => !ok).map(({ name, says }) => `${name}: ${says}`).join("\n");

describe.each([["google", "sendgrid"], ["sendgrid", "google"]] as const)("acts without a page, mails through %s", (sender, other) => {
  let acts: Act[];
  beforeAll(async () => {
    ({ acts } = await walk({ postgres: requireTestDatabaseUrl(), sender, browser: null, resting: standIn(sender), other: standIn(other), command: standIn(sender) }));
  }, 900_000);

  it.each(["staff", "closing", "half-sets", "mail-faults", "other-sender"])("%s", (id) => {
    const act = acts.find((one) => one.id === id);
    expect(act?.checks.length).toBeGreaterThan(0);
    expect(redOf(act)).toBe("");
  });
});

it("closing waits for the first accepted form, however slow the computer is, and says that it waited", async () => {
  const slow = standIn("google", "slow");
  const { acts: [act] } = await walk({ postgres: requireTestDatabaseUrl(), sender: "google", browser: null, resting: slow, other: null, command: slow, only: ["closing"] });
  expect(redOf(act)).toBe("");
  expect(act.lines.filter((line) => line.startsWith("The first answer was slow"))).toHaveLength(2); // Once for each way of closing.
}, 300_000);
