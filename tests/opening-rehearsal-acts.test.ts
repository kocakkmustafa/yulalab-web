import { beforeAll, describe, expect, it } from "vitest";
import { wait } from "../scripts/ops/load/driver";
import { notes, someoneAccepted } from "../scripts/ops/rehearsal/acts";
import type { Act } from "../scripts/ops/rehearsal/record";
import { walk } from "../scripts/ops/rehearsal/run";
import { requireTestDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-080: the acts of the opening rehearsal that need no page, against the real route handlers with every migration. The
 * build, the browser and the 42 paths are walked by opening-rehearsal.yml.
 *
 * YL-110: with Google, the sender chosen for the opening (`mail-provider-switch.ts` may still name the other one), and in the act "other-sender" with SendGrid too: the mails change over and
 * back. Every act with SendGrid from the start is walked by opening-rehearsal.yml, `sender` = `sendgrid`: twice the whole
 * set was four minutes of every pull request.
 */
const standIn = (sender: string) => ["--import", "tsx", "tests/helpers/rehearsal-site.ts", sender];
const ACTS = ["staff", "closing", "half-sets", "mail-faults", "other-sender"];
let acts: Act[];
beforeAll(async () => {
  ({ acts } = await walk({ postgres: requireTestDatabaseUrl(), sender: "google", browser: null, resting: standIn("google"), other: standIn("sendgrid"), command: standIn("google"), only: ACTS }));
}, 600_000);

describe("acts without a page, mails through google", () => {
  it.each(ACTS)("%s", (id) => {
    const act = acts.find((one) => one.id === id);
    expect(act?.checks.length).toBeGreaterThan(0);
    expect(act?.checks.filter(({ ok }) => !ok).map(({ name, says }) => `${name}: ${says}`).join("\n")).toBe("");
  });
});

describe("the change waits for the first accepted form", () => {
  it("does so in both ways of closing", () => { // Without it a slow computer closes before anybody was accepted.
    expect(acts.find(({ id }) => id === "closing")?.lines.filter((line) => /^The change waited \d+ ms longer/.test(line))).toHaveLength(2);
  });
  it("goes on once somebody was accepted, not before and not for a refusal", async () => {
    const sent = [{ word: "closed" }];
    const into = notes();
    let over = false;
    const waiting = someoneAccepted({ sent }, into).then(() => { over = true; });
    await wait(150);
    expect(over).toBe(false);
    sent.push({ word: "accepted" });
    await waiting;
    expect(Number(/\d+/.exec(into.lines[0])?.[0])).toBeGreaterThanOrEqual(140);
  });
});
