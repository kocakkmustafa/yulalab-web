import { expect, it, describe } from "vitest";
import { GET, POST } from "@/app/api/events/opt-out/route";
import { hasOptedOut } from "@/lib/analytics/refusal";

/** YL-079: a browser is taken out of the count, stays out, and can come back. */
const request = (init: { host?: string; cookie?: string; body?: string; site?: string | null; origin?: string } = {}) => {
  const headers: Record<string, string> = { host: init.host ?? "yulalab.com" };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.origin) headers.origin = init.origin;
  if (init.site !== null) headers["sec-fetch-site"] = init.site ?? "same-origin";
  return new Request(`https://${headers.host}/api/events/opt-out`, {
    headers, ...(init.body === undefined ? {} : { method: "POST", body: init.body }),
  });
};
const pair = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];

describe("/api/events/opt-out", () => {
  it("takes out, shows it from the cookie that came back, renews it, and puts back in", async () => {
    const before = await GET(request());
    expect(before.headers.get("set-cookie")).toBeNull();
    expect(await before.text()).toContain("sayımına girebilir");

    const out = await POST(request({ body: "counted=no" }));
    expect([out.status, out.headers.get("location")]).toEqual([303, "/api/events/opt-out"]);
    expect(out.headers.get("set-cookie")).toBe("yula_uncounted=1; Path=/; Max-Age=34560000; SameSite=Lax; Domain=yulalab.com; Secure");
    expect(hasOptedOut(pair(out))).toBe(true);

    const shown = await GET(request({ cookie: `NEXT_LOCALE=tr; ${pair(out)}` }));
    expect(await shown.text()).toContain("sayımına girmiyor");
    expect(shown.headers.get("set-cookie")).toBe(out.headers.get("set-cookie"));

    const back = await POST(request({ body: "counted=yes", cookie: pair(out) }));
    expect(back.headers.get("set-cookie")).toBe("yula_uncounted=; Path=/; Max-Age=0; SameSite=Lax; Domain=yulalab.com; Secure");
    expect(hasOptedOut(pair(back))).toBe(false);
  });

  it("uses our domain only on our own host, so a preview or a lookalike keeps the cookie to itself", async () => {
    for (const host of ["www.yulalab.com", "YULALAB.com"]) {
      expect((await POST(request({ host, body: "counted=no" }))).headers.get("set-cookie")).toContain("Domain=yulalab.com");
    }
    for (const host of ["localhost:3000", "preview.example.dev", "yulalab.com.evil.example"]) {
      expect((await POST(request({ host, body: "counted=no" }))).headers.get("set-cookie")).not.toMatch(/Domain|Secure/);
    }
  });

  it("lets no other site change the choice and takes no other value", async () => {
    for (const refused of [{ site: "cross-site" }, { site: "same-site" }, { site: "none" }, { site: null }, { site: null, origin: "https://evil.example" }]) {
      const answer = await POST(request({ body: "counted=yes", ...refused }));
      expect([answer.status, answer.headers.get("set-cookie")]).toEqual([403, null]);
    }
    expect((await POST(request({ body: "counted=no", site: null, origin: "https://yulalab.com" }))).status).toBe(303);
    for (const body of ["", "counted=1", "x".repeat(100)]) expect((await POST(request({ body }))).status).toBe(400);
  });

  it("is never stored on the way and never in a search engine", async () => {
    for (const answer of [await GET(request()), await POST(request({ body: "counted=no" }))]) {
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(answer.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });
});
