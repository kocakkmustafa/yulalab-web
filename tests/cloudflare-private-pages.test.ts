import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as consentRoute } from "@/app/[locale]/motion/consent/route";
import { GET as verifyRoute } from "@/app/[locale]/data-request/verify/route";
import { withAnswerRules } from "../scripts/cloudflare-answer-rules.mjs";
import { browserLanguage, PRIVATE_DIR, PRIVATE_PAGES, privateAnswer, privateVisit, savedLanguage } from "../scripts/cloudflare-private-answer.mjs";
import { makePrivatePages, PRIVATE_FROM_FILE, privatePageProblems, writePrivatePages } from "../scripts/cloudflare-private-pages.mjs";
import { wrapWorker } from "../scripts/cloudflare-static-config.mjs";
import { MOTION_CONSENT_ENDPOINT } from "../src/data/motion-consent-config";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import middleware from "../src/middleware";

// YL-092: the two private pages from a ready file. The same on a real build, compared answer by answer with the site:
// scripts/cloudflare-ready-check.mjs.

const ROUTES = { "/data-request/verify": verifyRoute, "/motion/consent": consentRoute };
const TOKEN = "c0ffee42".repeat(8); // made up
const addresses = Object.keys(PRIVATE_PAGES).flatMap((page) => SUPPORTED_LOCALES.map((l) => ({ page, l, url: l === "tr" ? page : `/${l}${page}` })));
const ask = (url: string, headers: Record<string, string> = {}, method = "GET") => new Request(`https://yulalab.com${url}`, { method, headers });
const visit = (request: Request) => privateVisit(request, SUPPORTED_LOCALES);
const pages = await makePrivatePages(SUPPORTED_LOCALES);

describe("the files", () => {
  it("are on in both profiles, one per page and language", () => {
    expect(PRIVATE_FROM_FILE).toEqual({ preview: true, production: true });
    expect(pages.map((p) => p.name)).toEqual(Object.values(PRIVATE_PAGES).flatMap((f) => SUPPORTED_LOCALES.map((l) => `${f}/${l}`)));
  });

  it.each(addresses)("$url holds letter for letter what the route answers, without the random key", async ({ page, l }) => {
    const r = await ROUTES[page as keyof typeof ROUTES](ask("/"), { params: Promise.resolve({ locale: l }) });
    const [html, file] = [await r.text(), pages.find((p) => p.name === `${PRIVATE_PAGES[page as keyof typeof PRIVATE_PAGES]}/${l}`)!];
    const key = /nonce="([^"]+)"/.exec(html)![1];
    expect(html.replaceAll(` nonce="${key}"`, "")).toBe(file.html);
    const policy = file.headers["content-security-policy"];
    expect(r.headers.get("content-security-policy")).toBe(policy.replace(/(script|style)-src [^;]*/g, `$1-src 'nonce-${key}'`));
    const { "content-security-policy": a, ...same } = Object.fromEntries(r.headers);
    expect({ ...same, "content-security-policy": policy }).toEqual(file.headers);
    expect(a).not.toMatch(/unsafe|sha256/);
    expect(policy).toMatch(/^default-src 'none'; script-src 'sha256-[\w+/]{43}=' 'sha256-[\w+/]{43}='; style-src 'sha256-[\w+/]{43}='; connect-src (?!.*(?:\*|unsafe))/);
  });

  it("ask the committed address, whatever the machine that builds has set for the browser tests", async () => {
    vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", `https://${"a".repeat(20)}.supabase.co/functions/v1/motion-parental-consent`);
    expect(await makePrivatePages(SUPPORTED_LOCALES)).toEqual(pages);
    vi.unstubAllEnvs();
  });

  it("are made by plain Node in the build, with the same text but for the copied date helper", () => {
    const code = `import { makePrivatePages } from "./scripts/cloudflare-private-pages.mjs"; console.log(JSON.stringify(await makePrivatePages(${JSON.stringify(SUPPORTED_LOCALES)})));`;
    const built = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", maxBuffer: 1 << 26 })) as typeof pages;
    const date = (html: string) => html.replace(/const formatDay = [\s\S]*?;\n {2}function resolveLocale/, "");
    expect(built.map((p) => [p.name, date(p.html)])).toEqual(pages.map((p) => [p.name, date(p.html)]));
    for (const { name, html } of built) {
      for (const [, code_] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(code_), name).not.toThrow();
      expect(html, "a helper of a build tool that no browser has").not.toMatch(/__name|__vite|_interop/);
    }
    const helper = /const formatDay = ([\s\S]*?);\n {2}function resolveLocale/.exec(built.find((p) => p.name === "consent/de")!.html)![1];
    expect(new Function(`return (${helper})(new Date(Date.UTC(2026, 11, 24, 12)), "de")`)()).toBe("24. Dezember 2026");
  });
});

describe("who gets the file", () => {
  it("every language at its own address, with and without parameters, GET and HEAD", () => {
    for (const { page, l, url } of addresses) {
      for (const method of ["GET", "HEAD"]) for (const tail of ["", `?token=${TOKEN}`]) {
        expect(visit(ask(`${url}${tail}`, { cookie: `a=b; NEXT_LOCALE=${l}` }, method)), url).toEqual({ page, locale: l, remember: false });
      }
    }
  });

  it.each<[string, Request]>([
    ...["POST", "OPTIONS", "PUT", "DELETE"].map((m): [string, Request] => [m, ask("/motion/consent", {}, m)]),
    ...["/tr/motion/consent", "/EN/motion/consent", "/sv/motion/consent", "/motion/consent/", "/de/motion/consent/", "/motion%2Fconsent", "/motion//consent", "//motion/consent", "/motion/consent/x", "/de/x/motion/consent",
      "/_next/data/b/motion/consent.json", "/data-request/Verify", "/data-request/verif%79", "/constructor/motion/consent", "/data-request", "/"].map((u): [string, Request] => [u, ask(u)]),
    ...["rsc", "next-action", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "x-nextjs-data"].map((h): [string, Request] => [`page data (${h})`, ask("/de/motion/consent", { [h]: "1" })]),
    ["a Turkish address and a German browser", ask("/motion/consent", { "accept-language": "de" })],
    ["a Turkish address and a saved German", ask("/motion/consent", { cookie: "NEXT_LOCALE=de", "accept-language": "tr" })],
    ["a saved choice we do not know", ask("/de/motion/consent", { cookie: "NEXT_LOCALE=sv" })],
    ["two saved choices", ask("/de/motion/consent", { cookie: "NEXT_LOCALE=de; NEXT_LOCALE=tr" })],
  ])("the site answers: %s", (_name, request) => {
    expect(visit(request)).toBeNull();
  });

  it("agrees with the language step of the site in every certain case, also about the cookie", () => {
    const tags = ["tr", "tr-TR", "de", "de-AT", "en-US", "en", "es", "es-MX", "es-419", "pt", "pt-BR", "pt-PT", "zh-CN", "zh-TW", "zh-Hans", "nl", "ca", "ar-EG", "hi-IN", "ko-KR", "ja", "fr-CH", "it", "pl-PL", "id", "*", "x"];
    const browsers = [null, "", "en;q=0", "en;q=0.5,de", "de;q=0.8,en;q=0.9", "en;q=1.0,de;q=0.9", "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7", "de-DE,de;q=0.9,en;q=0.8", ...tags, ...tags.flatMap((a) => ["tr", "de", "de-AT", "es", "en", "zh-Hans", "*"].map((b) => `${a},${b};q=0.9`))];
    const cookies = [undefined, "NEXT_LOCALE=tr", "NEXT_LOCALE=de", "NEXT_LOCALE=sv", "NEXT_LOCALE", "a=NEXT_LOCALE", 'NEXT_LOCALE="de"', "NEXT_LOCALE=d%65"];
    vi.stubEnv("NODE_ENV", "production");
    let certain = 0;
    const wrong: string[] = [];
    for (const page of Object.keys(PRIVATE_PAGES)) for (const l of ["tr", "de", "es-419"]) for (const browser of browsers) for (const cookie of cookies) {
      const headers = { ...(browser === null ? {} : { "accept-language": browser }), ...(cookie ? { cookie } : {}) };
      const url = `https://yulalab.com${l === "tr" ? "" : `/${l}`}${page}`;
      const mine = visit(new Request(url, { headers }));
      if (!mine) continue;
      certain += 1;
      const site = middleware(new NextRequest(url, { headers }));
      const sets = site.headers.get("set-cookie");
      const language = site.headers.has("location") ? "sent on" : (site.headers.get("x-middleware-rewrite") ? "tr" : l);
      if (language !== mine.locale || Boolean(sets) !== mine.remember || (sets && !sets.startsWith(`NEXT_LOCALE=${l}; Path=/`))) wrong.push(`${url} ${browser} ${cookie}: ${language} ${sets}`);
    }
    vi.unstubAllEnvs();
    expect(wrong).toEqual([]);
    expect(certain).toBeGreaterThan(200);
  });

  it("is sure of the browsers people have, and of nothing odd", () => {
    const say = (h: string | null) => browserLanguage(h, SUPPORTED_LOCALES);
    expect([say(null), say("tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"), say("de-DE"), say("en-US,en;q=0.5"), say("pt-BR,pt;q=0.9")]).toEqual([undefined, "tr", "de", "en", "pt-BR"]);
    for (const odd of ["", "*", "tr,*;q=0.5", "de-AT,fr;q=0.9", "zh-CN,zh;q=0.9", "de;q=0.5,en", "de;q=0", "de\u0000", `de,${"en,".repeat(200)}en`]) expect(say(odd), odd).toBeNull();
    expect(savedLanguage(null, SUPPORTED_LOCALES)).toBeUndefined();
    expect(savedLanguage("OTHER_NEXT_LOCALE=de", SUPPORTED_LOCALES)).toBeNull();
  });
});

describe("the answer", () => {
  const SITE = { "X-Content-Type-Options": "nosniff", "Strict-Transport-Security": "x", "Content-Security-Policy": "site", "Referrer-Policy": "site", "X-Robots-Tag": "noindex, nofollow" };
  let dir: string;
  let seen: Request[];
  const env = (status = 200) => ({
    ASSETS: { fetch: async (r: Request) => (seen.push(r), new Response(status === 200 ? readFileSync(path.join(dir, "assets", `${new URL(r.url).pathname}.html`)) : "x", { status, headers: { etag: "x", "cf-cache-status": "HIT", "cache-control": "public" } })) },
  });
  const site = { fetch: async () => new Response("site") };
  const table = async () => (await import(/* @vite-ignore */ `${path.join(dir, "private-pages.mjs")}?${Math.random()}`)).default;
  const problems = (on = true) => privatePageProblems(dir, { locales: SUPPORTED_LOCALES, on });
  beforeEach(() => {
    seen = [];
    dir = mkdtempSync(path.join(tmpdir(), "yl092-"));
    writeFileSync(path.join(dir, "worker.js"), "export default { fetch: async () => new Response('site') };\n");
    writePrivatePages(dir, path.join(dir, "assets"), pages, SUPPORTED_LOCALES);
    wrapWorker(dir, SITE, { privatePages: true });
    writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("carries the page's own headers and the site-wide ones, nothing of the file's", async () => {
    const worker = (await import(/* @vite-ignore */ path.join(dir, "worker.js"))).default;
    const r = await worker.fetch(ask(`/de/motion/consent?token=${TOKEN}`, { cookie: "x=1" }), env(), {});
    const file = pages.find((p) => p.name === "consent/de")!;
    expect([r.status, await r.text()]).toEqual([200, file.html]);
    expect(Object.fromEntries(r.headers)).toEqual({ ...file.headers, vary: "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch", "strict-transport-security": "x", "set-cookie": "NEXT_LOCALE=de; Path=/; Secure; SameSite=lax" });
    expect(await (await worker.fetch(ask("/de/motion/consent", {}, "POST"), env(), {})).text()).toBe("site");
  });

  it("gives nothing of the visitor to the file lookup, and writes nothing to a log", async () => {
    const logs = (["log", "error", "warn", "info", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    await privateAnswer(ask(`/data-request/verify?token=${TOKEN}`, { cookie: `t=${TOKEN}`, "if-none-match": "*", range: "bytes=0-1" }), env(), await table());
    await privateAnswer(ask(`/data-request/verify?token=${TOKEN}`), env(500), await table());
    expect(seen.map((r) => [r.url, r.method, [...r.headers]])).toEqual(Array(2).fill([`https://yulalab.com/${PRIVATE_DIR}/verify/tr`, "GET", []]));
    for (const log of logs) { expect(log).not.toHaveBeenCalled(); log.mockRestore(); }
  });

  it("has no body for HEAD, and leaves it to the site when the file is missing or cannot be read", async () => {
    const head = await privateAnswer(ask("/motion/consent", {}, "HEAD"), env(), await table());
    expect([head!.status, head!.body]).toEqual([200, null]);
    const ready = async (status: number) => withAnswerRules(site, SITE, async (r: Request, e: Parameters<typeof privateAnswer>[1]) => privateAnswer(r, e, await table())).fetch(ask("/motion/consent"), env(status), {});
    for (const status of [404, 307, 500]) expect(await (await ready(status)).text()).toBe("site");
    expect(await privateAnswer(ask("/motion/consent"), { ASSETS: { fetch: () => Promise.reject(new Error("off")) } }, await table())).toBeNull();
    expect(await privateAnswer(ask("/motion/consent"), {} as Parameters<typeof privateAnswer>[1], await table())).toBeNull();
    expect(await privateAnswer(ask("/motion/consent"), env(), { locales: SUPPORTED_LOCALES, headers: {} })).toBeNull();
  });

  it("the deploy guard refuses one changed letter in a script, in a style or in the policy, and a wider policy", () => {
    expect(problems()).toEqual([]);
    const wrong = [expect.stringMatching(/do not belong together: (verify|consent)\/de /)];
    for (const [name, from, to] of [["verify", "location.hash", "location.hasH"], ["consent", "location.reload()", "location.reload( )"], ["verify", "color-scheme: dark", "color-scheme: dArk"], ["consent", "<script>", '<script src="x">']]) {
      const file = path.join(dir, "assets", PRIVATE_DIR, `${name}/de.html`);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace(from, to));
      expect(readFileSync(file, "utf8")).not.toBe(text);
      expect(problems(), `${name}: ${to}`).toEqual(wrong);
      writeFileSync(file, text);
    }
    const file = path.join(dir, "private-pages.mjs");
    const text = readFileSync(file, "utf8");
    const at = text.indexOf('"verify/de"');
    for (const [from, to] of [["'sha256-", "'sha256-A"], ["; style-src", " 'unsafe-inline'; style-src"], ["connect-src 'self'", "connect-src *"], ["no-store", "public"], ["'self'", MOTION_CONSENT_ENDPOINT!], ["no-referrer", "origin"], ["noindex", "index"]]) {
      writeFileSync(file, text.slice(0, at) + text.slice(at).replace(from, to));
      expect(problems(), to).toEqual(wrong);
    }
    writeFileSync(file, "x");
    expect(problems()).toContainEqual(expect.stringMatching(/cannot be read/));
  });

  it("the deploy guard refuses a missing and an additional file, an older answer, a Worker that does not ask, and all of it when switched off", () => {
    expect(problems(false)).toEqual([expect.stringMatching(/although that is switched off/)]);
    writeFileSync(path.join(dir, "assets", PRIVATE_DIR, "verify/sv.html"), "x");
    expect(problems()).toEqual([expect.stringMatching(/not exactly one/)]);
    rmSync(path.join(dir, "assets", PRIVATE_DIR, "verify/sv.html"));
    rmSync(path.join(dir, "assets", PRIVATE_DIR, "verify/de.html"));
    expect(problems()).toEqual([expect.stringMatching(/not exactly one/)]);
    writePrivatePages(dir, path.join(dir, "assets"), pages, SUPPORTED_LOCALES);
    writeFileSync(path.join(dir, "private-answer.mjs"), "// older\n");
    expect(problems()).toEqual([expect.stringMatching(/does not answer the private pages/)]);
    writePrivatePages(dir, path.join(dir, "assets"), pages, SUPPORTED_LOCALES);
    wrapWorker(dir, SITE);
    expect(problems()).toEqual([expect.stringMatching(/does not answer the private pages/)]);
    rmSync(path.join(dir, "assets"), { recursive: true });
    expect(problems(false)).toEqual([]);
  });
});
