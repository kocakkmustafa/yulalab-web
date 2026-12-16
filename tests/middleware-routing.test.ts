import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const intl = vi.hoisted(() => vi.fn());
vi.mock("next-intl/middleware", () => ({ default: () => intl }));

import middleware, { config } from "@/middleware";

const handled = new Response("intl", { status: 200 });
const call = (path: string, headers: Record<string, string> = {}) =>
  middleware(new NextRequest(`https://yulalab.com${path}`, { headers }));

describe("middleware", () => {
  it("answers 400 for a path that cannot be decoded", () => {
    const res = call("/%E0%A4%A");
    expect(res.status).toBe(400);
    expect(intl).not.toHaveBeenCalled();
  });

  it("sends /links and /<locale>/links to the public hub, carrying only the language", () => {
    const bare = call("/links");
    expect(bare.status).toBe(308);
    expect(bare.headers.get("location")).toBe("https://links.yulalab.com/");
    const en = call("/en/links/?returnTo=https://evil.example");
    expect(en.status).toBe(308);
    expect(en.headers.get("location")).toBe("https://links.yulalab.com/?lang=en");
  });

  it("does not treat an unknown language before /links as the hub alias", () => {
    intl.mockReturnValue(handled);
    const res = call("/zz/links");
    expect(res.status).toBe(404);
  });

  it("redirects the explicit Turkish prefix to the root and sets the locale cookie", () => {
    const res = call("/tr/privacy?x=1");
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/privacy");
    expect(location.search).toBe("?x=1");
    expect(res.headers.get("set-cookie")).toContain("NEXT_LOCALE=tr");
  });

  it("redirects a locale alias to the canonical code", () => {
    const res = call("/EN/privacy");
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/en/privacy");
    expect(res.headers.get("set-cookie")).toContain("NEXT_LOCALE=en");
  });

  it("refuses an open-redirect remainder after the locale", () => {
    expect(call("/tr//evil.example").status).toBe(400);
    expect(call("/tr/%5Cevil").status).toBe(400);
  });

  it("canonicalizes the capability pages to their one address", () => {
    const tr = call("/tr/data-request/verify");
    expect(new URL(tr.headers.get("location")!).pathname).toBe("/data-request/verify");
    const de = call("/DE/motion/consent");
    expect(de.status).toBe(307);
    expect(de.headers.get("set-cookie")).toContain("NEXT_LOCALE=de");
    intl.mockClear();
    intl.mockReturnValue(handled);
    expect(call("/data-request/verify")).toBe(handled);
    expect(call("/de/data-request/verify")).toBe(handled);
  });

  it("lets metadata routes through without locale routing", () => {
    intl.mockClear();
    const res = call("/en/opengraph-image");
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(intl).not.toHaveBeenCalled();
  });

  it("fails closed with 404 for an unsupported language prefix with a path under it", () => {
    expect(call("/sv/privacy").status).toBe(404);
  });

  it("leaves a lone unknown segment, lab and why-yula to the locale middleware", () => {
    intl.mockClear();
    intl.mockReturnValue(handled);
    expect(call("/faq")).toBe(handled);
    expect(call("/lab/anything")).toBe(handled);
    expect(call("/why-yula/anything")).toBe(handled);
    expect(intl).toHaveBeenCalledTimes(3);
  });

  it("removes unsupported Chinese languages from Accept-Language before routing", () => {
    intl.mockClear();
    intl.mockReturnValue(handled);
    call("/privacy", { "accept-language": "zh-TW,en;q=0.5" });
    const forwarded = intl.mock.calls[0][0] as NextRequest;
    expect(forwarded.headers.get("accept-language")).not.toContain("zh-TW");
  });

  it("passes the request through untouched when the language header is fine", () => {
    intl.mockClear();
    intl.mockReturnValue(handled);
    const req = new NextRequest("https://yulalab.com/privacy", { headers: { "accept-language": "en" } });
    middleware(req);
    expect(intl).toHaveBeenCalledExactlyOnceWith(req);
  });

  it("does not run on api, _next and files with an extension", () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(re.test("/privacy")).toBe(true);
    expect(re.test("/api/leads")).toBe(false);
    expect(re.test("/_next/static/x")).toBe(false);
    expect(re.test("/sitemap.xml")).toBe(false);
  });
});
