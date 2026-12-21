import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publicRegistry } from "@/data/public-registry";

// YL-021: docs/operations/registry-expiry.md names the earliest claim expiry and
// the earliest store-manifest expiry. Renewing a date without updating the page
// (or the reverse) fails here. Dates are read from the sources, never hard-coded.
const ROOT = join(__dirname, "..");
const doc = readFileSync(join(ROOT, "docs/operations/registry-expiry.md"), "utf8");
const manifest = JSON.parse(readFileSync(join(ROOT, "scripts/release/store-manifest.json"), "utf8")) as {
  entries: { expiresAt: string }[];
};

const earliest = (dates: string[]) => [...dates].sort()[0];
const shift = (d: string, days: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const earliestClaim = earliest(
  publicRegistry.flatMap((r) => r.claims.map((c) => c.expiresAt).filter((d): d is string => !!d)),
);
const earliestStore = earliest(manifest.entries.map((e) => e.expiresAt));

describe("registry-expiry.md", () => {
  it("lists the earliest claim expiry and its first effect day", () => {
    const row = doc.split("\n").find((l) => l.startsWith("| Claim expiry"));
    expect(row).toContain(`| ${earliestClaim} | ${earliestClaim} | ${shift(earliestClaim, 1)} |`);
  });

  it("lists the earliest store-manifest expiry and its first effect day", () => {
    const row = doc.split("\n").find((l) => l.startsWith("| Store manifest expiry"));
    expect(row).toContain(`| ${earliestStore} | ${earliestStore} | ${shift(earliestStore, 1)} |`);
  });

  it("keeps the claim clock ahead of the store clock", () => {
    expect(earliestClaim < earliestStore).toBe(true);
  });

  it("names the first check day (one week before the earliest date) and the owner", () => {
    expect(doc).toContain(`First check day: ${shift(earliestClaim, -7)}`);
    expect(doc).toContain("Yulalab Orchestration (acc3)");
  });
});
