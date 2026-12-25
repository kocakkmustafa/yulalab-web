import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { ENGLISH_PREFIX_STATUS, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { URL_MATRIX } from "./fixtures/url-matrix";
import { EXIT,
  FORMER_ENGLISH,
  LOCALES,
  PRODUCT_SLUGS,
  REDIRECTS,
  SECURITY_HEADERS,
  SECURITY_TXT_CONTACT,
  buildChecks,
  compare,
  countsAtOnce,
  corpExpected,
  formatTable,
  parseArgs,
  settle,
  verify,
} from "../scripts/verify-switch.mjs";

/**
 * WEB-007: scripts/verify-switch.mjs. Two parts: (1) every expectation the script
 * carries equals the test or source that already pins it, so the script cannot
 * invent or drift; (2) the comparison logic, driven by a fake fetch (no network).
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const BASE = "https://preview.example.test";
const SHA = "0123456789abcdef0123456789abcdef01234567";

type Rule = { source: string; headers: { key: string; value: string }[] };
let rules: Rule[];
beforeAll(async () => {
  rules = (await (await import("../next.config.mjs")).default.headers!()) as Rule[];
});

describe("expectations come from the existing pins", () => {
  it("locales are SUPPORTED_LOCALES", () => {
    expect(LOCALES).toEqual([...SUPPORTED_LOCALES]);
  });

  it("product slugs are e2e/core-routes.spec.ts PRODUCT_SLUGS", () => {
    const spec = readFileSync(path.join(ROOT, "e2e/core-routes.spec.ts"), "utf8");
    const block = spec.match(/const PRODUCT_SLUGS = \[([^\]]*)\]/)![1];
    expect(PRODUCT_SLUGS).toEqual([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  });

  it("every page, redirect and file row agrees with the url-matrix fixture where the fixture has the path", () => {
    const byPath = new Map(URL_MATRIX.map((e) => [e.path, e]));
    let compared = 0;
    for (const check of buildChecks()) {
      const entry = byPath.get(check.path);
      if (!entry) continue;
      compared++;
      expect(entry.firstStatus, check.path).toBe(check.status);
      if ("location" in check) expect(entry.location, check.path).toBe(check.location);
    }
    // 14 locale homes, 3 redirects, 2 former English addresses, robots, sitemap, /api/health, /version.json
    expect(compared).toBe(14 + REDIRECTS.length + FORMER_ENGLISH.length + 4);
  });

  it("after a way back to a version from before YL-LANG the old addresses are asked for", () => {
    const old = buildChecks({ turkishRoot: true });
    const page = (path: string, rows = old) => rows.find((c) => c.path === path);
    expect([page("/"), page("/en"), page("/tr"), page("/accessibility")]).toMatchObject([{ status: 200, lang: "tr" }, { status: 200, lang: "en" }, undefined, { lang: "tr" }].map((x) => x ?? undefined));
    const now = buildChecks();
    expect([page("/", now), page("/en", now), page("/tr", now), page("/accessibility", now)]).toMatchObject([{ status: 200, lang: "en" }, { status: 307, location: "/" }, { status: 200, lang: "tr" }, { lang: "en" }]);
    expect(FORMER_ENGLISH.every((r) => r.status === ENGLISH_PREFIX_STATUS)).toBe(true);
    expect(parseArgs([BASE, "--turkish-root"])).toMatchObject({ turkishRoot: true });
  });

  it("the security.txt contact line is the one the file and its test carry", () => {
    const file = readFileSync(path.join(ROOT, "public/.well-known/security.txt"), "utf8").split("\n");
    expect(file).toContain(SECURITY_TXT_CONTACT);
    expect(SECURITY_TXT_CONTACT).toBe("Contact: mailto:support@yulalab.com");
  });

  it("security header expectations equal next.config.mjs values", () => {
    const all = rules.flatMap((r) => r.headers);
    const value = (k: string) => all.find((h) => h.key.toLowerCase() === k)?.value ?? "";
    for (const [name, rule] of Object.entries(SECURITY_HEADERS) as [string, { equals?: string; includes?: string[] }][]) {
      if (rule.equals) expect(value(name), name).toBe(rule.equals);
      for (const part of rule.includes ?? []) expect(value(name), name).toContain(part);
    }
  });

  it("CORP is expected exactly where next.config.mjs sends it (Next's own matcher)", () => {
    const corpSources = rules.filter((r) => r.headers.some((h) => h.key === "Cross-Origin-Resource-Policy")).map((r) => r.source);
    const matches = (p: string) => corpSources.some((s) => getPathMatch(s, { strict: true, removeUnnamedParams: true })(p) !== false);
    const secured = buildChecks().filter((c) => c.secure).map((c) => c.path);
    expect(secured.length).toBeGreaterThan(20);
    for (const p of secured) expect(corpExpected(p), p).toBe(matches(p));
    // WEB-236: every secured page carries CORP; the static files of the matrix (not secured) and
    // the known static folders must agree with Next's matcher too, and do not carry it.
    expect(secured.every((p) => corpExpected(p))).toBe(true);
    const statics = [...buildChecks().filter((c) => !c.secure).map((c) => c.path), "/_next/static/x.js", "/brand/x.png", "/og/x.png", "/rss/en", "/rss.xml"];
    for (const p of statics) expect(corpExpected(p), p).toBe(matches(p));
    expect(statics.filter((p) => !corpExpected(p)).length).toBeGreaterThan(3);
  });
});

// ---- fake host ---------------------------------------------------------------

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "content-security-policy": "default-src 'self'; object-src 'none'; frame-ancestors 'none'",
};

type Answer = { status: number; headers: Record<string, string>; body: string };

function goodAnswer(p: string): Answer {
  const check = buildChecks().find((c) => c.path === p)!;
  const corp: Record<string, string> = corpExpected(p) ? { "cross-origin-resource-policy": "same-origin" } : {};
  switch (check.kind) {
    case "page":
      return { status: 200, headers: { ...PAGE_HEADERS, ...corp }, body: `<!DOCTYPE html><html lang="${check.lang}">` };
    case "redirect":
      return { status: check.status, headers: { location: check.location!.startsWith("http") ? check.location! : `${BASE}${check.location}` }, body: "" };
    case "security-txt":
      return { status: 200, headers: { "content-type": "text/plain" }, body: `# x\n${SECURITY_TXT_CONTACT}\nExpires: 2027-11-01T00:00:00.000Z\n` };
    case "file":
      return { status: 200, headers: { "content-type": "text/plain" }, body: "User-agent: *\n" };
    case "sitemap":
      return { status: 200, headers: { "content-type": "application/xml" }, body: "<urlset><url><loc>https://yulalab.com/</loc></url></urlset>" };
    case "health":
      return { status: 200, headers: { ...PAGE_HEADERS, ...corp, "content-type": "application/json" }, body: JSON.stringify({ ok: true, sha: SHA }) };
    default:
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ sha: SHA, builtAt: "2026-12-16T00:00:00Z" }) };
  }
}

function fakeHost(override: (p: string, a: Answer) => Answer = (_p, a) => a) {
  const calls: { path: string; method: string; redirect: string }[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    const p = url.pathname;
    calls.push({ path: p, method: init.method ?? "GET", redirect: String(init.redirect) });
    const a = override(p, goodAnswer(p));
    return new Response(a.status === 204 ? null : a.body, { status: a.status, headers: a.headers });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const failing = (rows: { problems: string[]; check: { path: string } }[]) =>
  Object.fromEntries(rows.filter((r) => r.problems.length).map((r) => [r.check.path, r.problems]));

describe("comparison against a fake host", () => {
  it("a host that answers like the pins passes every row, with one manual-redirect GET per path", async () => {
    const { fetchImpl, calls } = fakeHost();
    const rows = await verify(BASE, { fetchImpl, expectSha: SHA });
    expect(failing(rows)).toEqual({});
    expect(rows).toHaveLength(buildChecks().length);
    expect(new Set(calls.map((c) => c.path)).size).toBe(calls.length);
    expect(calls.every((c) => c.method === "GET" && c.redirect === "manual")).toBe(true);
    expect(formatTable(rows)).toMatch(new RegExp(`${rows.length}/${rows.length} rows match$`));
  });

  it("flags a wrong status, a wrong Location and a followed redirect", async () => {
    const { fetchImpl } = fakeHost((p, a) => {
      if (p === "/accessibility") return { ...a, status: 404 };
      if (p === "/case-studies") return { ...a, status: 308 };
      if (p === "/delete-account/braavolabs") return { ...a, headers: { location: "https://www.braavolabs.com/" } };
      if (p === "/projects/burunfarki") return { status: 404, headers: {}, body: "" };
      return a;
    });
    const bad = failing(await verify(BASE, { fetchImpl }));
    expect(bad["/accessibility"]).toEqual(["status 404 != 200"]);
    expect(bad["/case-studies"]).toEqual(["status 308 != 307"]);
    expect(bad["/delete-account/braavolabs"]).toEqual(["Location https://www.braavolabs.com/ != https://www.braavolabs.com/legal/account-deletion"]);
    expect(bad["/projects/burunfarki"]).toEqual(["status 404 != 308", "no Location"]);
    expect(Object.keys(bad)).toHaveLength(4);
  });

  it("an own-site Location may be relative or absolute; another origin is not this site", () => {
    const check = buildChecks().find((c) => c.path === "/case-studies")!;
    const res = (location: string) => ({ status: 307, headers: new Headers({ location }), body: "" });
    expect(compare(check, res("/lab"), { base: BASE })).toEqual([]);
    expect(compare(check, res(`${BASE}/lab`), { base: BASE })).toEqual([]);
    expect(compare(check, res("https://evil.example/lab"), { base: BASE })).toEqual(["Location https://evil.example/lab != /lab"]);
    // the query string counts too
    expect(compare(check, res("/lab?from=case-studies"), { base: BASE })).toEqual(["Location /lab?from=case-studies != /lab"]);
  });

  it("flags each missing or weakened security header and a missing CORP", async () => {
    const { fetchImpl } = fakeHost((p, a) => {
      const h = { ...a.headers };
      if (p === "/") delete h["strict-transport-security"];
      if (p === "/pl") h["x-content-type-options"] = "sniff";
      if (p === "/de") h["content-security-policy"] = "default-src 'self'";
      if (p === "/fr") h["permissions-policy"] = "camera=()";
      if (p === "/ja") h["referrer-policy"] = "unsafe-url";
      if (p === "/api/health") delete h["cross-origin-resource-policy"];
      return { ...a, headers: h };
    });
    const bad = failing(await verify(BASE, { fetchImpl }));
    expect(bad).toEqual({
      "/": ["missing strict-transport-security"],
      "/pl": ["x-content-type-options: sniff"],
      "/de": ["content-security-policy lacks frame-ancestors 'none', object-src 'none'"],
      "/fr": ["permissions-policy lacks microphone=(), geolocation=()"],
      "/ja": ["referrer-policy: unsafe-url"],
      "/api/health": ["cross-origin-resource-policy: (none)"],
    });
  });

  it("checks page language, security.txt contact, sitemap, health and version bodies", async () => {
    const { fetchImpl } = fakeHost((p, a) => {
      if (p === "/ar") return { ...a, body: '<html lang="en">' };
      if (p === "/.well-known/security.txt") return { ...a, body: "Contact: mailto:other@example.com\n" };
      if (p === "/sitemap.xml") return { ...a, body: "<loc>https://yulalab.com/projects/burunfarki</loc>" };
      if (p === "/api/health") return { ...a, body: JSON.stringify({ ok: false, sha: SHA }) };
      if (p === "/version.json") return { ...a, body: "not json" };
      if (p === "/robots.txt") return { ...a, headers: { "content-type": "text/html" } };
      return a;
    });
    const bad = failing(await verify(BASE, { fetchImpl }));
    expect(bad).toEqual({
      "/ar": ['no <html lang="ar">'],
      "/.well-known/security.txt": ['no "Contact: mailto:support@yulalab.com" line'],
      "/sitemap.xml": ["sitemap names burunfarki"],
      "/api/health": ["ok is not true"],
      "/version.json": ["body is not JSON"],
      "/robots.txt": ["content-type text/html"],
    });
  });

  it("the SHA must equal --expect-sha when given, else be 40-hex or null", async () => {
    // health answers sha null here, so only the version row's own rule is exercised (the cross-check has its own test)
    const withSha = (sha: unknown) =>
      fakeHost((p, a) =>
        p === "/version.json"
          ? { ...a, body: JSON.stringify({ sha, builtAt: "x" }) }
          : p === "/api/health"
            ? { ...a, body: JSON.stringify({ ok: true, sha: null }) }
            : a,
      ).fetchImpl;
    expect(failing(await verify(BASE, { fetchImpl: withSha(null) }))).toEqual({});
    expect(failing(await verify(BASE, { fetchImpl: withSha("abc") }))).toEqual({ "/version.json": ["version sha not 40-hex or null: abc"] });
    const other = "f".repeat(40);
    expect(failing(await verify(BASE, { fetchImpl: withSha(other), expectSha: SHA }))).toEqual({
      "/version.json": [`version sha ${other} != ${SHA}`],
      // --expect-sha binds both rows: a null health sha is a mismatch too
      "/api/health": [`health sha null != ${SHA}`],
    });
  });

  it("health and version must name the same commit when both name one", async () => {
    const other = "e".repeat(40);
    const { fetchImpl } = fakeHost((p, a) => (p === "/api/health" ? { ...a, body: JSON.stringify({ ok: true, sha: other }) } : a));
    expect(failing(await verify(BASE, { fetchImpl }))).toEqual({ "/version.json": [`version sha ${SHA} != health sha ${other}`] });
    // one side null: no cross-check (each row still checks its own shape)
    const nullHealth = fakeHost((p, a) => (p === "/api/health" ? { ...a, body: JSON.stringify({ ok: true, sha: null }) } : a)).fetchImpl;
    expect(failing(await verify(BASE, { fetchImpl: nullHealth }))).toEqual({});
  });

  it("a request that throws is a failed row, not a crash", async () => {
    const fetchImpl = (async (url: URL) => {
      if (url.pathname === "/robots.txt") throw new TypeError("network");
      return new Response(goodAnswer(url.pathname).body, goodAnswer(url.pathname));
    }) as unknown as typeof fetch;
    const rows = await verify(BASE, { fetchImpl });
    expect(failing(rows)).toEqual({ "/robots.txt": ["request failed: TypeError"] });
    expect(formatTable(rows)).toContain(`${rows.length - 1}/${rows.length} rows match`);
  });
});

describe("right after a change (--settle)", () => {
  /** A host whose answers depend on the seconds since the change; the clock moves only while the script sleeps. */
  async function after(change: (at: number, p: string, a: Answer) => Answer, oldHostSeconds?: number) {
    let at = 0;
    const said: string[] = [];
    const { fetchImpl } = fakeHost((p, a) => change(at, p, a));
    const { result } = await settle(BASE, { fetchImpl, expectSha: SHA, oldHostSeconds, now: () => at, sleep: async (s) => void (at += s), say: (line) => said.push(line) });
    return { ok: result === "green", result, at, said };
  }
  const old = (p: string, a: Answer) =>
    p === "/version.json" ? { ...a, body: JSON.stringify({ sha: "e".repeat(40) }) } : p === "/accessibility" ? { ...a, status: 404 } : a;

  it("old answers in the first two minutes are waited out; green is two clean runs from the third minute on", async () => {
    const { ok, at, said } = await after((s, p, a) => (s < 120 ? old(p, a) : a));
    expect(ok).toBe(true);
    expect(at).toBe(140);
    expect(said[0]).toBe("0 s: wait, maybe still the old build: /accessibility /version.json");
    expect(said.slice(-2)).toEqual(["120 s: clean run 1 of 2", "140 s: clean run 2 of 2"]);
  });

  it("clean from the start is still read until the third minute", async () => {
    expect(await after((_s, _p, a) => a)).toMatchObject({ ok: true, at: 140 });
  });

  it("an old answer in the third minute is red, also after one clean run", async () => {
    expect(await after((_s, p, a) => old(p, a))).toMatchObject({ ok: false, at: 120 });
    expect(await after((s, p, a) => (s === 140 ? old(p, a) : a))).toMatchObject({ ok: false, at: 140 });
  });

  it.each<[string, (p: string, a: Answer) => Answer]>([
    ["a server error", (p, a) => (p === "/en" ? { ...a, status: 503 } : a)],
    ["another site", (p, a) => (p === "/" ? { ...a, body: "<html><title>Parked</title>" } : a)],
    ["a redirect to another host", (p, a) => (p === "/de" ? { status: 302, headers: { location: "https://other.example/" }, body: "" } : a)],
    ["a site that says it is not well", (p, a) => (p === "/api/health" ? { ...a, body: JSON.stringify({ ok: false, sha: SHA }) } : a)],
  ])("%s is red from the first second", async (_name, change) => {
    expect(await after((_s, p, a) => change(p, a))).toMatchObject({ ok: false, at: 0 });
  });

  /** The old host: an older build with its own headers, no health route of ours and no security.txt. */
  const oldHost = (p: string, a: Answer): Answer => {
    const headers = { "content-type": "text/html", server: "Netlify", "x-nf-request-id": "01" };
    return p === "/api/health" || p.startsWith("/.well-known/") ? { status: 404, headers, body: "" } : p === "/version.json" ? { status: 200, headers, body: "<html>" } : { ...a, headers: { ...a.headers, ...headers } };
  };

  it("after a move the old host may answer for the time of its record: never red, never green, then two minutes and two clean runs", async () => {
    const { result, at, said } = await after((s, p, a) => (s < 3_600 ? oldHost(p, a) : a), 75 * 60);
    expect([result, at]).toEqual(["green", 3_580 + 120 + 20]);
    expect(said[0]).toMatch(/^0 s: wait, \d+ of \d+ answers come from the old host$/);
  });

  it("the old host still there after its time is not decided, and a perfect old host is not green", async () => {
    expect(await after((_s, p, a) => oldHost(p, a), 600)).toMatchObject({ result: "old host", at: 600 });
    expect(await after((_s, _p, a) => ({ ...a, headers: { ...a.headers, server: "Netlify" } }))).toMatchObject({ result: "old host", at: 120 });
  });

  it("a 5xx of the old host is waited out like its other answers; the same 5xx without its headers is red at once", async () => {
    const failing = (p: string, a: Answer): Answer => (p === "/en" ? { ...oldHost(p, a), status: 502 } : oldHost(p, a));
    expect(await after((s, p, a) => (s < 200 ? failing(p, a) : a), 3_600)).toMatchObject({ result: "green", at: 180 + 120 + 20 });
    expect(await after((_s, p, a) => (p === "/en" ? { ...a, status: 502 } : oldHost(p, a)), 3_600)).toMatchObject({ result: "red", at: 0 });
    expect(await after((s, p, a) => (s >= 200 && p === "/en" ? { ...a, status: 500 } : oldHost(p, a)), 3_600)).toMatchObject({ result: "red", at: 200 });
  });

  it("the old host that comes back after a clean run starts the count again, and one that only says 404 is never red", async () => {
    expect(await after((s, p, a) => (s === 140 ? oldHost(p, a) : a), 3_600)).toMatchObject({ result: "green", at: 140 + 120 + 20 });
    expect(await after((s, _p, a) => (s < 200 ? { status: 404, headers: { "x-nf-request-id": "01" }, body: "" } : a), 3_600)).toMatchObject({ result: "green", at: 180 + 120 + 20 });
  });

  it("during a move silence is red in the second run in a row; without a move at once", async () => {
    const silentUntil = async (end: number, oldHostSeconds?: number) => {
      const { fetchImpl } = fakeHost();
      let at = 0;
      const { result } = await settle(BASE, {
        fetchImpl: (async (url: URL, init: RequestInit) => { if (at < end) throw new TypeError("network"); return fetchImpl(url, init); }) as unknown as typeof fetch,
        expectSha: SHA, oldHostSeconds, now: () => at, sleep: async (s) => void (at += s),
      });
      return [result, at];
    };
    expect(await silentUntil(10, 3_600)).toEqual(["green", 140]);
    expect(await silentUntil(30, 3_600)).toEqual(["red", 20]);
    expect(await silentUntil(10)).toEqual(["red", 0]);
  });

  it("silence after the count has begun: with a move one run is waited out and two clean runs follow, the next silence is red", async () => {
    const silentAt = async (times: number[], oldHostSeconds?: number, change?: (at: number, p: string, a: Answer) => Answer) => {
      let at = 0;
      const { fetchImpl } = fakeHost((p, a) => change?.(at, p, a) ?? a);
      const { result } = await settle(BASE, {
        fetchImpl: (async (url: URL, init: RequestInit) => { if (url.pathname === "/en" && times.includes(at)) throw new TypeError("network"); return fetchImpl(url, init); }) as unknown as typeof fetch,
        expectSha: SHA, oldHostSeconds, now: () => at, sleep: async (s) => void (at += s),
      });
      return [result, at];
    };
    expect(await silentAt([120], 3_600)).toEqual(["green", 160]);
    expect(await silentAt([140], 3_600)).toEqual(["green", 180]); // The clean run before it does not count any more.
    expect(await silentAt([140, 160], 3_600)).toEqual(["red", 160]);
    expect(await silentAt([120, 160], 3_600)).toEqual(["red", 160]); // Every other run: decided, not read for ever.
    expect(await silentAt([140])).toEqual(["red", 140]);
    // Silence excuses nothing else: an old answer beside it is still red.
    expect(await silentAt([140], 3_600, (s, p, a) => (s === 140 ? old(p, a) : a))).toEqual(["red", 140]);
  });

  it("on a slow line the two minutes begin after the last answer of the old host, not with that run", async () => {
    let at = 0;
    const { fetchImpl } = fakeHost((p, a) => (at < 105 ? oldHost(p, a) : at < 200 && p === "/en" ? { ...a, status: 404 } : a));
    const slow = (async (url: URL, init: RequestInit) => { at += 3; return fetchImpl(url, init); }) as unknown as typeof fetch;
    expect((await settle(BASE, { fetchImpl: slow, expectSha: SHA, oldHostSeconds: 3_600, now: () => at, sleep: async (s) => void (at += s) })).result).toBe("green");
  });

  it("missing pages: a few are waited out, most of what the new host answers is red at once, an unreadable Location too", async () => {
    const missing = { status: 404, headers: {}, body: "" };
    const few = new Set(buildChecks().slice(0, 12).map(({ path }) => path));
    expect(await after((s, p, a) => (s < 60 && few.has(p) ? missing : a))).toMatchObject({ result: "green" });
    const half = new Set(buildChecks().filter((_, i) => i % 2).map(({ path }) => path));
    expect(await after((_s, p, a) => (half.has(p) ? missing : oldHost(p, a)), 3_600)).toMatchObject({ result: "red", at: 0 });
    expect(await after((_s, p, a) => (p === "/en" ? { status: 302, headers: { location: "http://" }, body: "" } : a))).toMatchObject({ result: "red", at: 0 });
  });

  it("a build whose pages are nearly all missing is red at once", async () => {
    expect(await after((_s, p, a) => (p === "/" ? a : { status: 404, headers: {}, body: "" }))).toMatchObject({ result: "red", at: 0 });
  });

  it("one broken connection is asked again, two are red; without the expected commit it does not start", async () => {
    const broken = (times: number) => {
      const { fetchImpl } = fakeHost();
      let left = times;
      return (async (url: URL, init: RequestInit) => {
        if (url.pathname === "/robots.txt" && left-- > 0) throw new TypeError("network");
        return fetchImpl(url, init);
      }) as unknown as typeof fetch;
    };
    let at = 0;
    const go = (times: number) => settle(BASE, { fetchImpl: broken(times), expectSha: SHA, now: () => at, sleep: async (s) => void (at += s) });
    expect((await go(1)).result).toBe("green");
    expect((await go(2)).result).toBe("red");
    await expect(settle(BASE, { fetchImpl: broken(0) })).rejects.toThrow("expected commit");
  });

  it("no answer counts at once, a clean row and an old page do not", () => {
    const row = (status: number | "ERR", problems: string[]) => ({ check: buildChecks()[0], status, location: "", problems });
    expect(countsAtOnce(row("ERR", ["request failed: TypeError"]), BASE)).toBe(true);
    expect(countsAtOnce(row(200, []), BASE)).toBe(false);
    expect(countsAtOnce(row(404, ["status 404 != 200"]), BASE)).toBe(false);
  });
});

describe("arguments", () => {
  it("only red ends with 1; not decided has its own number", () => expect(EXIT).toEqual({ green: 0, red: 1, "old host": 3 }));
  it("takes an origin and an optional 40-hex SHA, nothing else", () => {
    expect(parseArgs([BASE])).toEqual({ base: BASE, expectSha: undefined, settling: false, oldHostSeconds: undefined, turkishRoot: false });
    expect(parseArgs([`${BASE}/`, "--expect-sha", SHA])).toEqual({ base: `${BASE}/`, expectSha: SHA, settling: false, oldHostSeconds: undefined, turkishRoot: false });
    expect(parseArgs([BASE, "--settle", "--expect-sha", SHA])).toEqual({ base: BASE, expectSha: SHA, settling: true, oldHostSeconds: undefined, turkishRoot: false });
    expect(parseArgs([BASE, "--expect-sha", SHA, "--settle", "--old-host-minutes", "75"])).toMatchObject({ settling: true, oldHostSeconds: 75 * 60 });
    for (const wrong of [["--settle"], ["--expect-sha", SHA, "--old-host-minutes", "75"], ["--expect-sha", SHA, "--settle", "--old-host-minutes", "0"], ["--expect-sha", SHA, "--settle", "--old-host-minutes"]]) expect(parseArgs([BASE, ...wrong]).error).toBeTruthy();
    expect(parseArgs([]).error).toBeTruthy();
    expect(parseArgs([`${BASE}/en`]).error).toBeTruthy();
    expect(parseArgs([BASE, "--expect-sha", "abc"]).error).toBeTruthy();
    expect(parseArgs([BASE, "--follow"]).error).toBeTruthy();
  });
});
