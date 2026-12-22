import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// RFC 9116: /.well-known/security.txt is served from public/. This pins the
// required fields so an expired or malformed file fails CI instead of going
// unnoticed.
const raw = readFileSync(join(process.cwd(), "public/.well-known/security.txt"), "utf8");
const fields = raw
  .split("\n")
  .filter((line) => line.trim() !== "" && !line.startsWith("#"))
  .map((line) => {
    const index = line.indexOf(":");
    return [line.slice(0, index).trim(), line.slice(index + 1).trim()] as const;
  });
const values = (name: string) => fields.filter(([key]) => key === name).map(([, value]) => value);

describe("security.txt (RFC 9116)", () => {
  it("has a mailto Contact on the existing support address", () => {
    expect(values("Contact")).toEqual(["mailto:support@yulalab.com"]);
  });

  it("has exactly one Expires, ISO 8601 UTC, in the future and at most 365 days away", () => {
    const [expires, ...rest] = values("Expires");
    expect(rest).toEqual([]);
    expect(expires).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    const time = new Date(expires).getTime();
    expect(time).toBeGreaterThan(Date.now());
    expect(time).toBeLessThanOrEqual(Date.now() + 365 * 24 * 60 * 60 * 1000);
  });

  // Renewal alarm (YL-110): goes red 42 days before the file expires, on purpose.
  // Renew the Expires line (at most 365 days ahead) and docs/operations/maintenance.md together.
  // Do not loosen this limit or move it later to silence the alarm.
  it("expires at least 42 days from now, so renewal turns CI red in time", () => {
    const [expires] = values("Expires");
    const daysLeft = (new Date(expires).getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(daysLeft, `security.txt expires in ${Math.floor(daysLeft)} days: renew it`).toBeGreaterThanOrEqual(42);
  });

  it("states the same Expires date in the maintenance table", () => {
    const [expires] = values("Expires");
    const doc = readFileSync(join(process.cwd(), "docs/operations/maintenance.md"), "utf8");
    expect(doc).toContain(expires.slice(0, 10));
    const alarm = new Date(new Date(expires).getTime() - 42 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(doc).toContain(alarm);
  });

  it("declares Preferred-Languages tr and en and the canonical https URL", () => {
    expect(values("Preferred-Languages")).toEqual(["tr, en"]);
    expect(values("Canonical")).toEqual(["https://yulalab.com/.well-known/security.txt"]);
  });

  it("ends with a newline and has no empty field values", () => {
    expect(raw.endsWith("\n")).toBe(true);
    for (const [, value] of fields) expect(value).not.toBe("");
  });
});
