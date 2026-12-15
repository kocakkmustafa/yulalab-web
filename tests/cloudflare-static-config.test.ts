import { spawnSync } from "node:child_process";
import { describe, expect, it, beforeAll } from "vitest";
import { buildHeadersFile, buildRedirectsFile, LIMITS, translateSource } from "../scripts/cloudflare-static-config.mjs";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";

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
function nextHeaders(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of headerEntries) {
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
function cfHeaders(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  let active = false;
  for (const raw of headersFile.split("\n")) {
    if (!raw.trim() || raw.startsWith("#")) continue;
    if (!raw.startsWith(" ")) {
      active = cfRegex(raw.trim()).test(url);
      continue;
    }
    if (!active) continue;
    const line = raw.trim();
    if (line.startsWith("! ")) {
      delete out[line.slice(2).toLowerCase()]; // removes only what earlier rules added
      continue;
    }
    const i = line.indexOf(": ");
    const k = line.slice(0, i).toLowerCase();
    const v = line.slice(i + 2);
    out[k] = k in out ? `${out[k]}, ${v}` : v;
  }
  return out;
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
      if (["Access-Control-Allow-Methods", "Cache-Control"].includes(key)) continue;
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
