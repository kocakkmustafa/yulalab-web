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
 *
 * YL-092: the version before is this same commit here, because the test gate has no other one at hand. This holds the act and
 * its count; whether an EARLIER commit passes is asked by opening-rehearsal.yml, which builds one.
 */
const standIn = (sender: string) => ["--import", "tsx", "tests/helpers/rehearsal-site.ts", sender];
const ACTS = ["staff", "closing", "half-sets", "mail-faults", "other-sender", "one-back"];
let acts: Act[];
beforeAll(async () => {
  ({ acts } = await walk({ postgres: requireTestDatabaseUrl(), sender: "google", browser: null, resting: standIn("google"), other: standIn("sendgrid"), before: standIn("google"), command: standIn("google"), only: ACTS }));
}, 600_000);

describe("acts without a page, mails through google", () => {
  it.each(ACTS)("%s", (id) => {
    const act = acts.find((one) => one.id === id);
    expect(act?.checks.length).toBeGreaterThan(0);
    expect(act?.checks.filter(({ ok }) => !ok).map(({ name, says }) => `${name}: ${says}`).join("\n")).toBe("");
  });
});

describe("YL-092: a site that stands still", () => {
  // Holds its port and never answers, as a runtime does that hangs.
  const silent = ["-e", "require('node:http').createServer(() => {}).listen(Number(process.argv.at(-1)), '127.0.0.1')"];
  const stuck = { postgres: requireTestDatabaseUrl(), sender: "google", browser: null, resting: null, other: null, before: null, command: silent } as const;
  it("the act ends by itself, names where it stood, and the next one is walked", async () => {
    const { acts: walked } = await walk({ ...stuck, only: ["half-sets", "mail-faults"], limitMs: 20_000 });
    expect(walked.map(({ id }) => id)).toEqual(["half-sets", "mail-faults"]);
    for (const { checks } of walked) {
      expect(checks[0]).toMatchObject({ name: "walked to its end", ok: false });
      expect(checks[0].says).toMatch(/^not at its end after 20 s; in: the start of version 1 \([\d.]+ s\); ended last: /);
    }
  }, 180_000);
  it("somebody stops the walk from outside: this act says where it stood, no other one begins", async () => {
    const outside = new AbortController();
    setTimeout(() => outside.abort(), 15_000);
    const { acts: walked } = await walk({ ...stuck, only: ["half-sets", "mail-faults"], stopped: outside.signal });
    expect(walked.map(({ checks }) => checks[0].says)).toEqual([expect.stringMatching(/^stopped from outside; in: /)]);
  }, 120_000);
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
