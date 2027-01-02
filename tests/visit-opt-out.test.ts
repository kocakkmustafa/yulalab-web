import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/events/opt-out/route";
import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { requestAllows } from "@/lib/measurement-choice";

/** YL-079: the choice is stored by the server, and the same address shows it without JavaScript. */
const request = (init: { host?: string; cookie?: string; body?: string; site?: string | null; origin?: string; query?: string; headers?: Record<string, string> } = {}) => {
  const headers: Record<string, string> = { host: init.host ?? "yulalab.com", ...init.headers };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.origin) headers.origin = init.origin;
  if (init.site !== null) headers["sec-fetch-site"] = init.site ?? "same-origin";
  return new Request(`https://${headers.host}/api/events/opt-out${init.query ?? ""}`, {
    headers, ...(init.body === undefined ? {} : { method: "POST", body: init.body }),
  });
};
const text = async (init: Parameters<typeof request>[0]) => (await GET(request(init))).text();
const OURS = "Path=/; Max-Age=31536000; SameSite=Lax; Domain=yulalab.com; Secure";
const OLD_GONE = "yula_uncounted=; Path=/; Max-Age=0; SameSite=Lax; Domain=yulalab.com; Secure";
const back = (response: Response) => response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
});
afterEach(() => vi.unstubAllEnvs());

describe("/api/events/opt-out", () => {
  it("stores a yes for 12 months, shows it from the cookie that came back, and takes it back", async () => {
    expect(await text({ query: "?lang=en" })).toContain(MEASUREMENT_TEXTS.en.nowNone);
    const yes = await POST(request({ body: "visits=yes&lang=en" }));
    expect([yes.status, yes.headers.get("location")]).toEqual([303, "/api/events/opt-out?lang=en"]);
    expect(yes.headers.getSetCookie()).toEqual([`yula_count_visits=yes; ${OURS}`, OLD_GONE]);
    expect(requestAllows(new Headers({ cookie: back(yes) }), "visits")).toBe(true);
    expect(requestAllows(new Headers({ cookie: back(yes) }), "speed")).toBe(false);
    const shown = await GET(request({ cookie: `NEXT_LOCALE=en; ${back(yes)}` }));
    expect(shown.headers.get("set-cookie")).toBeNull(); // looking at it does not prolong it
    const html = await shown.text();
    expect(html).toContain(MEASUREMENT_TEXTS.en.nowYes);
    expect(html).toContain(MEASUREMENT_TEXTS.en.nowNone);
    const no = await POST(request({ body: "visits=no&speed=no", cookie: back(yes) }));
    expect(no.headers.getSetCookie()).toEqual([`yula_count_visits=no; ${OURS}`, OLD_GONE, `yula_count_speed=no; ${OURS}`]);
    expect(requestAllows(new Headers({ cookie: back(no) }), "visits")).toBe(false);
  });

  it.each(SUPPORTED_LOCALES)("%s: shows each purpose with an equal no and yes, in the language and its direction", async (locale) => {
    const t = MEASUREMENT_TEXTS[locale];
    for (const html of [await text({ query: `?lang=${locale}` }), await text({ cookie: `NEXT_LOCALE=${locale}` })]) {
      expect(html).toContain(`<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">`);
      for (const line of [t.intro, t.visitsText, t.speedText]) expect(html).toContain(`<p>${line}</p>`);
      const buttons = [...html.matchAll(/<button style="([^"]*)" name="(\w+)" value="(\w+)" aria-label="([^"]*)">([^<]*)<\/button>/g)].map((m) => m.slice(1));
      expect(buttons.map((b) => b.slice(1))).toEqual([
        ["visits", "no", `${t.visits}: ${t.no}`, t.no], ["visits", "yes", `${t.visits}: ${t.yes}`, t.yes],
        ["speed", "no", `${t.speed}: ${t.no}`, t.no], ["speed", "yes", `${t.speed}: ${t.yes}`, t.yes],
      ]);
      expect(new Set(buttons.map((b) => b[0])).size).toBe(1);
      // Nothing of the page lies outside a landmark.
      expect(html).toMatch(/<\/main>\n<footer>.*<\/footer>\n<\/body>/);
    }
  });

  it("asks only for what is switched on, and with both off there is nothing to choose or store", async () => {
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "0");
    expect(await text({ query: "?lang=en" })).not.toContain(MEASUREMENT_TEXTS.en.speedText);
    expect((await POST(request({ body: "visits=yes&speed=yes" }))).status).toBe(400);
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "0");
    const off = await text({ query: "?lang=en" });
    expect(off).toContain(MEASUREMENT_TEXTS.en.off);
    expect(off).not.toContain("<form");
    const answer = await POST(request({ body: "visits=yes" }));
    expect([answer.status, answer.headers.get("set-cookie")]).toEqual([404, null]);
  });

  it.each<Record<string, string>>([{ "sec-gpc": "1" }, { dnt: "1" }])("%j is a no, also over a stored yes", async (headers) => {
    const html = await text({ query: "?lang=en", headers, cookie: "yula_count_visits=yes" });
    expect(html).toContain(MEASUREMENT_TEXTS.en.signal);
    expect(html).not.toContain("<form");
    expect(requestAllows(new Headers({ ...headers, cookie: "yula_count_visits=yes" }), "visits")).toBe(false);
  });

  it("takes a no where two cookies disagree", () => {
    for (const cookie of ["yula_count_visits=yes; yula_count_visits=no", "yula_count_visits=no; yula_count_visits=yes"]) {
      expect(requestAllows(new Headers({ cookie }), "visits")).toBe(false);
    }
  });

  it("takes the old refusal as a no to the count alone, until a new answer to the count removes it", async () => {
    const old = "yula_uncounted=1";
    for (const cookie of [old, `yula_count_visits=yes; ${old}`, `${old}; yula_count_visits=yes`]) {
      expect(requestAllows(new Headers({ cookie }), "visits"), cookie).toBe(false);
    }
    for (const other of ["yula_uncounted=", "yula_uncounted=0", "yula_uncounted=11", "xyula_uncounted=1"]) {
      expect(requestAllows(new Headers({ cookie: `yula_count_visits=yes; ${other}` }), "visits"), other).toBe(true);
    }
    expect(requestAllows(new Headers({ cookie: `yula_count_speed=yes; ${old}` }), "speed")).toBe(true);
    const html = await text({ query: "?lang=en", cookie: old });
    const [count, speed] = html.split("<h2>").slice(1);
    expect([count.includes(MEASUREMENT_TEXTS.en.nowNo), speed.includes(MEASUREMENT_TEXTS.en.nowNone)]).toEqual([true, true]);
    expect((await POST(request({ body: "speed=yes", cookie: old }))).headers.getSetCookie()).toEqual([`yula_count_speed=yes; ${OURS}`]);
    // Removed where it was set: on our domain, or on that host alone.
    const local = await POST(request({ host: "localhost:3000", body: "visits=yes", cookie: old }));
    expect(local.headers.getSetCookie()[1]).toBe("yula_uncounted=; Path=/; Max-Age=0; SameSite=Lax");
  });

  it("uses our domain only on our own host, so a preview or a lookalike keeps the cookie to itself", async () => {
    for (const host of ["www.yulalab.com", "YULALAB.com"]) {
      expect((await POST(request({ host, body: "visits=no" }))).headers.getSetCookie()).toEqual([`yula_count_visits=no; ${OURS}`, OLD_GONE]);
    }
    for (const host of ["localhost:3000", "preview.example.dev", "yulalab.com.evil.example"]) {
      expect((await POST(request({ host, body: "visits=no" }))).headers.get("set-cookie")).not.toMatch(/Domain|Secure/);
    }
  });

  it("lets no other site change the choice and takes no other value", async () => {
    for (const refused of [{ site: "cross-site" }, { site: "same-site" }, { site: "none" }, { site: null }, { site: null, origin: "https://evil.example" }]) {
      const answer = await POST(request({ body: "visits=yes", ...refused }));
      expect([answer.status, answer.headers.get("set-cookie")]).toEqual([403, null]);
    }
    expect((await POST(request({ body: "visits=no", site: null, origin: "https://yulalab.com" }))).status).toBe(303);
    for (const body of ["", "visits=1", "visits=yes&speed=maybe", "counted=yes", "lang=en", "x".repeat(200)]) {
      const answer = await POST(request({ body }));
      expect([answer.status, answer.headers.get("set-cookie")], body).toEqual([400, null]);
    }
    // Only a language of ours reaches the address and the page.
    expect((await POST(request({ body: "visits=no&lang=//evil.example" }))).headers.get("location")).toBe("/api/events/opt-out?lang=en");
    expect(await text({ query: "?lang=%22%3E%3Cscript%3E" })).toContain('<html lang="en"');
  });

  it("is never stored on the way and never in a search engine", async () => {
    for (const answer of [await GET(request()), await POST(request({ body: "visits=no" }))]) {
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(answer.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });
});
