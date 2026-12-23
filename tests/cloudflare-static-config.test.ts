import { spawnSync } from "node:child_process";
import { describe, expect, it, beforeAll } from "vitest";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  addPreviewNoindex,
  buildHeadersFile,
  buildRedirectsFile,
  countHeaderRules,
  LIMITS,
  translateSource,
} from "../scripts/cloudflare-static-config.mjs";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { cloudflareHeaderValues, cloudflareHeaders, parseCloudflareHeaders } from "./helpers/cloudflare-headers-model";

// WEB-179 parity: the generated Cloudflare `_headers` / `_redirects` must give
// the same result as next.config.mjs headers()/redirects() for every URL in
// the matrix. One character of difference in a CSP or any security header is red.

type H = { key: string; value: string };
type NextHeaderEntry = { source: string; headers: H[] };
type NextRedirect = { source: string; destination: string; permanent?: boolean };

let headerEntries: NextHeaderEntry[];
let redirectEntries: NextRedirect[];
let headersFile: string;
let redirectsFile: string;

beforeAll(async () => {
  const config = (await import("../next.config.mjs")).default;
  headerEntries = await config.headers!();
  redirectEntries = await config.redirects!();
  headersFile = buildHeadersFile(headerEntries);
  redirectsFile = buildRedirectsFile(redirectEntries);
});

const locales = ["tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"];
const prefixes = ["", ...locales.map((l) => `/${l}`)];
const bases = [
  "/",
  "/projects",
  "/projects/burunfarki",
  "/projects/lifeos",
  "/lab",
  "/privacy/ostinato",
  "/privacy/motion",
  "/privacy/burunfarki",
  "/delete-account/braavolabs",
  "/case-studies",
  "/case-studies/some-case",
  "/case-studies/a/b",
  "/data-request/verify",
  "/motion/consent",
  "/portfolio-registry.json",
  "/api/health",
];
const matrix = [
  ...bases.flatMap((b) => prefixes.map((p) => (b === "/" ? p || "/" : `${p}${b}`))),
  "/data-request/verify/",
  "/en/data-request/verify/",
  "/de/motion/consent/",
  "/xx/data-request/verify",
  "/xx/projects/burunfarki",
];

// --- Next side ---------------------------------------------------------
function nextHeaders(url: string, entries = headerEntries): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of entries) {
    const m = getPathMatch(e.source, { removeUnnamedParams: true, strict: false });
    if (!m(url)) continue;
    for (const { key, value } of e.headers) {
      const k = key.toLowerCase();
      out[k] = k in out ? `${out[k]}, ${value}` : value;
    }
  }
  return out;
}
function nextRedirect(url: string) {
  for (const r of redirectEntries) {
    const m = getPathMatch(r.source, { removeUnnamedParams: true, strict: false });
    const params = m(url);
    if (!params) continue;
    let dest = r.destination;
    for (const [k, v] of Object.entries(params as Record<string, string>)) dest = dest.replaceAll(`:${k}`, v);
    return { destination: dest, code: r.permanent ? 308 : 307 };
  }
  return null;
}

// --- Cloudflare side (documented semantics) ----------------------------
function cfRegex(pattern: string) {
  return new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
}
// WEB-236: the model of the real asset worker (rules merged per path, ordered by path bytes,
// `*` and `:name` placeholders, case-sensitive), see tests/helpers/cloudflare-headers-model.ts.
function cfHeaders(url: string, file = headersFile): Record<string, string> {
  return cloudflareHeaders(file, url);
}
function cfRedirect(url: string) {
  for (const raw of redirectsFile.split("\n")) {
    if (!raw.trim() || raw.startsWith("#")) continue;
    const [src, dest, code] = raw.split(" ");
    if (cfRegex(src).test(url)) return { destination: dest, code: Number(code) };
  }
  return null;
}

describe("Cloudflare _headers parity with next.config.mjs headers()", () => {
  it("gives the same header set for every URL in the matrix", () => {
    for (const url of matrix) {
      expect(cfHeaders(url), url).toEqual(nextHeaders(url));
    }
  });

  it("carries the CSP, HSTS and the other security headers byte for byte", () => {
    const all = headerEntries.flatMap((e) => e.headers).filter((h) => h.key !== "Access-Control-Allow-Origin");
    const root = cfHeaders("/projects");
    for (const { key, value } of all) {
      if (["Access-Control-Allow-Methods", "Cache-Control", "Content-Type"].includes(key)) continue; // rules of one file each
      expect(root[key.toLowerCase()], key).toBe(value);
    }
    expect(root["content-security-policy"]).not.toContain("unsafe-eval");
    expect(root["strict-transport-security"]).toBeTruthy();
    expect(root["x-frame-options"]).toBe("DENY");
  });

  it("leaves CSP and Referrer-Policy off the pages that own their nonce policy", () => {
    for (const u of ["/data-request/verify", "/tr/motion/consent", "/zh-Hans/data-request/verify/"]) {
      const h = cfHeaders(u);
      expect(h["content-security-policy"], u).toBeUndefined();
      expect(h["referrer-policy"], u).toBeUndefined();
      expect(h["x-frame-options"], u).toBe("DENY");
    }
  });

  it("gives /portfolio-registry.json the CORS header for links.yulalab.com only", () => {
    const h = cfHeaders("/portfolio-registry.json");
    expect(h["access-control-allow-origin"]).toBe("https://links.yulalab.com");
    expect(h["access-control-allow-methods"]).toBe("GET");
    expect(cfHeaders("/projects")["access-control-allow-origin"]).toBeUndefined();
  });

  it("stays inside the Cloudflare limits", () => {
    const rules = headersFile.split("\n").filter((l) => l && !l.startsWith(" ") && !l.startsWith("#"));
    expect(rules.length).toBeLessThanOrEqual(LIMITS.headerRules);
    for (const l of headersFile.split("\n")) expect(l.length).toBeLessThanOrEqual(LIMITS.headerLine);
  });

  // WEB-236 / YENI-32: the preview file (what `cf:build` writes) is the one Cloudflare counts.
  it("keeps the preview _headers (with the noindex rule) under 100 rules, counted like Cloudflare", () => {
    const preview = addPreviewNoindex(headersFile);
    expect(LIMITS.headerRules).toBe(100);
    expect(countHeaderRules(preview)).toBe(countHeaderRules(headersFile) + 1);
    expect(countHeaderRules(preview)).toBeLessThanOrEqual(LIMITS.headerRules);
  });

  it("refuses a _headers file above 100 rules, and a preview rule that would be rule 101", () => {
    const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ source: `/r${i}`, headers: [{ key: "X-A", value: "1" }] }));
    expect(countHeaderRules(buildHeadersFile(entries(100)))).toBe(100);
    expect(() => buildHeadersFile(entries(101))).toThrow(/101 rules, limit 100/);
    expect(() => addPreviewNoindex(buildHeadersFile(entries(100)))).toThrow(/101 rules, limit 100/);
    expect(countHeaderRules(addPreviewNoindex(buildHeadersFile(entries(99))))).toBe(100);
  });

  it("every `! Header` exclusion sorts after the `/*` that sets it (Cloudflare applies rules in path byte order)", () => {
    const rules = parseCloudflareHeaders(headersFile);
    const catchAll = rules.findIndex((r) => r.path === "/*");
    expect(catchAll).toBe(0);
    for (const r of rules.filter((x) => x.unset.length)) expect(rules.indexOf(r), r.path).toBeGreaterThan(catchAll);
    // `/!x` sorts before `/*` (0x21 < 0x2A): its `! X-A` would run before `/*` sets X-A.
    expect(() => buildHeadersFile([{ source: "/:path((?!(?:(?:en)/)?(?:!x)/?$).*)", headers: [{ key: "X-A", value: "1" }] }])).toThrow(/would apply before/);
    expect(() => buildHeadersFile([{ source: "/:path((?!(?:!x)/|(?:f)$|projects/[^/]+/[^/]+$).*)", headers: [{ key: "X-A", value: "1" }] }])).toThrow(/unsupported/);
  });
});

// tests/helpers/cloudflare-headers-model.ts is a hand copy of the asset-worker logic of these exact
// versions. An upgrade must fail here so someone re-reads parseHeaders / constructHeaders /
// generateRuleRegExp / attachCustomHeaders in the new code before moving the pins.
describe("Cloudflare _headers model is pinned to the code it was read from", () => {
  it("installed wrangler is 4.173.1 and its miniflare is 5.20261208.1", () => {
    const wranglerDir = realpathSync(path.resolve(__dirname, "../node_modules/wrangler"));
    const wrangler = JSON.parse(readFileSync(path.join(wranglerDir, "package.json"), "utf8")) as { version: string };
    const miniflarePkg = createRequire(path.join(wranglerDir, "package.json")).resolve("miniflare/package.json");
    const miniflare = JSON.parse(readFileSync(miniflarePkg, "utf8")) as { version: string };
    expect(wrangler.version).toBe("4.173.1");
    expect(miniflare.version).toBe("5.20261208.1");
  });
});

// WEB-236: Next appends `(?:/)?$` to header sources and matches case-insensitively; `_headers`
// is exact and case-sensitive. On the Cloudflare path a request reaches either the asset layer
// (`_headers`) or the Worker (next.config.mjs headers()), so BOTH must give a trailing-slash or
// mixed-case variant of a page the security headers of its canonical form.
describe("WEB-236 / YENI-32: page variants and CORP on both Cloudflare layers", () => {
  const SECURITY = [
    "strict-transport-security",
    "content-security-policy",
    "cross-origin-resource-policy",
    "cross-origin-opener-policy",
    "referrer-policy",
    "permissions-policy",
    "x-content-type-options",
    "x-frame-options",
    "x-robots-tag",
  ];
  const pick = (h: Record<string, string>) => Object.fromEntries(SECURITY.filter((k) => k in h).map((k) => [k, h[k]]));

  // Every page route in src/app/[locale] (a dynamic segment gets a sample value); the two
  // capability routes own their CSP/Referrer-Policy and are covered by the parity matrix above.
  const appDir = path.resolve(__dirname, "../src/app/[locale]");
  const pageRoutes: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name.startsWith("[...")) continue;
        walk(path.join(dir, e.name), `${rel}/${e.name.startsWith("[") ? "lifeos" : e.name}`);
      } else if (e.name === "page.tsx") pageRoutes.push(rel || "/");
    }
  };
  walk(appDir, "");
  const pagePaths = pageRoutes.flatMap((r) => prefixes.map((p) => (r === "/" ? p || "/" : `${p}${r}`)));

  let previewEntries: NextHeaderEntry[];
  let previewFile: string;
  beforeAll(async () => {
    const config = (await import("../next.config.mjs")).default;
    const before = process.env.YULA_PREVIEW_NOINDEX;
    const netlify = process.env.NETLIFY;
    process.env.YULA_PREVIEW_NOINDEX = "1";
    delete process.env.NETLIFY;
    try {
      previewEntries = await config.headers!();
    } finally {
      if (before === undefined) delete process.env.YULA_PREVIEW_NOINDEX;
      else process.env.YULA_PREVIEW_NOINDEX = before;
      if (netlify !== undefined) process.env.NETLIFY = netlify;
    }
    // What `cf:build` writes: the generator runs without YULA_PREVIEW_NOINDEX (the variable is set
    // for the first command only) and `--preview` appends the noindex rule.
    previewFile = addPreviewNoindex(headersFile);
  });

  it("finds the page routes (Turkish, locales and /)", () => {
    expect(pageRoutes).toEqual(expect.arrayContaining(["/", "/projects", "/projects/lifeos", "/lab", "/privacy/motion", "/support"]));
    expect(pagePaths).toEqual(expect.arrayContaining(["/", "/lab", "/tr/lab", "/en", "/zh-Hans/projects/lifeos"]));
  });

  it("every page path (unprefixed Turkish, /tr, the 13 prefixed locales, /) has CORP same-origin exactly once on both layers", () => {
    const wrong: Record<string, unknown> = {};
    for (const p of pagePaths) {
      const cf = cloudflareHeaderValues(previewFile, p)["cross-origin-resource-policy"];
      const nx = nextHeaders(p, previewEntries)["cross-origin-resource-policy"];
      if (JSON.stringify(cf) !== '["same-origin"]' || nx !== "same-origin") wrong[p] = { cf, nx };
    }
    expect(wrong).toEqual({});
  });

  const variantsOf = (p: string) => {
    const out = new Set<string>();
    if (p !== "/") out.add(`${p}/`);
    out.add(p.toUpperCase());
    out.add(p.replace(/\/([a-z])/g, (_, c: string) => `/${c.toUpperCase()}`));
    out.delete(p);
    return [...out];
  };
  const SAMPLE = ["/", "/projects", "/projects/lifeos", "/lab", "/privacy/motion", "/en", "/en/projects/lifeos", "/de", "/zh-Hans/lab", "/api", "/api/health"];

  it("_headers (asset layer) gives /projects/, /en/, /EN, /Lab, /api/ ... the security headers of the canonical path", () => {
    const wrong: Record<string, unknown> = {};
    for (const c of SAMPLE) {
      const want = pick(nextHeaders(c, previewEntries));
      if (want["cross-origin-resource-policy"] !== "same-origin") wrong[c] = { canonicalCorp: want["cross-origin-resource-policy"] };
      for (const v of variantsOf(c)) {
        const got = pick(cfHeaders(v, previewFile));
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong[v] = { got, want };
      }
    }
    expect(wrong).toEqual({});
  });

  it("next.config headers() (Worker layer) gives the same variants the security headers of the canonical path", () => {
    const wrong: Record<string, unknown> = {};
    for (const c of SAMPLE) {
      const want = pick(nextHeaders(c, previewEntries));
      for (const v of variantsOf(c)) {
        const got = pick(nextHeaders(v, previewEntries));
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong[v] = { got, want };
      }
    }
    expect(wrong).toEqual({});
  });

  it("no header gets two values from two rules, on either layer, for any page or matrix path", () => {
    const twice: Record<string, string[]> = {};
    for (const p of [...pagePaths, ...matrix, ...SAMPLE.flatMap(variantsOf)]) {
      for (const [k, v] of Object.entries(cloudflareHeaderValues(previewFile, p))) if (v.length > 1) twice[`cf ${p} ${k}`] = v;
      const seen = new Map<string, number>();
      for (const e of previewEntries) {
        if (!getPathMatch(e.source, { removeUnnamedParams: true, strict: false })(p)) continue;
        for (const { key } of e.headers) seen.set(key.toLowerCase(), (seen.get(key.toLowerCase()) ?? 0) + 1);
      }
      for (const [k, n] of seen) if (n > 1) twice[`next ${p} ${k}`] = [String(n)];
    }
    expect(twice).toEqual({});
  });
});

describe("Cloudflare _redirects parity with next.config.mjs redirects()", () => {
  it("gives the same destination and code (307/308) for every URL in the matrix", () => {
    for (const url of matrix) {
      expect(cfRedirect(url), url).toEqual(nextRedirect(url));
    }
  });

  it("keeps the exact source/destination/code triples", () => {
    expect(cfRedirect("/projects/burunfarki")).toEqual({ destination: "/projects", code: 308 });
    expect(cfRedirect("/de/privacy/ostinato")).toEqual({ destination: "/de/privacy/motion", code: 308 });
    expect(cfRedirect("/ja/delete-account/braavolabs")).toEqual({
      destination: "https://www.braavolabs.com/legal/account-deletion",
      code: 308,
    });
    expect(cfRedirect("/case-studies/x")).toEqual({ destination: "/lab", code: 307 });
    expect(cfRedirect("/fr/case-studies/x/y")).toEqual({ destination: "/fr/lab", code: 307 });
  });

  it("lists static rules before dynamic ones and stays inside the limits", () => {
    const rules = redirectsFile.split("\n").filter((l) => l && !l.startsWith("#"));
    const firstDynamic = rules.findIndex((l) => l.split(" ")[0].includes("*"));
    expect(rules.slice(firstDynamic).every((l) => l.split(" ")[0].includes("*"))).toBe(true);
    expect(rules.filter((l) => l.split(" ")[0].includes("*")).length).toBeLessThanOrEqual(LIMITS.dynamicRedirects);
    expect(rules.length).toBeLessThanOrEqual(LIMITS.staticRedirects);
  });
});

describe("generator refuses what it cannot translate", () => {
  it("refuses an unescaped `.` in the CORP exception shape (any character in Next, a literal dot in Cloudflare)", () => {
    const corp = (prefixes: string, files: string) => [
      { source: `/:path((?!(?:${prefixes})/|(?:${files})$|projects/[^/]+/[^/]+$).*)`, headers: [{ key: "X-A", value: "1" }] },
    ];
    expect(() => buildHeadersFile(corp("a", "icon.svg"))).toThrow(/unescaped "\."/);
    expect(() => buildHeadersFile(corp(".well-known", "f"))).toThrow(/unescaped "\."/);
    expect(buildHeadersFile(corp("\\.well-known|a", "icon\\.svg"))).toContain("\n/.well-known/*\n  ! X-A\n/a/*\n");
    expect(buildHeadersFile(corp("a", "icon\\.svg"))).toContain("\n/icon.svg\n  ! X-A\n");
  });

  it("throws on an unsupported pattern", () => {
    expect(() => translateSource("/a/(b|c)+")).toThrow();
    expect(() => translateSource("/:x(\\d+)")).toThrow();
  });

  it("throws on a headers() entry with `has`", () => {
    const entry = { source: "/x", headers: [{ key: "X-A", value: "1" }], has: [{ type: "header", key: "x" }] };
    expect(() => buildHeadersFile([entry])).toThrow(/has.*\/x/);
  });

  it("throws on a redirects() entry with `missing`", () => {
    const entry = { source: "/y", destination: "/z", permanent: true, missing: [{ type: "cookie", key: "c" }] };
    expect(() => buildRedirectsFile([entry])).toThrow(/missing.*\/y/);
  });

  it("throws on `locale: false` and `basePath: false`", () => {
    const h = { source: "/x", headers: [{ key: "X-A", value: "1" }] };
    expect(() => buildHeadersFile([{ ...h, locale: false }])).toThrow(/locale/);
    expect(() =>
      buildRedirectsFile([{ source: "/y", destination: "/z", permanent: true, basePath: false }]),
    ).toThrow(/basePath/);
  });
});

describe("CLI --out argument", () => {
  const script = new URL("../scripts/cloudflare-static-config.mjs", import.meta.url).pathname;
  for (const args of [["--out"], ["--out", "--other"]]) {
    it(`exits 2 with a usage message for ${args.join(" ")}`, () => {
      const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/usage:/);
    });
  }
});
