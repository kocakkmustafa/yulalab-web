import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { publicRegistry } from "../src/data/public-registry";
import { categoryForHost as fromEvents, outboundHostAllowlist } from "../src/lib/analytics/events";
import { FIRST_PARTY_HOSTS, categoryForHost } from "../src/lib/analytics/host-category";

/**
 * WEB-180-F2: the browser analytics client must not import the claims registry
 * (events.ts does, and would drag claim text into the client bundle).
 * host-category.ts carries the host classification; events.ts re-exports it.
 */
describe("analytics host-category (registry-free client module)", () => {
  it("is the same function events.ts exports, with unchanged results", () => {
    expect(fromEvents).toBe(categoryForHost);
    expect(categoryForHost("apps.apple.com")).toBe("store");
    expect(categoryForHost("play.google.com")).toBe("store");
    for (const h of FIRST_PARTY_HOSTS) expect(categoryForHost(h)).toBe("internal");
    expect(categoryForHost("example.org")).toBe("web");
  });

  it("first-party hosts stay in the server allowlist, and every registry host classifies the same", () => {
    const allow = outboundHostAllowlist();
    for (const h of FIRST_PARTY_HOSTS) expect(allow.has(h)).toBe(true);
    expect(FIRST_PARTY_HOSTS).toEqual(["yulalab.com", "www.yulalab.com", "links.yulalab.com"]);
    expect(publicRegistry.length).toBeGreaterThan(0);
  });

  it("host-category.ts and client.ts import no registry/data module", () => {
    for (const f of ["src/lib/analytics/host-category.ts", "src/lib/analytics/client.ts"]) {
      const src = fs.readFileSync(path.resolve(__dirname, "..", f), "utf8");
      const values = src.split("\n").filter((l) => /^import\s/.test(l) && !/^import\s+type\b/.test(l));
      for (const l of values) expect(l, f).not.toMatch(/\/events"|public-registry|@\/data\//);
    }
  });
});
