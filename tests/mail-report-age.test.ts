import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAIL_EVENTS_MAX_AGE_SECONDS, mailEventsSigned } from "@/server/mail-sendgrid-events";

/* YL-092: a signed report of the mail provider counts for two days. The provider repeats one for up to 24 hours. */
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const body = '[{"event":"delivered"}]';
const now = new Date("2026-12-25T12:00:00.900Z");
const HOUR = 3_600;
const told = (secondsAgo: number, over: { timestamp?: string } = {}) => {
  const timestamp = over.timestamp ?? String(Math.floor(now.getTime() / 1000) - secondsAgo);
  return mailEventsSigned(publicKey, { timestamp, signature: sign("sha256", Buffer.from(timestamp + body), privateKey).toString("base64") }, body, now);
};

describe("a signed report", () => {
  it.each([["now", 0], ["after a quarter of an hour", HOUR / 4], ["the last repeat after a day", 24 * HOUR], ["a repeat an hour late", 25 * HOUR], ["just under two days", MAIL_EVENTS_MAX_AGE_SECONDS - 1],
    ["our clock is behind by a day", -24 * HOUR]])("%s: read", (_name, ago) => {
    expect(told(ago)).toBe(true);
  });

  it.each([["over two days", MAIL_EVENTS_MAX_AGE_SECONDS + 1], ["a month", 30 * 24 * HOUR], ["far ahead", -MAIL_EVENTS_MAX_AGE_SECONDS - 1]])("%s: not read", (_name, ago) => {
    expect(told(ago)).toBe(false);
  });

  it("a time stamp in another unit or form is not read", () => {
    for (const timestamp of [String(now.getTime()), "0", "-1", "1e9", " 1766664000"]) expect(told(0, { timestamp }), timestamp).toBe(false);
  });
});
