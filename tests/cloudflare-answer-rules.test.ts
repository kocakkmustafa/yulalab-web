import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { imageConfigDefault } from "next/dist/shared/lib/image-config";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presentationImageUrl } from "@/components/experience/useShowcaseTextures";
import { LADDER } from "../scripts/build/image-variants.mjs";
import { applyAnswerRules, LANGUAGE_MATCHER, READY_WIDTHS, withAnswerRules, WRAPPED_WORKER } from "../scripts/cloudflare-answer-rules.mjs";
import { isOwnDataRedirect, sameAnswer } from "../scripts/cloudflare-local.mjs";
import { loadConfig, siteWideHeaders, wrapWorker } from "../scripts/cloudflare-static-config.mjs";

// YL-033: the rules around everything the Worker answers. The same on a real build in wrangler dev:
// scripts/cloudflare-headers-check.mjs.
const SITE = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "site", "Referrer-Policy": "site", "Cross-Origin-Resource-Policy": "same-origin" };
const YEAR = "s-maxage=31536000, stale-while-revalidate=2592000";
const COOKIE = "NEXT_LOCALE=en; Path=/; Secure; SameSite=lax";
type Init = { status?: number; method?: string; headers?: Record<string, string> };
const answer = (url: string, { status = 200, method = "GET", headers = {} }: Init = {}) =>
  applyAnswerRules(new Request(`https://yulalab.com${url}`, { method }), new Response(null, { status, headers }), SITE);
const cache = (url: string, init?: Init) => answer(url, init).headers.get("cache-control");

describe("the redirect of /_next/data/ (scripts/cloudflare-headers-check.mjs)", () => {
  const url = "/_next/data/build1/en/data-request/verify.json?token=ab";
  const own = "/data-request/verify?token=ab";
  it("is right only as a redirect to exactly this page's own address", () => {
    expect([307, 308].map((status) => isOwnDataRedirect(url, status, own))).toEqual([true, true]);
  });
  it.each([
    ["another site", url, 307, `https://evil.example${own}`],
    ["another site without a scheme", url, 307, `//evil.example${own}`],
    ["another page", url, 307, "/motion/consent?token=ab"],
    ["another query", url, 307, "/data-request/verify?token=cd"],
    ["an answer that is no redirect", url, 200, own],
    ["another redirect status", url, 302, own],
    ["an address outside /_next/data/", "/en/data-request/verify?token=ab", 307, own],
    ["another site, named in the address asked for", "/_next/data/build/en//evil.example/x.json", 307, "//evil.example/x"],
    ["the same with a backslash", "/_next/data/build/en/\\evil.example/x.json", 307, "/\\evil.example/x"],
    ["a language that has its own pages", url.replace("/en/", "/tr/"), 307, own],
  ])("is refused: %s", (_name, asked, status, target) => {
    expect(isOwnDataRedirect(asked, status, target)).toBe(false);
  });
});

describe("the same answer from two copies of one build (scripts/cloudflare-ready-check.mjs)", () => {
  const etag = (c: string) => `"${c.repeat(32)}"`;
  const headers: Record<string, string> = { "cf-cache-status": "HIT", etag: etag("a"), "x-frame-options": "DENY", "content-security-policy": "script-src 'nonce-abc+/='" };
  const page = { status: 200, headers, body: '<html lang="tr"><p>One text</p></html>' };
  it("is the same with another nonce and another ETag of the asset layer", () => {
    expect(sameAnswer(page, page)).toBe(true);
    expect(sameAnswer(page, { ...page, headers: { ...headers, etag: etag("b"), "content-security-policy": "script-src 'nonce-xyz='" } })).toBe(true);
  });
  const without = (name: string) => Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
  it.each([
    ["one character of the text", { ...page, body: page.body.replace("text", "test") }],
    ["the status", { ...page, status: 404 }],
    ["another header", { ...page, headers: { ...headers, "x-frame-options": "SAMEORIGIN" } }],
    ["a header that is gone", { ...page, headers: without("x-frame-options") }],
    ["a header more", { ...page, headers: { ...headers, "set-cookie": "a=b" } }],
    ["no ETag", { ...page, headers: without("etag") }],
    ["a weak ETag", { ...page, headers: { ...headers, etag: `W/${etag("a")}` } }],
  ])("is another one: %s", (_name, other) => {
    expect(sameAnswer(page, other)).toBe(false);
  });
  it("compares the ETag whole when the answer is not of the asset layer", () => {
    const worker = without("cf-cache-status");
    expect(sameAnswer({ ...page, headers: worker }, { ...page, headers: { ...worker, etag: etag("b") } })).toBe(false);
  });
});

describe("cache", () => {
  it("never lets a shared cache keep a page that was chosen by language", () => {
    expect(cache("/privacy", { headers: { "Cache-Control": YEAR } })).toBe("private, max-age=0, must-revalidate");
    expect(cache("/", { status: 307 })).toBe("no-store");
    expect(cache("/studio", { status: 307, headers: { "Cache-Control": YEAR } })).toBe("no-store");
    expect(cache("/", { method: "POST", headers: { "Cache-Control": YEAR } })).toBe("no-store");
    expect(cache("/sv/privacy", { status: 404 })).toBe("no-store");
  });

  it.each([200, 307, 308, 404])("never lets a shared cache keep an answer %i with a cookie, whatever the address", (status) => {
    for (const url of ["/tr", "/robots.txt", "/_next/x"]) {
      for (const own of ["", YEAR, "public, max-age=300"]) {
        expect(cache(url, { status, headers: { "Set-Cookie": COOKIE, ...(own ? { "Cache-Control": own } : {}) } }), `${url} ${own}`).toMatch(/^(no-store|private, .*)$/);
      }
    }
  });

  it("keeps what is the same for everybody, without the year in shared caches", () => {
    expect(cache("/version.json", { headers: { "Cache-Control": YEAR } })).toBe("public, max-age=0, must-revalidate");
    const feed = "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400";
    expect(cache("/rss.xml", { headers: { "Cache-Control": feed } })).toBe(feed);
    expect(cache("/privacy/", { status: 308 })).toBeNull();
  });

  it("stores no API answer and keeps a stricter header as it is", () => {
    expect(cache("/api/leads", { status: 405 })).toBe("no-store");
    expect(cache("/api/leads", { status: 503, method: "POST" })).toBe("no-store");
    expect(cache("/data-request/verify", { headers: { "Cache-Control": "private, no-store, max-age=0" } })).toBe("private, no-store, max-age=0");
  });

  it("decides by language exactly where src/middleware.ts does", () => {
    const source = readFileSync(path.resolve(__dirname, "../src/middleware.ts"), "utf8");
    expect(source).toContain(`matcher: [${JSON.stringify(LANGUAGE_MATCHER)}]`);
  });
});

describe("security headers", () => {
  it("fills an answer given before OpenNext adds them, and changes no later one", () => {
    expect(Object.fromEntries(answer("/tr", { status: 307 }).headers)).toMatchObject({ "x-content-type-options": "nosniff", "content-security-policy": "site", "cross-origin-resource-policy": "same-origin" });
    const late = answer("/robots.txt", { headers: { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "own" } });
    expect(late.headers.get("content-security-policy")).toBe("own");
    expect(late.headers.has("cross-origin-resource-policy")).toBe(false);
    expect(answer("/_next/image?url=x").headers.has("cross-origin-resource-policy")).toBe(false);
  });

  it.each(["/data-request/verify", "/de/motion/consent", "/motion/consent/?token=x", "/data-request%2Fverify", "/EN/Data-Request/verify", "/data-request//verify?token=x", "/_next/data/b1/en/motion/consent.json"])(
    "%s: a redirect or refusal is not stored, not indexed and sends no referrer", (url) => {
      for (const init of [{ status: 308 }, { status: 307 }, { status: 405, method: "POST", headers: { "X-Content-Type-Options": "nosniff" } },
        { headers: { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "site", "Referrer-Policy": "site" } }] as Init[]) {
        const { headers } = answer(url, init);
        expect(headers.get("cache-control")).toBe("no-store");
        expect(headers.get("referrer-policy")).toBe("no-referrer");
        expect(headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
        expect(headers.get("content-security-policy")).toMatch(/^default-src 'none'/);
      }
    });

  it("leaves the policy of the private page itself alone", () => {
    const own = { "Content-Security-Policy": "script-src 'nonce-a'", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
    expect(answer("/motion/consent", { headers: own }).headers.get("content-security-policy")).toBe("script-src 'nonce-a'");
  });
});

it("passes status, body, every cookie, the arguments and a failure through", async () => {
  const headers = new Headers([["Set-Cookie", "a=1"], ["Set-Cookie", "b=2"]]);
  const site = { fetch: vi.fn(async () => new Response("text", { status: 404, headers })) };
  const [request, env, ctx] = [new Request("https://yulalab.com/x"), {}, {}];
  const r = await withAnswerRules(site, SITE).fetch(request, env, ctx);
  expect([r.status, await r.text(), r.headers.getSetCookie()]).toEqual([404, "text", ["a=1", "b=2"]]);
  expect(site.fetch).toHaveBeenCalledWith(request, env, ctx);
  const broken = { fetch: async () => { throw new Error("broken"); } };
  await expect(withAnswerRules(broken, SITE).fetch(request, env, ctx)).rejects.toThrow("broken");
});

// YL-031b. On a real build: cloudflare-proof.mjs.
describe("requests the generated Worker never sees", () => {
  const ask = async (url: string, init?: RequestInit) => {
    const site = { fetch: vi.fn(async () => new Response("site")) };
    return { site, r: await withAnswerRules(site, SITE).fetch(new Request(`https://yulalab.com${url}`, init), {}, {}) };
  };

  it.each(["/cdn-cgi/image/width=64/https://foreign.example/a.png", "/x/../cdn-cgi/image/w=1/a.png", "/cdn-cgi\\image/w=1/a.png", "//cdn-cgi/image/w=1/a.png",
    "/CDN-CGI/image/w=1/a.png", "/cdn-cgi%2Fimage/w=1/a.png", "/cdn-cgi", "/cdn-cgi/other"])("%s never reaches the generated Worker", async (url) => {
    for (const init of [{}, { method: "POST" }, { headers: { "x-prerender-revalidate": "x" } }]) {
      const { site, r } = await ask(url, init);
      expect(site.fetch).not.toHaveBeenCalled();
      expect([r.status, r.headers.get("cache-control"), r.headers.get("content-security-policy")]).toEqual([404, "no-store", "site"]);
    }
  });

  it.each(["https://foreign.example/a.png", "//foreign.example/a.png", "/\\foreign.example/a.png", "https://braavolabs.com/a.png", "data:image/png,x", "", "/\t/foreign.example/a.png", "//",
    "/cdn-cgi/image/w=1/https://foreign.example/a.png", "/x/../cdn-cgi/image/w=1/a.png", "/CDN-CGI%2Fimage/w=1/a.png", "/%ff", "/100%.png"])(
    "refuses a picture from %j, also from a host the site names", async (address) => {
      for (const url of [`/_next/image?w=640&q=75&url=${encodeURIComponent(address)}`, `/_next/image/?url=%2Fa.png&url=${encodeURIComponent(address)}`]) {
        const { site, r } = await ask(url);
        expect(site.fetch).not.toHaveBeenCalled();
        expect([r.status, r.headers.get("cache-control")]).toEqual([400, "no-store"]);
      }
    });

  it.each(["/", "/_next/image?url=%2Fbrand%2Fa.png&w=640&q=75", "/en/cdn-cgi/image", "/cdn-cgi-x", "/_next/image?url=%2Fcdn-cgi-x%2Fa.png", "/%ff"])("%s goes on to the site", async (url) => {
    expect((await ask(url)).site.fetch).toHaveBeenCalledOnce();
  });
});

describe("ready pictures instead of the original (YL-098)", () => {
  const ICON = presentationImageUrl("/projects/lifeos/icon.png"); // the address the scene itself asks for
  const files = new Map([["/_img/projects/lifeos/icon-640w.webp", "small"], ["/_img/projects/lifeos/icon-828w.webp", "wider"]]);
  const ask = async (url: string, init: RequestInit = {}) => {
    const ASSETS = {
      fetch: async (r: Request) => {
        const at = new URL(r.url).pathname;
        if (!files.has(at)) return new Response("none", { status: 404 });
        if (r.headers.get("If-None-Match") === '"v1"') return new Response(null, { status: 304, headers: { ETag: '"v1"' } });
        return new Response(files.get(at), { headers: { "Content-Type": "image/webp", ETag: '"v1"' } });
      },
    };
    const site = { fetch: vi.fn(async () => new Response("original")) };
    const r = await withAnswerRules(site, SITE).fetch(new Request(`https://yulalab.com${url}`, { headers: { Accept: "image/avif,image/webp,*/*" }, ...init }), { ASSETS }, {});
    return { r, site: site.fetch, body: await r.text() };
  };

  it("gives the small file, to be asked for again, with the sandbox policy of a picture and the site's other headers", async () => {
    const { r, site, body } = await ask(ICON);
    expect([r.status, body, site.mock.calls.length]).toEqual([200, "small", 0]);
    expect(Object.fromEntries(r.headers)).toMatchObject({
      "content-type": "image/webp", etag: '"v1"', vary: "Accept", "cache-control": "public, max-age=0, must-revalidate",
      "content-security-policy": expect.stringContaining("sandbox"), "x-content-type-options": "nosniff",
    });
    expect(r.headers.has("cross-origin-resource-policy")).toBe(false);
  });

  it("a failing file store leaves the answer to the site", async () => {
    const site = { fetch: vi.fn(async () => new Response("original")) };
    const ASSETS = { fetch: async () => { throw new Error("store"); } };
    const r = await withAnswerRules(site, SITE).fetch(new Request(`https://yulalab.com${ICON}`, { headers: { Accept: "image/webp" } }), { ASSETS }, {});
    expect(await r.text()).toBe("original");
  });

  it("answers 304 when the browser has it, and takes the next wider file for 750", async () => {
    expect((await ask(ICON, { headers: { Accept: "image/webp", "If-None-Match": '"v1"' } })).r.status).toBe(304);
    expect((await ask(ICON.replace("w=640", "w=750"))).body).toBe("wider");
  });

  it.each([
    ["no such file", "/_next/image?url=%2Fprojects%2Fx%2Ficon.png&w=640&q=75", {}],
    ["a browser without WebP", ICON, { headers: { Accept: "image/png" } }],
    ["another method", ICON, { method: "POST" }],
    ["another quality", ICON.replace("q=75", "q=1"), {}],
    ["a width Next does not know", ICON.replace("w=640", "w=641"), {}],
    ["a width that is a name every object has", ICON.replace("w=640", "w=constructor"), {}],
    ["a value given twice", `${ICON}&w=640`, {}],
    ["a drawing", "/_next/image?url=%2Ficon.svg&w=640&q=75", {}],
    ["a path that climbs", "/_next/image?url=%2Fa%2F..%2Fprojects%2Flifeos%2Ficon.png&w=640&q=75", {}],
  ] as [string, string, RequestInit][])("%s: the site answers as before", async (_name, url, init) => {
    const { site, body } = await ask(url, init);
    expect([site.mock.calls.length, body]).toEqual([1, "original"]);
  });

  it("knows only widths of Next, each with a file width the build writes that is at least as wide", () => {
    const next = [...imageConfigDefault.deviceSizes, ...imageConfigDefault.imageSizes];
    for (const [asked, file] of Object.entries(READY_WIDTHS)) {
      expect(next, asked).toContain(Number(asked));
      expect(LADDER, asked).toContain(file);
      expect(file).toBeGreaterThanOrEqual(Number(asked));
    }
  });
});

describe("wrapWorker", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("puts the rules around the generated Worker, once, with the headers of next.config.mjs", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "yl033-"));
    const read = (f: string) => readFileSync(path.join(dir, f), "utf8");
    writeFileSync(path.join(dir, "worker.js"), "export class Queue {}\nexport default { fetch: () => new Response(null, { status: 307 }) };\n");
    const security = siteWideHeaders((await loadConfig()).headers);
    expect(Object.keys(security).sort()).toEqual(["Content-Security-Policy", "Cross-Origin-Opener-Policy", "Cross-Origin-Resource-Policy", "Permissions-Policy", "Referrer-Policy", "Strict-Transport-Security", "X-Content-Type-Options", "X-Frame-Options"]);
    wrapWorker(dir, security);
    wrapWorker(dir, security);
    expect(read("worker.js").startsWith(WRAPPED_WORKER)).toBe(true);
    expect(read("worker.js")).not.toMatch(/X-Robots-Tag/i);
    expect(read("site-worker.js")).toContain("class Queue");
    writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
    const built = await import(/* @vite-ignore */ path.join(dir, "worker.js"));
    expect(built.Queue).toBeTypeOf("function");
    const r = await built.default.fetch(new Request("https://yulalab.com/"), {}, {});
    for (const [name, value] of Object.entries(security)) expect(r.headers.get(name), name).toBe(value);
  });

  it("a preview also marks these answers noindex", async () => {
    expect(siteWideHeaders((await loadConfig()).headers, { preview: true })["X-Robots-Tag"]).toBe("noindex, nofollow");
  });
});
