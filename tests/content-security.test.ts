import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import nextConfig, { contentSecurityPolicy, OPENING_STYLE_HASHES, STYLE_ELEMENT_HASHES } from "../next.config.mjs";
import { assertStylesAllowed, buildHeadersFile } from "../scripts/cloudflare-static-config.mjs";
import { fingerprintBuild, inlineScriptHashes, withScriptFingerprints } from "../scripts/script-fingerprints.mjs";
import { cloudflareHeaderValues } from "./helpers/cloudflare-headers-model";

// YL-102. What the browser really does with the rule: e2e/content-security.spec.ts and its 3D twin.
const root = path.resolve(__dirname, "..");
const sha = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const RULE = {
  "default-src": "'self'",
  "script-src": "'self' 'unsafe-inline'",
  "script-src-attr": "'none'",
  "style-src": "'self' 'unsafe-inline'",
  "style-src-elem": `'self' ${STYLE_ELEMENT_HASHES.join(" ")}`,
  "style-src-attr": "'unsafe-inline'",
  "font-src": "'self'",
  "img-src": "'self' data:",
  "connect-src": "'self'",
  "media-src": "'none'",
  "worker-src": "'none'",
  "frame-src": "'none'",
  "frame-ancestors": "'none'",
  "base-uri": "'none'",
  "form-action": "'self'",
  "object-src": "'none'",
  "upgrade-insecure-requests": "",
};
const parse = (policy: string) => Object.fromEntries(policy.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));

describe("the site-wide rule", () => {
  it("is exactly this one; a wider or missing line is red", () => {
    const policy = contentSecurityPolicy({ dev: false, opening3d: false });
    expect(policy.split("; ")).toHaveLength(Object.keys(RULE).length); // no directive twice
    expect(parse(policy)).toEqual(RULE);
  });

  it("with the 3D opening on only adds the two <style> elements of the opening", () => {
    expect(OPENING_STYLE_HASHES).toHaveLength(2);
    expect(parse(contentSecurityPolicy({ dev: false, opening3d: true }))).toEqual({
      ...RULE,
      "style-src-elem": `${RULE["style-src-elem"]} ${OPENING_STYLE_HASHES.join(" ")}`,
    });
  });

  it("in development also allows eval for Fast Refresh and <style> elements for hot reload", () => {
    expect(parse(contentSecurityPolicy({ dev: true, opening3d: false }))).toEqual({
      ...RULE,
      "script-src": "'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src-elem": "'self' 'unsafe-inline'",
    });
  });

  it("knows every <style> element: Next's error and not-found page; our own are all in the 3D opening", () => {
    const require = createRequire(import.meta.url);
    const { errorThemeCss } = require("next/dist/client/components/builtin/error-styles.js") as { errorThemeCss: string };
    const fallback = readFileSync(require.resolve("next/dist/client/components/http-access-fallback/error-fallback.js"), "utf8");
    const files = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
    const own = files.filter((f) => /<style[\s>]/.test(readFileSync(path.join(root, "src", f), "utf8")));
    expect(own).toEqual(["components/experience/YulaExperience.tsx"]);
    expect(STYLE_ELEMENT_HASHES).toEqual([sha(errorThemeCss), sha(/__html: `([^`]*)`/.exec(fallback)![1])]);
  });

  it("the Cloudflare step refuses a ready page with a <style> element the rule stops", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "yl102-style-"));
    try {
      const check = (css: string, opening3d: boolean) => {
        writeFileSync(path.join(dir, "en.html"), `<html><head><style data-a="1">${css}</style></head></html>`);
        assertStylesAllowed(dir, [{ source: "en.html", url: "/en" }], contentSecurityPolicy({ dev: false, opening3d }));
      };
      expect(() => check(".first-view{color:red}", false)).toThrow(/\/en holds a <style> element/);
      expect(() => check(".first-view{color:red}", true)).toThrow(/\/en holds a <style> element/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("one rule per kind of page, the same on both serving paths", () => {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  const nextRules = async (url: string) =>
    ((await nextConfig.headers!()) as Rule[])
      .filter((r) => getPathMatch(r.source, { removeUnnamedParams: true, strict: false })(url) !== false)
      .flatMap((r) => r.headers)
      .filter((h) => /^content-security-policy/i.test(h.key))
      .map((h) => `${h.key}: ${h.value}`);
  const cloudflareRules = async (url: string) =>
    Object.entries(cloudflareHeaderValues(buildHeadersFile((await nextConfig.headers!()) as Rule[]), url))
      .filter(([key]) => key.startsWith("content-security-policy"))
      .flatMap(([, values]) => values);

  it.each(["/", "/en", "/projects/lifeos", "/en/lab", "/contact", "/ar/data-request", "/en/no-such-page", "/api/health", "/icon.svg"])(
    "%s carries the site rule once",
    async (url) => {
      expect(await nextRules(url)).toEqual([`Content-Security-Policy: ${contentSecurityPolicy({ dev: false })}`]);
      expect(await cloudflareRules(url)).toEqual([contentSecurityPolicy({ dev: false })]);
    },
  );

  it.each(["/data-request/verify", "/en/data-request/verify", "/motion/consent", "/zh-Hans/motion/consent"])(
    "%s gets none from here: the page sends its own",
    async (url) => {
      expect(await nextRules(url)).toEqual([]);
      expect(await cloudflareRules(url)).toEqual([]);
    },
  );
});

describe("fingerprints of the inline scripts (switched off)", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  const page = `<!DOCTYPE html><html><head><meta charSet="utf-8"/><script src="/a.js" async=""></script><script>one()</script></head>`
    + `<body><script type="application/ld+json">{"a":1}</script><script data-x="a>b">two("ğ")</script><script>one()</script></body></html>`;

  it("lists every different script that runs, not files and data blocks", () => {
    expect(inlineScriptHashes(page)).toEqual([sha("one()"), sha('two("ğ")')]);
  });

  it("is not misled by look-alike attributes", () => {
    expect(inlineScriptHashes('<script data-type="application/json">a()</script><script data-x="a src=b">b()</script>')).toEqual([sha("a()"), sha("b()")]);
  });

  it("writes the rule after the charset and before the first script; a second run changes nothing", () => {
    const once = withScriptFingerprints(page);
    expect(once).toContain(`<meta charSet="utf-8"/><meta http-equiv="Content-Security-Policy" content="script-src 'self' ${sha("one()")} ${sha('two("ğ")')}"/><script src`);
    expect(once.match(/http-equiv/g)).toHaveLength(1);
    expect(once).not.toContain("unsafe-inline");
    expect(withScriptFingerprints(once)).toBe(once);
  });

  it("refuses what it cannot read like a browser", () => {
    expect(() => withScriptFingerprints("<html><body></body></html>")).toThrow(/no <head>/);
    expect(() => withScriptFingerprints("<html><script>a()</script><head></head></html>")).toThrow(/before the head/);
    expect(() => withScriptFingerprints("<!--<head>--><head></head>")).toThrow(/before the head/);
    expect(() => withScriptFingerprints("<head><script>a('\0')</script></head>")).toThrow(/NUL/);
    expect(() => withScriptFingerprints("<head><script>a('<!--')</script></head>")).toThrow(/<!--/);
  });

  it("covers the pages of both serving paths, and writes nothing when one page fails", () => {
    dir = mkdtempSync(path.join(tmpdir(), "yl102-"));
    const put = (name: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    };
    const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
    put("next/server/app/en.html", page);
    put("open/assets/en.html", page);
    put("open/cache/x/tr.cache", JSON.stringify({ type: "app", html: page, rsc: "r" }));
    put("open/cache/x/route.cache", JSON.stringify({ type: "route", body: "b" }));
    expect(fingerprintBuild(path.join(dir, "next"))).toBe(1);
    expect(fingerprintBuild(path.join(dir, "open"))).toBe(2);
    const wanted = withScriptFingerprints(page);
    expect([read("next/server/app/en.html"), read("open/assets/en.html")]).toEqual([wanted, wanted]);
    expect(JSON.parse(read("open/cache/x/tr.cache"))).toEqual({ type: "app", html: wanted, rsc: "r" });
    put("bad/server/app/a.html", page);
    put("bad/server/app/b.html", "no head");
    expect(() => fingerprintBuild(path.join(dir, "bad"))).toThrow(/no <head>/);
    expect(read("bad/server/app/a.html")).toBe(page);
    expect(() => fingerprintBuild(path.join(dir, "none"))).toThrow(/no finished build/);
  });

  it("is off: no build, workflow or package script names it", () => {
    const files = ["package.json", "netlify.toml", "next.config.mjs", "wrangler.jsonc", "scripts/cloudflare-static-config.mjs", "scripts/cloudflare-profile.mjs"];
    const flows = readdirSync(path.join(root, ".github/workflows")).map((f) => `.github/workflows/${f}`);
    for (const f of [...files, ...flows]) expect(readFileSync(path.join(root, f), "utf8"), f).not.toContain("script-fingerprints");
  });
});
