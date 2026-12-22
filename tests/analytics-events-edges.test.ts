import { describe, expect, it } from "vitest";
import { EVENT_VERSION, normaliseTarget, parseEventPayload } from "@/lib/analytics/events";

function base(over: Record<string, unknown> = {}) {
  return {
    v: EVENT_VERSION,
    event: "home_view",
    locale: "tr",
    page: "/",
    session: "c".repeat(32),
    ...over,
  };
}
const reason = (input: unknown) => {
  const r = parseEventPayload(input);
  return r.ok ? "ok" : r.reason;
};

describe("parseEventPayload edge rules", () => {
  it("rejects non-object inputs", () => {
    for (const bad of [null, [], "x", 3]) expect(reason(bad)).toBe("payload must be an object");
  });

  it("rejects protocol-relative and traversal pages with distinct reasons", () => {
    expect(reason(base({ page: "//evil.example" }))).toBe(
      "page must not contain a protocol-relative prefix",
    );
    expect(reason(base({ page: "/a/../b" }))).toBe("page must not contain a traversal segment");
    expect(reason(base({ page: "/a b" }))).toBe("page must be a site-relative route path");
  });

  it("rejects a product that is not in the registry and a missing or malformed session", () => {
    expect(reason(base({ product: "not-a-product" }))).toBe(
      "product must be a slug published in the public registry",
    );
    expect(reason(base({ session: undefined }))).toBe("session token required");
    expect(reason(base({ session: "XYZ" }))).toBe("session token has the wrong shape");
  });

  it("rejects UTM values that are prose rather than tokens", () => {
    expect(reason(base({ source: "has space" }))).toMatch(/^source must be a short token/);
    expect(reason(base({ campaign: 5 }))).toMatch(/^campaign must be a short token/);
    expect(parseEventPayload(base({ medium: "email", content: "hero-1" }))).toMatchObject({
      ok: true,
      // YL-079: a tag that is not on our list is not stored, also when it looks like one.
      value: { medium: "email", content: "other" },
    });
  });

  it("enforces target presence per event kind and category without target", () => {
    expect(reason(base({ event: "store_outbound" }))).toBe("event store_outbound requires a target");
    expect(reason(base({ target: "https://apps.apple.com/x", targetCategory: "store" }))).toBe(
      "event home_view must not carry a target",
    );
    expect(reason(base({ targetCategory: "store" }))).toBe("targetCategory without a target");
  });

  it("rejects malformed targets", () => {
    const ev = { event: "store_outbound" };
    expect(reason(base({ ...ev, target: 5, targetCategory: "store" }))).toBe("target must be a URL string");
    expect(reason(base({ ...ev, target: "nope", targetCategory: "store" }))).toBe(
      "target must be an absolute URL",
    );
    expect(reason(base({ ...ev, target: "http://apps.apple.com/x", targetCategory: "store" }))).toBe(
      "target must be https",
    );
    expect(reason(base({ ...ev, target: "https://evil.example/x", targetCategory: "web" }))).toBe(
      "target host is not published in the public registry",
    );
    expect(reason(base({ ...ev, target: "https://apps.apple.com/x" }))).toBe(
      "targetCategory required alongside target",
    );
    expect(reason(base({ ...ev, target: "https://apps.apple.com/" + "a".repeat(600), targetCategory: "store" }))).toBe(
      "target too long",
    );
  });

  it("strips query and fragment from a stored target and derives its category", () => {
    expect(normaliseTarget("https://apps.apple.com/tr/app/id1?ref=a@b.c#x")).toBe(
      "https://apps.apple.com/tr/app/id1",
    );
    const r = parseEventPayload(
      base({ event: "store_outbound", page: "/projects/lifeos", target: "https://apps.apple.com/tr/app/id6771527233?ref=a@b.c", targetCategory: "web" }),
    );
    expect(r).toMatchObject({
      ok: true,
      value: { target: "https://apps.apple.com/app/id6771527233", targetCategory: "store" },
    });
  });
});
