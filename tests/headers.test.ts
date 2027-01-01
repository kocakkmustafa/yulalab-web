import { describe, expect, it, beforeAll } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import { buildHeadersFile } from "../scripts/cloudflare-static-config.mjs";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { cloudflareHeaderValues, cloudflareRuleRegExp } from "./helpers/cloudflare-headers-model";

// next.config.mjs reads NODE_ENV at import time to decide whether
// 'unsafe-eval' is allowed in script-src (dev-only, for Fast Refresh).
// Vitest's default NODE_ENV is "test", not "development", so importing
// it here exercises the same (stricter) CSP that ships to production.
let headerList: { key: string; value: string }[];
let registryJsonHeaders: { key: string; value: string }[];

beforeAll(async () => {
  const config = (await import("../next.config.mjs")).default;
  if (!config.headers) {
    throw new Error("next.config.mjs must define headers() — regression?");
  }
  const headerEntries = await config.headers();
  headerList = headerEntries
    .filter((e) => e.source !== "/portfolio-registry.json")
    .flatMap((e) => e.headers ?? []);
  const registryEntry = headerEntries.find((e) => e.source === "/portfolio-registry.json");
  registryJsonHeaders = registryEntry?.headers ?? [];
});

function header(key: string) {
  return headerList.find((h) => h.key === key)?.value;
}

describe("security headers (Y-P0-002 — Apple/Google reviewers + Lighthouse check these)", () => {
  it("sends HSTS with a 2-year max-age, includeSubDomains and preload", () => {
    const hsts = header("Strict-Transport-Security");
    expect(hsts).toContain("max-age=63072000");
    expect(hsts).toContain("includeSubDomains");
    expect(hsts).toContain("preload");
  });

  it("disables MIME-sniffing", () => {
    expect(header("X-Content-Type-Options")).toBe("nosniff");
  });

  it("blocks framing (clickjacking)", () => {
    expect(header("X-Frame-Options")).toBe("DENY");
  });

  it("sends a Referrer-Policy", () => {
    expect(header("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });

  it("denies camera/mic/geolocation via Permissions-Policy", () => {
    const pp = header("Permissions-Policy");
    expect(pp).toContain("camera=()");
    expect(pp).toContain("microphone=()");
    expect(pp).toContain("geolocation=()");
  });

  describe("Content-Security-Policy", () => {
    let csp: string;
    beforeAll(() => {
      csp = header("Content-Security-Policy") ?? "";
    });

    it("is present", () => {
      expect(csp).not.toBe("");
    });

    it("has no wildcard script/style/default source (would defeat the policy)", () => {
      for (const directive of ["default-src", "script-src", "style-src"]) {
        const match = csp.match(new RegExp(`${directive} ([^;]+)`));
        expect(match?.[1]).toBeDefined();
        expect(match![1].split(" ")).not.toContain("*");
      }
    });

    it("does not allow 'unsafe-eval' outside development (would widen XSS blast radius)", () => {
      // NODE_ENV=test at import time (see beforeAll above) — this must be
      // the same script-src production ships. If this ever fails, either
      // NODE_ENV leaked "development" into a prod build, or unsafe-eval
      // was added unconditionally — both are regressions worth blocking on.
      expect(csp).not.toContain("unsafe-eval");
    });

    it("restricts frame-ancestors to none (defense in depth alongside X-Frame-Options)", () => {
      expect(csp).toContain("frame-ancestors 'none'");
    });

    it("restricts object-src to none", () => {
      expect(csp).toContain("object-src 'none'");
    });

    it("upgrades insecure requests", () => {
      expect(csp).toContain("upgrade-insecure-requests");
    });

    it("lists no third-party origin (fonts, analytics and images are all served from this origin)", () => {
      expect(csp).not.toMatch(/https?:|wss?:|\*/);
      expect(csp).toContain("img-src 'self' data:;");
      expect(csp).toContain("connect-src 'self';");
    });

    it("frames nothing, and no project asset is a live embed that would need a frame-src origin", async () => {
      expect(csp).toContain("frame-src 'none'");
      const { projects } = await import("@/data/projects");
      const live = projects.flatMap((p) => p.visuals.screenshots.filter((asset) => asset.kind === "live"));
      expect(live).toEqual([]);
    });
  });
});

describe("portfolio-registry.json CORS (Y-P0-003 — links.yulalab.com fetches this cross-origin)", () => {
  function registryHeader(key: string) {
    return registryJsonHeaders.find((h) => h.key === key)?.value;
  }

  it("allows links.yulalab.com specifically, not a wildcard", () => {
    expect(registryHeader("Access-Control-Allow-Origin")).toBe("https://links.yulalab.com");
  });

  it("allows only GET", () => {
    expect(registryHeader("Access-Control-Allow-Methods")).toBe("GET");
  });
});

describe("YENI-32-B: COOP / CORP and exact remotePatterns", () => {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  let rules: Rule[];
  let config: {
    headers?: () => unknown;
    images?: { remotePatterns?: { protocol?: string; hostname: string }[] };
  };

  beforeAll(async () => {
    config = (await import("../next.config.mjs")).default;
    rules = (await config.headers!()) as Rule[];
  });

  // Run each path through the generated `_headers` text and the Cloudflare asset-worker model
  // (WEB-236: the CORP rule is `/*` plus `! Cross-Origin-Resource-Policy` exclusions, so the
  // translated entries alone no longer tell; generating the file also proves every shape is supported).
  function corpFor(pathname: string): string[] {
    return cloudflareHeaderValues(buildHeadersFile(rules), pathname)["cross-origin-resource-policy"] ?? [];
  }

  it("sends Cross-Origin-Opener-Policy: same-origin on every path (no popup depends on an opener)", () => {
    const all = rules.find((r) => r.source === "/:path*")!;
    expect(all.headers.find((h) => h.key === "Cross-Origin-Opener-Policy")?.value).toBe("same-origin");
  });

  it("never sends Cross-Origin-Embedder-Policy (it would break third-party content)", () => {
    expect(rules.flatMap((r) => r.headers).some((h) => h.key === "Cross-Origin-Embedder-Policy")).toBe(false);
  });

  it.each(["/", "/en", "/en/projects/lifeos", "/tr/lab", "/zh-Hans/support", "/api/health", "/api/leads", "/lab", "/projects/lifeos"])("%s (page or API) is same-origin, exactly once", (p) => expect(corpFor(p)).toEqual(["same-origin"]));

  it.each([
    "/opengraph-image/tr.png",
    "/og/projects/lifeos.png",
    "/icon.svg",
    "/apple-icon.svg",
    "/brand/yulalab-banner.png",
    "/projects/lifeos/design-preview-01-onboarding-750w.webp",
    "/_next/static/chunks/a.js",
    "/_next/image",
    "/_img/projects/lifeos/icon-256w.webp",
    "/experience/stella-dawn.webp",
    "/manifest.webmanifest",
    "/portfolio-registry.json",
  ])("%s (embeddable asset) gets no CORP header", (p) => expect(corpFor(p)).toEqual([]));

  // WEB-236 / YENI-32: CORP is now on every path except the listed static files, so a file added to
  // public/ outside those exceptions would silently stop being embeddable. Walk public/ (with the
  // build-time folders when present) and require no CORP for every file, on both serving paths.
  it("no file under public/ gets CORP, on the Next path or the Cloudflare path", () => {
    const files: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name), `${rel}/${e.name}`);
        else files.push(`${rel}/${e.name}`);
      }
    };
    walk(path.resolve(__dirname, "../public"), "");
    expect(files).toEqual(expect.arrayContaining(["/brand/fonts/OFL.txt", "/icon.svg", "/.well-known/security.txt", "/projects/lifeos/icon.png"]));
    const nextCorp = (p: string) =>
      rules.some(
        (r) =>
          r.headers.some((h) => h.key === "Cross-Origin-Resource-Policy") &&
          getPathMatch(r.source, { removeUnnamedParams: true, strict: false })(p) !== false,
      );
    expect(files.filter((f) => corpFor(f).length > 0 || nextCorp(f))).toEqual([]);
    // No cache time of its own: the Worker then sends `max-age=0, must-revalidate` (docs/cloudflare-preview.md), so no old copy is used unasked.
    expect(cloudflareHeaderValues(buildHeadersFile(rules), "/brand/page-files.js")["cache-control"]).toBeUndefined();
    // Feeds are consistent: /rss.xml and the per-locale /rss/<locale> (src/app/rss/[locale]/route.ts).
    for (const p of ["/robots.txt", "/sitemap.xml", "/rss.xml", "/rss/tr", "/rss/en", "/rss/zh-Hans", "/version.json"]) {
      expect(corpFor(p), p).toEqual([]);
      expect(nextCorp(p), p).toBe(false);
    }
  });

  it("keeps the existing security headers (HSTS, nosniff, CSP) in place", () => {
    for (const k of ["Strict-Transport-Security", "X-Content-Type-Options", "X-Frame-Options", "Permissions-Policy"]) {
      expect(header(k)).toBeTruthy();
    }
    expect(header("Content-Security-Policy")).toContain("default-src 'self'");
  });

  it("remotePatterns holds no wildcard host and keeps every host the repo names", () => {
    const hosts = (config.images?.remotePatterns ?? []).map((p) => p.hostname);
    expect(hosts.filter((h) => h.includes("*"))).toEqual([]);
    expect(hosts).toEqual(
      expect.arrayContaining(["braavolabs.com", "www.braavolabs.com", "burunfark.com", "kocakkmustafa.github.io"]),
    );
    expect((config.images?.remotePatterns ?? []).every((p) => p.protocol === "https")).toBe(true);
  });
});

// WEB-218: the same header rules reach a visitor over two serving paths, and each decides
// "which path gets which header" with its own matcher. Both are asserted separately.
//  - Next path (pages that the Next server answers): next.config.mjs headers() `source` patterns
//    matched by Next's own matcher. getPathMatch is the function Next's router uses for custom
//    routes (next/dist/server/lib/router-utils/filesystem.js buildCustomRoute): it wraps the
//    path-to-regexp copy vendored inside next@16.5.2 (next/dist/compiled/path-to-regexp; its
//    version is not declared in the package, Next's source pins 6.x - not verified here), with
//    strict:true, removeUnnamedParams:true, case-insensitive, and the same optional trailing
//    slash rewrite (modifyRouteRegex) that Next applies to non-internal routes.
//  - Cloudflare path (prepared, not live): the translation in scripts/cloudflare-static-config.mjs.
describe("WEB-218: COOP / CORP over the two serving paths", () => {
  type HeaderRule = { source: string; headers: { key: string; value: string }[] };
  let allRules: HeaderRule[];

  beforeAll(async () => {
    const config = (await import("../next.config.mjs")).default;
    allRules = (await config.headers!()) as HeaderRule[];
  });

  const valuesFor = (
    key: string,
    matches: (source: string, pathname: string) => boolean,
    pathname: string,
  ) =>
    allRules
      .filter((r) => matches(r.source, pathname))
      .flatMap((r) => r.headers.filter((h) => h.key === key).map((h) => h.value));

  const nextMatches = (source: string, pathname: string) =>
    getPathMatch(source, {
      strict: true,
      removeUnnamedParams: true,
      sensitive: false,
      regexModifier: (regex: string) => regex.replace(/\$$/, "(?:\\/)?$"),
    })(pathname) !== false;

  // The Cloudflare model reads the generated `_headers` text (buildHeadersFile), not
  // translateSource().entries, through the asset-worker model in tests/helpers (WEB-236: rules are
  // merged per path and applied in path byte order, not file order; `/prefix/*` matches by prefix,
  // `:name` exactly one segment, a plain path exactly, case-sensitive; `! Key` detaches that header).
  // Only these shapes are accepted; any other pattern throws: the "no COEP/CORP" assertions must
  // never pass because the generator emitted a shape this model was not written for.
  const PREFIX_PATTERN = /^\/([^*:()?+\s]*\/)?\*$/;
  const EXACT_PATTERN = /^\/[^*:()?+\s]*$/;
  const PLACEHOLDER_PATTERN = /^(\/([^*:()?+\s/]+|:[A-Za-z]\w*))+$/;
  const cloudflareValues = (key: string, pathname: string, fileText = buildHeadersFile(allRules)): string[] => {
    for (const line of fileText.split("\n")) {
      if (line === "" || line.startsWith("#") || line.startsWith("  ")) continue;
      if (!PREFIX_PATTERN.test(line) && !EXACT_PATTERN.test(line) && !PLACEHOLDER_PATTERN.test(line)) {
        throw new Error(`Cloudflare model does not understand the pattern shape: ${line}`);
      }
    }
    return cloudflareHeaderValues(fileText, pathname)[key.toLowerCase()] ?? [];
  };

  const SAME_ORIGIN_PATHS = ["/", "/en", "/en/projects/lifeos", "/tr/lab", "/zh-Hans/support", "/es-419/lab", "/api", "/api/health", "/api/leads", "/projects"];
  // The 12 embeddable paths of YENI-32-B: no CORP, no COEP.
  const EMBEDDABLE_PATHS = [
    "/opengraph-image/tr.png",
    "/og/projects/lifeos.png",
    "/icon.svg",
    "/apple-icon.svg",
    "/brand/yulalab-banner.png",
    "/projects/lifeos/design-preview-01-onboarding-750w.webp",
    "/_next/static/chunks/a.js",
    "/_next/image",
    "/_img/projects/lifeos/icon-256w.webp",
    "/experience/stella-dawn.webp",
    "/manifest.webmanifest",
    "/portfolio-registry.json",
  ];
  // YENI-32 remainder (closed by WEB-236): pages without a language prefix (Turkish, the default
  // locale) used to get no CORP on both paths; they now get it like every other page.
  const UNPREFIXED_TR = ["/lab", "/support", "/projects/lifeos"];
  // Paths where the two paths disagree: path -> { next, cloudflare }. Named and explicit on purpose.
  const KNOWN_PATH_DIFFERENCES: Record<string, { next: string[]; cloudflare: string[] }> = {};

  const nextCorp = (p: string) => valuesFor("Cross-Origin-Resource-Policy", nextMatches, p);
  const cfCorp = (p: string) => cloudflareValues("Cross-Origin-Resource-Policy", p);

  describe("Next path (next.config.mjs source patterns through Next's own matcher)", () => {
    it.each(SAME_ORIGIN_PATHS)("%s gets CORP same-origin, exactly once", (p) => expect(nextCorp(p)).toEqual(["same-origin"]));
    it.each(EMBEDDABLE_PATHS)("%s (embeddable) gets no CORP", (p) => expect(nextCorp(p)).toEqual([]));
    it.each(UNPREFIXED_TR)("%s (unprefixed Turkish page) gets CORP same-origin, exactly once", (p) => expect(nextCorp(p)).toEqual(["same-origin"]));
    it.each([...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS])("%s gets COOP same-origin, exactly once", (p) =>
      expect(valuesFor("Cross-Origin-Opener-Policy", nextMatches, p)).toEqual(["same-origin"]));
  });

  describe("Cloudflare path (the generated _headers text through the prefix/exact model)", () => {
    it.each(SAME_ORIGIN_PATHS)("%s gets CORP same-origin, exactly once", (p) => expect(cfCorp(p)).toEqual(["same-origin"]));
    it.each(EMBEDDABLE_PATHS)("%s (embeddable) gets no CORP", (p) => expect(cfCorp(p)).toEqual([]));
    it.each(UNPREFIXED_TR)("%s (unprefixed Turkish page) gets CORP same-origin, exactly once", (p) => expect(cfCorp(p)).toEqual(["same-origin"]));
    it.each([...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS])("%s gets COOP same-origin, exactly once", (p) =>
      expect(cloudflareValues("Cross-Origin-Opener-Policy", p)).toEqual(["same-origin"]));
  });

  // One table-driven test instead of 25 per-path tests per model: every path of every list is
  // still asserted, and a failure names the model and the path (the object diff shows it).
  it("no listed path gets COEP on either serving path", () => {
    const all = [...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS, ...UNPREFIXED_TR];
    expect(all).toHaveLength(25);
    const coep = (values: (p: string) => string[]) => Object.fromEntries(all.map((p) => [p, values(p)]));
    const none = Object.fromEntries(all.map((p) => [p, []]));
    expect(coep((p) => valuesFor("Cross-Origin-Embedder-Policy", nextMatches, p))).toEqual(none);
    expect(coep((p) => cloudflareValues("Cross-Origin-Embedder-Policy", p))).toEqual(none);
  });

  it("the Cloudflare model throws on any pattern shape it does not understand", () => {
    for (const pattern of ["/a/:id*", "/a/(x|y)", "/a/*/b", "/a*", "/a/:rest*", "/a?"]) {
      expect(() => cloudflareValues("Cross-Origin-Embedder-Policy", "/a/b", `${pattern}\n  Cross-Origin-Opener-Policy: same-origin`), pattern).toThrow(/does not understand/);
    }
    expect(cloudflareValues("K", "/a/b", "/a/*\n  K: v")).toEqual(["v"]);
    expect(cloudflareValues("K", "/a", "/a\n  K: v")).toEqual(["v"]);
    expect(cloudflareValues("K", "/a", "/*\n  K: v")).toEqual(["v"]);
    // `:name` is one whole segment, as on Cloudflare (replaces the old "/a/:id throws" case).
    expect(cloudflareValues("K", "/a/b", "/a/:id\n  K: v")).toEqual(["v"]);
    expect(cloudflareValues("K", "/a/b/c", "/a/:id\n  K: v")).toEqual([]);
    expect(cloudflareValues("K", "/a/", "/a/:id\n  K: v")).toEqual([]);
    expect(cloudflareRuleRegExp("/a/:x/:y").test("/a/b/c")).toBe(true);
    // Rules apply in path byte order: an exclusion written BEFORE its setter still wins.
    expect(cloudflareValues("K", "/a/b", "/a/*\n  ! K\n/*\n  K: v")).toEqual([]);
  });

  it("the two paths agree on every listed path except the named known differences", () => {
    const all = [...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS, ...UNPREFIXED_TR];
    const diff = Object.fromEntries(
      all.filter((p) => JSON.stringify(nextCorp(p)) !== JSON.stringify(cfCorp(p))).map((p) => [p, { next: nextCorp(p), cloudflare: cfCorp(p) }]),
    );
    expect(diff).toEqual(KNOWN_PATH_DIFFERENCES);
  });
});
