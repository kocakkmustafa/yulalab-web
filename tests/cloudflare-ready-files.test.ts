import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LATE_MS, readyPage, withReadyFiles } from "../scripts/cloudflare-ready-files.mjs";
import { TURKISH_STATIC_PAGES } from "../scripts/cloudflare-turkish-pages.mjs";

// YL-032 slice b: the ready file is used only when the site's own answer failed.
// The same behaviour on a real build in wrangler dev: scripts/cloudflare-ready-check.mjs.

const listed = Object.keys(TURKISH_STATIC_PAGES);
const ctx = {};
const at = (path: string, init?: RequestInit) => new Request(`https://yulalab.com${path}`, init);
const assets = (status = 200) => ({
  fetch: vi.fn(async (request: Request, init?: RequestInit) => {
    void init;
    return new Response(status === 200 ? `file ${new URL(request.url).pathname}` : "no", {
      status, headers: { ETag: '"a"', "Cache-Control": "public, max-age=0", "Content-Security-Policy": "default-src 'self'" },
    });
  }),
});
const throws = { fetch: async () => { throw new TypeError("secret detail\n    at visitor@example.com"); } };
const answers = (status: number) => ({ fetch: vi.fn(async () => new Response("site", { status, headers: { "Set-Cookie": "NEXT_LOCALE=en" } })) });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => { log = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { log.mockRestore(); });

describe("which requests may get a ready file", () => {
  it("is the list, with or without a closing slash, for GET and HEAD", () => {
    for (const page of listed) {
      expect(readyPage(at(page))).toBe(page);
      expect(readyPage(at(`${page}/?utm=1`, { method: "HEAD" }))).toBe(page);
    }
  });

  it.each([
    "/", "/data-request/verify", "/motion/consent", "/data-request/verify/", "/en/privacy", "/tr/privacy", "/contact", "/api/health",
    "/Privacy", "/privacy//", "/privacy%2Flifeos", "/privacy/../motion/consent", "/privacy.html", "/constructor", "/links", "/lab",
  ])("never %s", (path) => {
    expect(readyPage(at(path))).toBeNull();
  });

  it.each(["POST", "PUT", "DELETE", "OPTIONS"])("never %s", (method) => {
    expect(readyPage(at("/privacy", { method }))).toBeNull();
  });
});

describe("while the site answers", () => {
  it.each([200, 304, 307, 308, 404, 429])("status %i passes untouched and no file is read", async (status) => {
    const env = { ASSETS: assets() };
    const own = new Response(status === 304 ? null : "site", { status });
    const app = { fetch: vi.fn(async () => own) };
    const request = at("/privacy");
    expect(await withReadyFiles(app).fetch(request, env, ctx)).toBe(own);
    expect(app.fetch).toHaveBeenCalledWith(request, env, ctx);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });
});

describe("when the site fails", () => {
  it.each([["an exception", throws], ["status 500", answers(500)], ["status 503", answers(503)]])("%s gives the ready file", async (_, app) => {
    const env = { ASSETS: assets() };
    const request = at("/privacy/lifeos?email=x@example.com", { headers: { Cookie: "NEXT_LOCALE=de", "If-None-Match": '"a"', Range: "bytes=0-1" } });
    const r = await withReadyFiles(app).fetch(request, env, ctx);
    expect([r.status, await r.text()]).toEqual([200, "file /cdn-cgi/_yula_ready/privacy/lifeos"]);
    expect(Object.fromEntries(r.headers)).toMatchObject({ "cache-control": "no-store", "x-yula-ready-file": "1", "content-security-policy": "default-src 'self'" });
    expect([r.headers.get("etag"), r.headers.get("set-cookie")]).toEqual([null, null]);
    const [lookup, init] = env.ASSETS.fetch.mock.calls[0];
    expect([[...lookup.headers], new URL(lookup.url).search, init]).toEqual([[], "", { redirect: "manual" }]);
    // The log names the page and the kind of failure, nothing of the visitor or the error text.
    expect(String(log.mock.calls)).toMatch(/^ready file for \/privacy\/lifeos: (status 50[03]|TypeError(\n\s+at .*)+)$/);
    expect(String(log.mock.calls)).not.toMatch(/secret|example\.com/);
  });

  it("an answer that never comes gives the ready file after ten seconds, a slow one does not", async () => {
    vi.useFakeTimers();
    try {
      const slow = (ms: number) => ({ fetch: () => new Promise<Response>((resolve) => { setTimeout(() => resolve(new Response("site")), ms); }) });
      const never = withReadyFiles({ fetch: () => new Promise<Response>(() => {}) }).fetch(at("/privacy"), { ASSETS: assets() }, ctx);
      const nearly = withReadyFiles(slow(LATE_MS - 1)).fetch(at("/privacy"), { ASSETS: assets() }, ctx);
      await vi.advanceTimersByTimeAsync(LATE_MS);
      expect([(await never).headers.get("x-yula-ready-file"), await (await nearly).text()]).toEqual(["1", "site"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("HEAD gets the headers without a body", async () => {
    const env = { ASSETS: assets() };
    expect((await withReadyFiles(throws).fetch(at("/terms", { method: "HEAD" }), env, ctx)).status).toBe(200);
    expect(env.ASSETS.fetch.mock.calls[0][0].method).toBe("HEAD"); // the asset layer then sends no body
  });

  it.each(["/data-request/verify", "/motion/consent", "/contact", "/", "/api/leads"])("%s keeps its own failure, no file is read", async (path) => {
    const env = { ASSETS: assets() };
    await expect(withReadyFiles(throws).fetch(at(path), env, ctx)).rejects.toThrow("secret detail");
    expect((await withReadyFiles(answers(500)).fetch(at(path), env, ctx)).status).toBe(500);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it.each([["is missing", assets(404)], ["moves on", assets(307)], ["cannot be read", throws]])("a file that %s leaves the site's own failure", async (_, ASSETS) => {
    const own = await withReadyFiles(answers(503)).fetch(at("/privacy"), { ASSETS }, ctx);
    expect([own.status, await own.text()]).toEqual([503, "site"]);
    await expect(withReadyFiles(throws).fetch(at("/privacy"), { ASSETS }, ctx)).rejects.toThrow("secret detail");
  });
});
