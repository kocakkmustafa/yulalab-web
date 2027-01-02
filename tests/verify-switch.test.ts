import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { ENGLISH_PREFIX_STATUS, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { URL_MATRIX } from "./fixtures/url-matrix";
import { resolveRobots } from "next/dist/build/webpack/loaders/metadata/resolve-route-data";
import robots from "../src/app/robots";
import { EXIT,
  CIRCLE,
  circleRows,
  outcome,
  FORMER_ENGLISH,
  HTTP_PATHS,
  LOCALES,
  PRODUCT_SLUGS,
  PROVIDER_MARKS,
  REDIRECTS,
  ROBOTS_TXT,
  SECURITY_HEADERS,
  SECURITY_TXT_CONTACT,
  buildChecks,
  compare,
  countsAtOnce,
  corpExpected,
  formatTable,
  isNameless,
  onlyZoneSettings,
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
    // 14 locale homes, 3 redirects, 2 former English addresses, robots, sitemap, /api/health, /version.json, /privacy
    expect(compared).toBe(14 + REDIRECTS.length + FORMER_ENGLISH.length + 5);
  });

  it("after a way back to a version from before YL-LANG the old addresses are asked for", () => {
    const old = buildChecks({ turkishRoot: true });
    const page = (path: string, rows = old) => rows.find((c) => c.path === path);
    expect([page("/"), page("/en"), page("/tr"), page("/accessibility")]).toMatchObject([{ status: 200, lang: "tr" }, { status: 200, lang: "en" }, undefined, { lang: "tr" }].map((x) => x ?? undefined));
    const now = buildChecks();
    expect([page("/", now), page("/en", now), page("/tr", now), page("/accessibility", now)]).toMatchObject([{ status: 200, lang: "en" }, { status: 308, location: "/" }, { status: 200, lang: "tr" }, { lang: "en" }]);
    expect(FORMER_ENGLISH.every((r) => r.status === ENGLISH_PREFIX_STATUS)).toBe(true);
    expect(parseArgs([BASE, "--turkish-root"])).toMatchObject({ turkishRoot: true });
  });

  it("the security.txt contact line is the one the file and its test carry", () => {
    const file = readFileSync(path.join(ROOT, "public/.well-known/security.txt"), "utf8").split("\n");
    expect(file).toContain(SECURITY_TXT_CONTACT);
    expect(SECURITY_TXT_CONTACT).toBe("Contact: mailto:support@yulalab.com");
  });

  it("robots.txt is, to the letter, what src/app/robots.ts gives through Next's own writer", () => {
    const before = process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;
    try {
      expect(ROBOTS_TXT).toBe(resolveRobots(robots()));
    } finally {
      if (before !== undefined) process.env.NEXT_PUBLIC_SITE_URL = before;
    }
  });

  it("security header expectations equal next.config.mjs values", () => {
    const all = rules.flatMap((r) => r.headers);
    const value = (k: string) => all.find((h) => h.key.toLowerCase() === k)?.value ?? "";
    for (const [name, rule] of Object.entries(SECURITY_HEADERS) as [string, { equals?: string; includes?: string[] }][]) {
      if (rule.equals) expect(value(name), name).toBe(rule.equals);
      for (const part of rule.includes ?? []) expect(value(name), name).toContain(part);
      for (const part of (rule as { directives?: string[] }).directives ?? []) expect(value(name).split("; "), name).toContain(part);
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

function goodAnswer(p: string, origin = BASE): Answer {
  const check = buildChecks().find((c) => c.path === p)!;
  const corp: Record<string, string> = corpExpected(p) ? { "cross-origin-resource-policy": "same-origin" } : {};
  switch (check.kind) {
    case "page":
      return { status: 200, headers: { ...PAGE_HEADERS, ...corp }, body: `<!DOCTYPE html><html lang="${check.lang}">` };
    case "redirect":
      return { status: check.status, headers: { location: check.location!.startsWith("http") ? check.location! : `${origin}${check.location}` }, body: "" };
    case "security-txt":
      return { status: 200, headers: { "content-type": "text/plain" }, body: `# x\n${SECURITY_TXT_CONTACT}\nExpires: 2027-11-01T00:00:00.000Z\n` };
    case "robots":
      return { status: 200, headers: { "content-type": "text/plain" }, body: ROBOTS_TXT };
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
    const a = override(p, goodAnswer(p, url.origin));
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
      "/sitemap.xml": ["sitemap names burunfarki", "sitemap does not list the first page"],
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

const LIVE = "https://yulalab.com";
const WWW = "https://www.yulalab.com";
/** One of our own names: https as above, http as the zone answers it (`send` gives the Location for a http address). */
function ownHost(send: (url: URL) => string | null = (url) => url.href.replace("http:", "https:"), status = 301, override?: (p: string, a: Answer) => Answer) {
  const { fetchImpl } = fakeHost(override);
  const asked: string[] = [];
  const impl = (async (url: URL, init: RequestInit) => {
    asked.push(url.href);
    if (url.protocol === "https:") return fetchImpl(url, init);
    const to = send(url);
    return new Response("", { status, headers: to ? { location: to } : {} });
  }) as unknown as typeof fetch;
  return { fetchImpl: impl, asked };
}

describe("http:// on our own names", () => {
  const deep = HTTP_PATHS[1];

  it("the first page and a deep one with a query go to https in one step, 301 or 308; asked once each", async () => {
    for (const status of [301, 308]) {
      const { fetchImpl, asked } = ownHost(undefined, status);
      const rows = await verify(LIVE, { fetchImpl, expectSha: SHA });
      expect(failing(rows)).toEqual({});
      expect(asked.filter((a) => a.startsWith("http:"))).toEqual(["http://yulalab.com/", `http://yulalab.com${deep}`]);
    }
  });

  it.each<[string, (url: URL) => string | null, number, string]>([
    ["no redirect at all", () => null, 200, "status 200 != 301 or 308; no Location"],
    ["a redirect that is not for good", (u) => u.href.replace("http:", "https:"), 302, "status 302 != 301 or 308"],
    ["the query is lost", (u) => `https://yulalab.com${u.pathname}`, 301, `Location ${LIVE}/projects/lifeos != ${LIVE}${deep}`],
    ["everything goes to the first page", () => `${LIVE}/`, 301, `Location ${LIVE}/ != ${LIVE}${deep}`],
    ["http again", (u) => u.href, 301, `Location http://yulalab.com${deep} != ${LIVE}${deep}`],
    ["the wrong name", (u) => `${WWW}${u.pathname}${u.search}`, 301, `Location ${WWW}${deep} != ${LIVE}${deep}`],
  ])("red: %s", async (_name, send, status, said) => {
    const rows = await verify(LIVE, { fetchImpl: ownHost(send, status).fetchImpl });
    const bad = failing(rows);
    expect(Object.keys(bad).every((p) => p.startsWith("http://yulalab.com/"))).toBe(true);
    expect(bad[`http://yulalab.com${deep}`].join("; ")).toBe(said);
    expect(onlyZoneSettings(rows)).toBe(true);
  });

  it("on www both ways are right: first to https on its own name, or with the redirect rule straight to the root", async () => {
    const own = ownHost().fetchImpl;
    const ruled = ownHost((u) => `${LIVE}${u.pathname}${u.search}`).fetchImpl;
    const elsewhere = ownHost((u) => `https://other.example${u.pathname}`).fetchImpl;
    expect(failing(await verify(WWW, { fetchImpl: own }))).toEqual({});
    expect(failing(await verify(WWW, { fetchImpl: ruled }))).toEqual({});
    expect(Object.keys(failing(await verify(WWW, { fetchImpl: elsewhere })))).toHaveLength(2);
  });

  it("a preview address and this computer have no such switch, so they are not asked", () => {
    for (const base of [BASE, "http://localhost:3000", "https://yulalab.com.example.test", "https://notyulalab.com"]) expect(buildChecks({ base }).some((c) => c.kind === "step"), base).toBe(false);
    expect(buildChecks({ base: `${LIVE}/` }).filter((c) => c.kind === "step").map((c) => c.path)).toEqual(HTTP_PATHS.map((p) => `http://yulalab.com${p}`));
  });

  it("--leads-to-root asks only for the way to the root, https and http", async () => {
    const all = (to: (path: string) => string, status = 301) => (async (url: URL) => new Response("", { status, headers: { location: to(url.pathname + url.search) } })) as unknown as typeof fetch;
    const rows = await verify(WWW, { fetchImpl: all((p) => LIVE + p), leadsToRoot: true });
    expect(rows.map((r) => r.check.path)).toEqual([...HTTP_PATHS.map((p) => WWW + p), ...HTTP_PATHS.map((p) => `http://www.yulalab.com${p}`)]);
    expect(failing(rows)).toEqual({});
    // Without the rule: https stays on www (here: sends to itself), http is still in order.
    expect(Object.keys(failing(await verify(WWW, { fetchImpl: all((p) => WWW + p), leadsToRoot: true })))).toEqual(HTTP_PATHS.map((p) => WWW + p));
    expect(Object.keys(failing(await verify(WWW, { fetchImpl: all(() => `${LIVE}/`), leadsToRoot: true })))).toHaveLength(2);
    expect(Object.keys(failing(await verify(WWW, { fetchImpl: all((p) => LIVE + p, 302), leadsToRoot: true })))).toHaveLength(4);
  });
});

describe("nothing that a provider adds on the way", () => {
  // Made-up answers, written after what the provider's own documents show.
  const ADDITIONS: [string, string, string][] = [
    ["the page counter", `<script defer src="https://static.cloudflareinsights.com/beacon.min.js/v1" data-cf-beacon='{"token":"0"}'></script>`, "cloudflareinsights.com"],
    ["a counter from our own address", `<script defer src="/x.js" data-cf-beacon='{"token":"0"}'></script>`, "data-cf-beacon"],
    ["a hidden mail address", `<a href="/cdn-cgi/l/email-protection#00">x</a>`, "/cdn-cgi/"],
    ["the mark of a hidden mail address", `<span class="__cf_email__" data-cfemail="00">x</span>`, "data-cfemail"],
    ["the script that shows it again", `<script data-cfasync="false" src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script>`, "/cdn-cgi/"],
    ["the script loader", `<script src="/x/Rocket-Loader.min.js" data-cf-settings="0-|49" defer></script>`, "rocket-loader"],
    ["the check of the browser", `<script>a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js'</script>`, "/cdn-cgi/"],
  ];
  it.each(ADDITIONS)("%s is red on the first page, /contact and /privacy", async (_name, html, mark) => {
    const pages = ["/", "/contact", "/privacy"];
    const { fetchImpl } = fakeHost((p, a) => (pages.includes(p) ? { ...a, body: `${a.body}${html}` } : a));
    const rows = await verify(BASE, { fetchImpl });
    const bad = failing(rows);
    expect(Object.keys(bad)).toEqual(expect.arrayContaining(pages));
    expect(Object.keys(bad)).toHaveLength(3);
    for (const p of pages) expect(bad[p]).toContain(`added on the way: ${mark}`);
    expect(onlyZoneSettings(rows)).toBe(true);
  });

  it("every mark has a made-up answer that shows it", () => {
    for (const mark of PROVIDER_MARKS) expect(ADDITIONS.some(([, html]) => html.toLowerCase().includes(mark)), mark).toBe(true);
  });

  it("robots.txt: lines before our text, another text and one letter less are red", async () => {
    const said = async (body: string) => {
      const rows = await verify(BASE, { fetchImpl: fakeHost((p, a) => (p === "/robots.txt" ? { ...a, body } : a)).fetchImpl });
      return [failing(rows)["/robots.txt"], onlyZoneSettings(rows)];
    };
    expect(await said(`# managed\nUser-agent: GPTBot\nDisallow: /\n\n${ROBOTS_TXT}`)).toEqual([["added on the way: lines in robots.txt"], true]);
    expect(await said("User-agent: *\nDisallow: /\n")).toEqual([["robots.txt is not our text"], false]);
    expect(await said(ROBOTS_TXT.slice(0, -2))).toEqual([["robots.txt is not our text"], false]);
  });

  it("headers that the provider adds are said, not red; the old host's are not said", async () => {
    const added = { "speculation-rules": '"/cdn-cgi/speculation"', nel: "{}" };
    const rows = await verify(BASE, { fetchImpl: fakeHost((_p, a) => ({ ...a, headers: { ...a.headers, ...added } })).fetchImpl });
    expect(failing(rows)).toEqual({});
    expect(formatTable(rows)).toContain("NOTE headers that the provider adds to pages: speculation-rules, nel (");
    expect(formatTable(await verify(BASE, { fetchImpl: fakeHost().fetchImpl }))).not.toContain("NOTE");
  });

  it("over http, another site or an error is no setting of ours", async () => {
    const said = async (send: (url: URL) => string | null, status: number) => onlyZoneSettings(await verify(LIVE, { fetchImpl: ownHost(send, status).fetchImpl }));
    expect(await said(() => "https://other.example/", 301)).toBe(false);
    expect(await said(() => null, 404)).toBe(false);
    expect(await said(() => null, 200)).toBe(true);
  });

  it("a fault of the build beside it is not called a setting of the zone", async () => {
    const { fetchImpl } = fakeHost((p, a) => (p === "/" ? { ...a, body: `${a.body}/cdn-cgi/` } : p === "/pl" ? { ...a, status: 404 } : a));
    expect(onlyZoneSettings(await verify(BASE, { fetchImpl }))).toBe(false);
    expect(onlyZoneSettings(await verify(BASE, { fetchImpl: fakeHost().fetchImpl }))).toBe(false);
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

  /** Every address of the name fails with this code of the resolver, or of the connection, while `broken(at)`. */
  async function unnamed(broken: (at: number) => string | undefined, oldHostSeconds?: number, change?: (at: number, p: string, a: Answer) => Answer) {
    let at = 0;
    let asked = 0;
    const said: string[] = [];
    const { fetchImpl } = fakeHost((p, a) => change?.(at, p, a) ?? a);
    const { result } = await settle(BASE, {
      fetchImpl: (async (url: URL, init: RequestInit) => {
        const code = broken(at);
        if (code) { asked++; throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }); }
        return fetchImpl(url, init);
      }) as unknown as typeof fetch,
      expectSha: SHA, oldHostSeconds, now: () => at, sleep: async (s) => void (at += s), say: (line) => said.push(line),
    });
    return { result, at, said, asked };
  }

  it.each(["ENOTFOUND", "EAI_AGAIN"])("during a move a name without an answer (%s) is waited out for the given minutes, said in words, and red only after them", async (code) => {
    const back = await unnamed((s) => (s < 1_800 ? code : undefined), 35 * 60);
    expect(back).toMatchObject({ result: "green", at: 1_780 + 120 + 20 });
    expect(back.said[0]).toBe("0 s: wait, the name has no answer yet; that is red only after 35 minutes");
    // One name for all rows: a run asks it twice, not twice for each row, or a slow resolver would eat the time.
    expect(back.asked).toBe((1_800 / 20) * 2);
    expect(await unnamed(() => code, 35 * 60)).toMatchObject({ result: "red", at: 35 * 60 });
    expect(await unnamed(() => code)).toMatchObject({ result: "red", at: 0 });
  });

  it("the wait for a name covers nothing else: a refused connection, a bad certificate, a 5xx or another site", async () => {
    for (const code of ["ECONNREFUSED", "ERR_TLS_CERT_ALTNAME_INVALID", "ETIMEDOUT"]) expect(await unnamed(() => code, 35 * 60), code).toMatchObject({ result: "red", at: 20 });
    // A name that comes and goes, then a new host that fails: red in that run.
    expect(await unnamed((s) => (s < 60 ? "ENOTFOUND" : undefined), 35 * 60, (_s, p, a) => (p === "/en" ? { ...a, status: 503 } : a))).toMatchObject({ result: "red", at: 60 });
    // The missing name does not use up the one run that a broken connection has.
    expect(await unnamed((s) => (s < 60 ? "ENOTFOUND" : s === 60 ? "ECONNRESET" : undefined), 35 * 60)).toMatchObject({ result: "green", at: 40 + 120 + 20 });
    expect(await unnamed((s) => (s === 120 || s === 160 ? "ENOTFOUND" : s === 200 ? "ECONNRESET" : undefined), 35 * 60)).toMatchObject({ result: "green", at: 160 + 120 + 20 });
  });

  it("a name that is lost and an old host in turns: waited out, then the two minutes, then two clean runs", async () => {
    const back = await unnamed((s) => (s >= 600 && s < 1_200 ? "ENOTFOUND" : undefined), 35 * 60, (s, p, a) => (s < 600 ? oldHost(p, a) : a));
    expect(back).toMatchObject({ result: "green", at: 1_180 + 120 + 20 });
    // An old page in the first two minutes after the name is back is no fault of the build.
    expect(await unnamed((s) => (s < 1_200 ? "ENOTFOUND" : undefined), 35 * 60, (s, p, a) => (s === 1_200 ? old(p, a) : a))).toMatchObject({ result: "green", at: 1_320 });
  });

  it("the old host and a missing name in one run, after the time: not decided, never red", async () => {
    const run = async (oldHostSeconds: number) => {
      let at = 0;
      let asked = 0;
      const { fetchImpl } = fakeHost((p, a) => oldHost(p, a));
      const { result } = await settle(BASE, {
        fetchImpl: (async (url: URL, init: RequestInit) => {
          if (asked++ > 2) throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
          return fetchImpl(url, init);
        }) as unknown as typeof fetch,
        expectSha: SHA, oldHostSeconds, now: () => at, sleep: async (s) => { at += s; asked = 0; },
      });
      return [result, at];
    };
    expect(await run(600)).toEqual(["old host", 600]);
  });

  it("a connection that ran out of time asks for the name by itself: a slow resolver is a missing name, a slow host is not", async () => {
    const timeout = new TypeError("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    expect(await isNameless(timeout, "x", async () => { throw Object.assign(new Error("x"), { code: "EAI_AGAIN" }); })).toBe(true);
    expect(await isNameless(timeout, "x", async () => ({ address: "192.0.2.1" }))).toBe(false);
    expect(await isNameless(new DOMException("x", "TimeoutError"), "x", async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); })).toBe(true);
    const never = async () => { throw new Error("the name must not be asked for"); };
    expect(await isNameless(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }), "x", never)).toBe(false);
    expect(await isNameless(new TypeError("fetch failed", { cause: { code: "EAI_FAIL" } }), "x", never)).toBe(true);
  });

  it("a host that gives no answer is not asked for every address: three, twice each", async () => {
    let asked = 0;
    const rows = await verify(BASE, { askTwice: true, fetchImpl: (async () => { asked++; throw new TypeError("network"); }) as unknown as typeof fetch });
    expect(asked).toBe(6);
    expect(rows).toHaveLength(buildChecks().length);
    expect(rows.every((r) => r.status === "ERR" && !r.noName)).toBe(true);
    expect(rows[5].problems).toEqual(["request failed: not asked, the host gives no answer"]);
  });

  it("a page of the provider or a missing step to https is waited out for two minutes, then red", async () => {
    let at = 0;
    const said: string[] = [];
    const { fetchImpl } = ownHost(() => null, 200);
    const { result, rows } = await settle(LIVE, { fetchImpl, expectSha: SHA, oldHostSeconds: 2_100, now: () => at, sleep: async (s) => void (at += s), say: (line) => said.push(line) });
    expect([result, at, onlyZoneSettings(rows)]).toEqual(["red", 120, true]);
    expect(said[0]).toContain("http://yulalab.com/");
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
    expect(parseArgs([BASE])).toEqual({ base: BASE, expectSha: undefined, settling: false, oldHostSeconds: undefined, turkishRoot: false, leadsToRoot: false });
    expect(parseArgs([WWW, "--leads-to-root"])).toMatchObject({ base: WWW, leadsToRoot: true });
    for (const wrong of [[BASE, "--leads-to-root"], [LIVE, "--leads-to-root"], [WWW, "--leads-to-root", "--turkish-root"]]) expect(parseArgs(wrong).error).toBeTruthy();
    expect(parseArgs([`${BASE}/`, "--expect-sha", SHA])).toEqual({ base: `${BASE}/`, expectSha: SHA, settling: false, oldHostSeconds: undefined, turkishRoot: false, leadsToRoot: false });
    expect(parseArgs([BASE, "--settle", "--expect-sha", SHA])).toEqual({ base: BASE, expectSha: SHA, settling: true, oldHostSeconds: undefined, turkishRoot: false, leadsToRoot: false });
    expect(parseArgs([BASE, "--expect-sha", SHA, "--settle", "--old-host-minutes", "75"])).toMatchObject({ settling: true, oldHostSeconds: 75 * 60 });
    for (const wrong of [["--settle"], ["--expect-sha", SHA, "--old-host-minutes", "75"], ["--expect-sha", SHA, "--settle", "--old-host-minutes", "0"], ["--expect-sha", SHA, "--settle", "--old-host-minutes"]]) expect(parseArgs([BASE, ...wrong]).error).toBeTruthy();
    expect(parseArgs([]).error).toBeTruthy();
    expect(parseArgs([`${BASE}/en`]).error).toBeTruthy();
    expect(parseArgs([BASE, "--expect-sha", "abc"]).error).toBeTruthy();
    expect(parseArgs([BASE, "--follow"]).error).toBeTruthy();
  });
});

describe("inputs that must not end green", () => {
  const marked = fakeHost((_p, a) => ({ ...a, headers: { ...a.headers, "x-nf-request-id": "01" } }));

  it("an old host whose rows all match is not decided, unless it is the one asked about", async () => {
    const rows = await verify(BASE, { fetchImpl: marked.fetchImpl, expectSha: SHA });
    expect(failing(rows)).toEqual({});
    expect(outcome(rows)).toBe("old host");
    expect(outcome(rows, { turkishRoot: true })).toBe("green");
    const redirect = (async (url: URL) => new Response("", { status: 301, headers: { location: LIVE + url.pathname + url.search, server: "Netlify" } })) as unknown as typeof fetch;
    const www = await verify(WWW, { fetchImpl: redirect, leadsToRoot: true });
    expect(failing(www)).toEqual({});
    expect(outcome(www)).toBe("old host");
    expect(outcome(await verify(BASE, { fetchImpl: fakeHost().fetchImpl }))).toBe("green");
  });

  it("the way back to a version with English at /en is red while /en is permanent here, and says 307", async () => {
    const permanent = ENGLISH_PREFIX_STATUS === 308;
    expect(circleRows(true)).toHaveLength(permanent ? 1 : 0);
    expect(circleRows(true, [{ path: "/en", status: 307, location: "/" }])).toEqual([]);
    expect(circleRows(false)).toEqual([]);
    const [row] = circleRows(true, [{ path: "/en", status: 308, location: "/" }]);
    expect(row.problems).toEqual([CIRCLE]);
    expect(CIRCLE).toContain("back to 307");
    expect(countsAtOnce(row, BASE)).toBe(true);
    const rows = await verify(BASE, { fetchImpl: fakeHost().fetchImpl, turkishRoot: true });
    expect(rows.filter((r) => r.check.kind === "circle")).toHaveLength(permanent ? 1 : 0);
  });

  it("another spelling of a name is refused: it would leave the http rows out", () => {
    for (const base of ["https://YulaLab.com", "https://yulalab.com:443", "https://yulalab.com.", "http://yulalab.com:80/"]) expect(parseArgs([base]).error, base).toMatch(/plainly/);
    for (const base of [LIVE, `${WWW}/`, "http://localhost:3345", "http://127.0.0.1:3000"]) expect(parseArgs([base]).error, base).toBeUndefined();
  });

  it("a wider content policy and a sitemap without the first page are red", async () => {
    const { fetchImpl } = fakeHost((p, a) => {
      if (p === "/") return { ...a, headers: { ...a.headers, "content-security-policy": "default-src 'self' https: 'unsafe-eval'; object-src 'none'; frame-ancestors 'none'" } };
      if (p === "/sitemap.xml") return { ...a, body: "<urlset></urlset>" };
      return a;
    });
    expect(failing(await verify(BASE, { fetchImpl }))).toEqual({
      "/": ["content-security-policy lacks default-src 'self'"],
      "/sitemap.xml": ["sitemap does not list the first page"],
    });
  });
});

describe("started as a program", () => {
  /** Runs the script against a server of this computer that answers everything with `headers` and 404. */
  async function run(args: string[], headers: Record<string, string> = {}, script = path.join(ROOT, "scripts/verify-switch.mjs")) {
    const server = createServer((_req, res) => void res.writeHead(404, headers).end());
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const child = spawn(process.execPath, [script, ...args.map((a) => (a === "BASE" ? base : a))]);
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const code = await new Promise((done) => child.on("close", done));
      return { code, out };
    } finally {
      server.close();
    }
  }

  it("ends with 64 on a wrong argument, 1 on a red row, 3 on the old host", async () => {
    expect(await run(["nonsense"])).toMatchObject({ code: 64 });
    expect(await run(["BASE"])).toMatchObject({ code: 1 });
    const old = await run(["BASE"], { server: "Netlify" });
    expect(old.code).toBe(3);
    expect(old.out).toContain("NOT DECIDED");
  }, 30_000);

  it("with --settle a red result ends with 1", async () => {
    const got = await run(["BASE", "--settle", "--expect-sha", "a".repeat(40)]);
    expect(got.code).toBe(1);
    expect(got.out).toMatch(/^RED$/m);
  }, 30_000);

  it("with --turkish-root says why the way back is red", async () => {
    const back = await run(["BASE", "--turkish-root"], { server: "Netlify" });
    expect(back.code).toBe(1);
    expect(back.out.includes(CIRCLE)).toBe(ENGLISH_PREFIX_STATUS === 308);
  }, 30_000);

  it("runs through a linked folder too", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "switch-link-"));
    try {
      symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "linked"));
      const got = await run(["nonsense"], {}, path.join(dir, "linked/verify-switch.mjs"));
      expect(got.code).toBe(64);
      expect(got.out).toContain("usage:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
