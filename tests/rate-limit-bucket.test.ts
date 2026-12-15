import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowRequest, ipCounterSubject, resetRateLimit } from "@/server/rate-limit";

describe("allowRequest token bucket (WEB-075)", () => {
  beforeEach(() => resetRateLimit());
  afterEach(() => resetRateLimit());

  it("allows 30 requests per key in a window and refuses the 31st", () => {
    const now = 1_000_000;
    for (let i = 0; i < 30; i += 1) expect(allowRequest("k", now)).toBe(true);
    expect(allowRequest("k", now)).toBe(false);
    expect(allowRequest("k", now + 59_999)).toBe(false);
  });

  it("keeps keys independent", () => {
    const now = 5_000;
    for (let i = 0; i < 30; i += 1) allowRequest("a", now);
    expect(allowRequest("a", now)).toBe(false);
    expect(allowRequest("b", now)).toBe(true);
  });

  it("opens a fresh window once the 60 s window has elapsed", () => {
    const now = 10_000;
    for (let i = 0; i < 31; i += 1) allowRequest("k", now);
    expect(allowRequest("k", now + 60_000)).toBe(true);
    // The new window starts counting from 1 again.
    for (let i = 0; i < 29; i += 1) expect(allowRequest("k", now + 60_000)).toBe(true);
    expect(allowRequest("k", now + 60_000)).toBe(false);
  });

  it("resetRateLimit forgets every bucket", () => {
    for (let i = 0; i < 30; i += 1) allowRequest("k", 1);
    expect(allowRequest("k", 1)).toBe(false);
    resetRateLimit();
    expect(allowRequest("k", 1)).toBe(true);
  });

  it("sweeps expired buckets when the map is full, so the new key is admitted", () => {
    for (let i = 0; i < 10_000; i += 1) allowRequest(`old-${i}`, 0);
    // All old buckets expired at 60 000; the 10 001st key triggers the sweep.
    expect(allowRequest("fresh", 120_000)).toBe(true);
    // A key that was still live before the sweep is simply a new key now.
    expect(allowRequest("old-1", 120_000)).toBe(true);
  });

  it("drops the oldest half when the map is full of live buckets, and stays bounded", () => {
    // Distinct resetAt per key: key i is created at time i, so key 0 is oldest.
    for (let i = 0; i < 10_000; i += 1) allowRequest(`live-${i}`, i);
    // Exhaust a late (young) key so we can tell it survived eviction.
    for (let i = 0; i < 30; i += 1) allowRequest("live-9999", 9_999);
    expect(allowRequest("live-9999", 9_999)).toBe(false);
    // Nothing has expired at time 10 000, so this forces the oldest-half eviction.
    expect(allowRequest("newcomer", 10_000)).toBe(true);
    // The youngest bucket kept its count (still refused)...
    expect(allowRequest("live-9999", 10_000)).toBe(false);
    // ...while an evicted old bucket starts a fresh window (documented limit 1).
    for (let i = 0; i < 30; i += 1) expect(allowRequest("live-0", 10_000)).toBe(true);
    expect(allowRequest("live-0", 10_000)).toBe(false);
  });
});

describe("ipCounterSubject", () => {
  it("returns an IPv4 address unchanged", () => {
    expect(ipCounterSubject("203.0.113.7")).toBe("203.0.113.7");
  });

  it("reduces an IPv6 address to its /64", () => {
    expect(ipCounterSubject("2001:db8:1:2:3:4:5:6")).toBe("v6/64:2001:db8:1:2");
    expect(ipCounterSubject("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("v6/64:2001:db8:1:2");
  });

  it("gives equivalent spellings and one /64 the same subject", () => {
    const a = ipCounterSubject("2001:0db8:0000:0000:0000:0000:0000:0001");
    const b = ipCounterSubject("2001:db8::1");
    const c = ipCounterSubject("2001:db8::ffff");
    expect(a).toBe("v6/64:2001:db8:0:0");
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("treats IPv4-mapped IPv6 as the IPv4 address", () => {
    expect(ipCounterSubject("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(ipCounterSubject("::ffff:102:304")).toBe("1.2.3.4");
  });

  it("handles the unspecified and loopback IPv6 forms", () => {
    expect(ipCounterSubject("::1")).toBe("v6/64:0:0:0:0");
    expect(ipCounterSubject("::")).toBe("v6/64:0:0:0:0");
  });

  it("returns null for anything that is not a valid address", () => {
    for (const bad of ["", "garbage", "1.2.3", "1.2.3.4.5", "999.1.1.1", "fe80::1%eth0", "12345::1"]) {
      expect(ipCounterSubject(bad), bad).toBeNull();
    }
  });
});
