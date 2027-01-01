import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSha, clientIp, detectPlatform, env, trustedClientIp } from "@/server/platform";
import { allowRequest, ipCounterSubject, resetRateLimit } from "@/server/rate-limit";
import { gateFor } from "@/server/request-gate";

const h = (init: Record<string, string>) => new Headers(init);
const CF = { YULA_PLATFORM: "cloudflare" };
/** Variables that another host may set: none of them names a platform we know. */
const OTHER = { NETLIFY: "true" };
afterEach(() => vi.unstubAllGlobals());

describe("detectPlatform", () => {
  it("decides from the environment only", () => {
    expect(detectPlatform({ VERCEL: "1" }, undefined)).toBe("vercel");
    expect(detectPlatform({ YULA_PLATFORM: "cloudflare" }, undefined)).toBe("cloudflare");
    expect(detectPlatform({}, "Cloudflare-Workers")).toBe("cloudflare");
    expect(detectPlatform(OTHER, "Node.js/26")).toBe("unknown");
    expect(detectPlatform({}, "Node.js/26")).toBe("unknown");
  });
  it("VERCEL keeps winning (legacy behaviour unchanged)", () => {
    expect(detectPlatform({ VERCEL: "1", YULA_PLATFORM: "cloudflare" }, undefined)).toBe("vercel");
  });
  it("only the exact marker selects Cloudflare", () => {
    expect(detectPlatform({ YULA_PLATFORM: "Cloudflare" }, "Node.js/26")).toBe("unknown");
    expect(detectPlatform({ YULA_PLATFORM: "1" }, "Node.js/26")).toBe("unknown");
  });
});

describe("Cloudflare", () => {
  it("both IP functions use only cf-connecting-ip", () => {
    const headers = h({ "cf-connecting-ip": "203.0.113.5", "x-forwarded-for": "1.1.1.1", "x-real-ip": "2.2.2.2" });
    expect(clientIp(headers, CF)).toBe("203.0.113.5");
    expect(trustedClientIp(headers, CF)).toBe("203.0.113.5");
  });
  it("sahte X-Forwarded-For reddedilir: it cannot change the counter key", () => {
    for (const xff of ["1.1.1.1", "9.9.9.9, 8.8.8.8"]) {
      const headers = h({ "cf-connecting-ip": "203.0.113.5", "x-forwarded-for": xff });
      expect(clientIp(headers, CF)).toBe("203.0.113.5");
      expect(gateFor("lead", headers, CF).subject).toBe("203.0.113.5");
    }
    // without cf-connecting-ip a forged XFF yields no key at all
    expect(clientIp(h({ "x-forwarded-for": "1.1.1.1" }), CF)).toBeNull();
    expect(trustedClientIp(h({ "x-forwarded-for": "1.1.1.1" }), CF)).toBeNull();
  });
  it("an invalid cf-connecting-ip is rejected, not papered over", () => {
    const headers = h({ "cf-connecting-ip": "garbage", "x-forwarded-for": "1.1.1.1" });
    expect(clientIp(headers, CF)).toBeNull();
    expect(trustedClientIp(headers, CF)).toBeNull();
  });
  it("ignores an address that another host's runtime would offer", () => {
    vi.stubGlobal("Netlify", { context: { ip: "198.51.100.9" } });
    expect(clientIp(h({}), CF)).toBeNull();
    expect(trustedClientIp(h({}), CF)).toBeNull();
  });
});

describe("anywhere else cf-connecting-ip is NOT trusted (negative)", () => {
  const forged = h({ "cf-connecting-ip": "6.6.6.6" });
  it("both IP functions ignore it on an unknown host and on Vercel", () => {
    for (const e of [OTHER, {}, { VERCEL: "1" }]) {
      expect(trustedClientIp(forged, e)).toBeNull();
      expect(clientIp(forged, e)).toBeNull();
    }
  });
  it("an unknown host gives no trusted address, whatever header or runtime value is there", () => {
    vi.stubGlobal("Netlify", { context: { ip: "203.0.113.7" } });
    const all = h({ "cf-connecting-ip": "6.6.6.6", "x-forwarded-for": "7.7.7.7", "x-real-ip": "9.9.9.9", "x-nf-client-connection-ip": "8.8.8.8" });
    for (const e of [OTHER, {}]) {
      expect(trustedClientIp(all, e)).toBeNull();
      expect(gateFor("lead", all, e)).toMatchObject({ subject: "anonymous", trusted: false });
    }
  });
  it("the in-memory limiter keeps its best effort there: the forwarding headers, and no other", () => {
    for (const e of [OTHER, {}]) {
      expect(clientIp(h({ "x-forwarded-for": "7.7.7.7", "x-nf-client-connection-ip": "8.8.8.8" }), e)).toBe("7.7.7.7");
      expect(clientIp(h({ "x-nf-client-connection-ip": "8.8.8.8" }), e)).toBeNull();
    }
  });
});

describe("shared anonymous bucket", () => {
  it("anonymous quota being full does not affect trusted-IP requests (Cloudflare)", () => {
    const anon = gateFor("lead", h({ "x-forwarded-for": "1.1.1.1" }), {}); // no trusted IP: shared bucket
    expect(anon).toMatchObject({ subject: "anonymous", trusted: false });
    const ok = gateFor("lead", h({ "cf-connecting-ip": "203.0.113.5" }), CF);
    expect(ok).toMatchObject({ subject: "203.0.113.5", trusted: true });
    expect(ok.rules.map((r) => r.scope)).toEqual(["lead_ip_hour", "lead_ip_day"]);
    expect(ok.subject).not.toBe(anon.subject);
  });
  it("on Cloudflare one person cannot land in (and lock) the shared bucket by forging headers", () => {
    const attacker = ["1.1.1.1", "2.2.2.2", "3.3.3.3"].map((xff) =>
      gateFor("lead", h({ "cf-connecting-ip": "198.51.100.77", "x-forwarded-for": xff, "x-real-ip": xff }), CF),
    );
    for (const g of attacker) expect(g).toMatchObject({ subject: "198.51.100.77", trusted: true });
    expect(new Set(attacker.map((g) => g.subject)).size).toBe(1);
    expect(ipCounterSubject("198.51.100.77")).toBe("198.51.100.77");
  });
  it("in-memory limiter: distinct Cloudflare IPs get distinct keys", () => {
    resetRateLimit();
    const a = clientIp(h({ "cf-connecting-ip": "203.0.113.1" }), CF)!;
    const b = clientIp(h({ "cf-connecting-ip": "203.0.113.2" }), CF)!;
    for (let i = 0; i < 40; i++) allowRequest(`e:${a}`);
    expect(allowRequest(`e:${a}`)).toBe(false);
    expect(allowRequest(`e:${b}`)).toBe(true);
  });
});

describe("env and buildSha", () => {
  it("env treats empty as unset", () => {
    expect(env("A", { A: "x" })).toBe("x");
    expect(env("A", { A: "" })).toBeUndefined();
  });
  it("buildSha accepts only a full commit SHA", () => {
    const sha = "a".repeat(40);
    expect(buildSha({ WORKERS_CI_COMMIT_SHA: sha.toUpperCase() })).toBe(sha);
    expect(buildSha({ WORKERS_CI_COMMIT_SHA: "abc" })).toBeNull();
    expect(buildSha({ COMMIT_REF: sha }), "a variable of another host").toBeNull();
    expect(buildSha({})).toBeNull();
  });
  it("buildSha: an empty inlined YULA_BUILD_SHA falls through to the runtime variables (WEB-182)", () => {
    const sha = "b".repeat(40);
    expect(buildSha({ YULA_BUILD_SHA: "", WORKERS_CI_COMMIT_SHA: sha })).toBe(sha);
    expect(buildSha({ YULA_BUILD_SHA: sha, WORKERS_CI_COMMIT_SHA: "c".repeat(40) })).toBe(sha);
  });
  it("buildSha with the default source reads process.env.YULA_BUILD_SHA (the literal next.config inlines)", () => {
    const sha = "d".repeat(40);
    const before = process.env.YULA_BUILD_SHA;
    process.env.YULA_BUILD_SHA = sha;
    try {
      expect(buildSha()).toBe(sha);
    } finally {
      if (before === undefined) delete process.env.YULA_BUILD_SHA;
      else process.env.YULA_BUILD_SHA = before;
    }
  });
  it("next.config inlines the build SHA from the provider's build variables (WEB-182)", async () => {
    const { buildShaAtBuild, default: config } = await import("../next.config.mjs");
    const sha = "e".repeat(40);
    expect(buildShaAtBuild({ WORKERS_CI_COMMIT_SHA: sha.toUpperCase() })).toBe(sha);
    expect(buildShaAtBuild({ VERCEL_GIT_COMMIT_SHA: sha, WORKERS_CI_COMMIT_SHA: "f".repeat(40) })).toBe(sha);
    expect(buildShaAtBuild({ YULA_BUILD_SHA: "", WORKERS_CI_COMMIT_SHA: sha })).toBe(sha);
    expect(buildShaAtBuild({ WORKERS_CI_COMMIT_SHA: "abc" })).toBe("");
    expect(buildShaAtBuild({ COMMIT_REF: sha, WORKERS_CI_COMMIT_SHA: "f".repeat(40) }), "a variable of another host").toBe("f".repeat(40));
    expect(buildShaAtBuild({})).toBe("");
    expect(Object.keys(config.env ?? {})).toContain("YULA_BUILD_SHA");
    expect(typeof config.env?.YULA_BUILD_SHA).toBe("string");
  });
});
