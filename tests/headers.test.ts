import { describe, expect, it, beforeAll } from "vitest";
import { buildHeadersFile, translateSource } from "../scripts/cloudflare-static-config.mjs";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";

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
      expect(csp).toContain("img-src 'self' data: blob:;");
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
    headers?: () => Promise<unknown>;
    images?: { remotePatterns?: { protocol?: string; hostname: string }[] };
  };

  beforeAll(async () => {
    config = (await import("../next.config.mjs")).default;
    rules = (await config.headers!()) as Rule[];
  });

  // Expand each CORP source with the Cloudflare translator (it also proves every shape is supported).
  function corpFor(pathname: string): string[] {
    return rules
      .filter((r) => r.headers.some((h) => h.key === "Cross-Origin-Resource-Policy"))
      .filter((r) =>
        translateSource(r.source).entries.some(({ pattern }: { pattern: string }) =>
          pattern.endsWith("/*") ? pathname.startsWith(pattern.slice(0, -1)) : pathname === pattern,
        ),
      )
      .map((r) => r.headers.find((h) => h.key === "Cross-Origin-Resource-Policy")!.value);
  }

  it("sends Cross-Origin-Opener-Policy: same-origin on every path (no popup depends on an opener)", () => {
    const all = rules.find((r) => r.source === "/:path*")!;
    expect(all.headers.find((h) => h.key === "Cross-Origin-Opener-Policy")?.value).toBe("same-origin");
  });

  it("never sends Cross-Origin-Embedder-Policy (it would break third-party content)", () => {
    expect(rules.flatMap((r) => r.headers).some((h) => h.key === "Cross-Origin-Embedder-Policy")).toBe(false);
  });

  it.each(["/", "/en", "/en/projects/lifeos", "/tr/lab", "/zh-Hans/support", "/api/health", "/api/leads"])("%s (page or API) is same-origin, exactly once", (p) => expect(corpFor(p)).toEqual(["same-origin"]));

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
    "/experience/stella-bg.webp",
    "/manifest.webmanifest",
    "/portfolio-registry.json",
  ])("%s (embeddable asset) gets no CORP header", (p) => expect(corpFor(p)).toEqual([]));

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
//  - Next path (live today: Netlify + Next server): next.config.mjs headers() `source` patterns
//    matched by Next's own matcher. getPathMatch is the function Next's router uses for custom
//    routes (next/dist/server/lib/router-utils/filesystem.js buildCustomRoute): it wraps the
//    path-to-regexp copy vendored inside next@15.5.29 (next/dist/compiled/path-to-regexp; its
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
  // translateSource().entries: rules apply in file order, `/prefix/*` matches by prefix, a plain
  // path (no wildcard, placeholder or group characters) exactly, and a `! Key` line detaches that
  // header (how the file expresses exclusions). Any other pattern shape throws: the "no COEP/CORP"
  // assertions must never pass because the model silently failed to understand a rule.
  const PREFIX_PATTERN = /^\/([^*:()?+\s]*\/)?\*$/;
  const EXACT_PATTERN = /^\/[^*:()?+\s]*$/;
  const cloudflareValues = (key: string, pathname: string, fileText = buildHeadersFile(allRules)): string[] => {
    const rules: { pattern: string; lines: string[] }[] = [];
    for (const line of fileText.split("\n")) {
      if (line === "" || line.startsWith("#")) continue;
      if (line.startsWith("  ")) rules[rules.length - 1].lines.push(line.slice(2));
      else rules.push({ pattern: line, lines: [] });
    }
    let values: string[] = [];
    for (const { pattern, lines } of rules) {
      if (!PREFIX_PATTERN.test(pattern) && !EXACT_PATTERN.test(pattern)) {
        throw new Error(`Cloudflare model does not understand the pattern shape: ${pattern}`);
      }
      const hit = pattern.endsWith("/*") ? pathname.startsWith(pattern.slice(0, -1)) : pathname === pattern;
      if (!hit) continue;
      for (const l of lines) {
        if (l === `! ${key}`) values = [];
        else if (l.startsWith(`${key}: `)) values.push(l.slice(key.length + 2));
      }
    }
    return values;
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
    "/experience/stella-bg.webp",
    "/manifest.webmanifest",
    "/portfolio-registry.json",
  ];
  // Known open work: pages without a language prefix (Turkish is the default locale) get no CORP.
  // Both paths share the gap, so these are asserted as "none" on both until the rule is widened.
  const KNOWN_GAP_UNPREFIXED_TR = ["/lab", "/support", "/projects/lifeos"];
  // Paths where the two paths disagree: path -> { next, cloudflare }. Named and explicit on purpose.
  const KNOWN_PATH_DIFFERENCES: Record<string, { next: string[]; cloudflare: string[] }> = {};

  const nextCorp = (p: string) => valuesFor("Cross-Origin-Resource-Policy", nextMatches, p);
  const cfCorp = (p: string) => cloudflareValues("Cross-Origin-Resource-Policy", p);

  describe("Next path (next.config.mjs source patterns through Next's own matcher)", () => {
    it.each(SAME_ORIGIN_PATHS)("%s gets CORP same-origin, exactly once", (p) => expect(nextCorp(p)).toEqual(["same-origin"]));
    it.each(EMBEDDABLE_PATHS)("%s (embeddable) gets no CORP", (p) => expect(nextCorp(p)).toEqual([]));
    it.each(KNOWN_GAP_UNPREFIXED_TR)("%s (known gap: unprefixed Turkish page) gets no CORP", (p) => expect(nextCorp(p)).toEqual([]));
    it.each([...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS])("%s gets COOP same-origin, exactly once", (p) =>
      expect(valuesFor("Cross-Origin-Opener-Policy", nextMatches, p)).toEqual(["same-origin"]));
  });

  describe("Cloudflare path (the generated _headers text through the prefix/exact model)", () => {
    it.each(SAME_ORIGIN_PATHS)("%s gets CORP same-origin, exactly once", (p) => expect(cfCorp(p)).toEqual(["same-origin"]));
    it.each(EMBEDDABLE_PATHS)("%s (embeddable) gets no CORP", (p) => expect(cfCorp(p)).toEqual([]));
    it.each(KNOWN_GAP_UNPREFIXED_TR)("%s (known gap: unprefixed Turkish page) gets no CORP", (p) => expect(cfCorp(p)).toEqual([]));
    it.each([...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS])("%s gets COOP same-origin, exactly once", (p) =>
      expect(cloudflareValues("Cross-Origin-Opener-Policy", p)).toEqual(["same-origin"]));
  });

  // One table-driven test instead of 25 per-path tests per model: every path of every list is
  // still asserted, and a failure names the model and the path (the object diff shows it).
  it("no listed path gets COEP on either serving path", () => {
    const all = [...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS, ...KNOWN_GAP_UNPREFIXED_TR];
    expect(all).toHaveLength(25);
    const coep = (values: (p: string) => string[]) => Object.fromEntries(all.map((p) => [p, values(p)]));
    const none = Object.fromEntries(all.map((p) => [p, []]));
    expect(coep((p) => valuesFor("Cross-Origin-Embedder-Policy", nextMatches, p))).toEqual(none);
    expect(coep((p) => cloudflareValues("Cross-Origin-Embedder-Policy", p))).toEqual(none);
  });

  it("the Cloudflare model throws on any pattern shape it does not understand", () => {
    for (const pattern of ["/a/:id", "/a/(x|y)", "/a/*/b", "/a*", "/a/:rest*", "/a?"]) {
      expect(() => cloudflareValues("Cross-Origin-Embedder-Policy", "/a/b", `${pattern}\n  Cross-Origin-Opener-Policy: same-origin`), pattern).toThrow(/does not understand/);
    }
    expect(cloudflareValues("K", "/a/b", "/a/*\n  K: v")).toEqual(["v"]);
    expect(cloudflareValues("K", "/a", "/a\n  K: v")).toEqual(["v"]);
    expect(cloudflareValues("K", "/a", "/*\n  K: v")).toEqual(["v"]);
  });

  it("the two paths agree on every listed path except the named known differences", () => {
    const all = [...SAME_ORIGIN_PATHS, ...EMBEDDABLE_PATHS, ...KNOWN_GAP_UNPREFIXED_TR];
    const diff = Object.fromEntries(
      all.filter((p) => JSON.stringify(nextCorp(p)) !== JSON.stringify(cfCorp(p))).map((p) => [p, { next: nextCorp(p), cloudflare: cfCorp(p) }]),
    );
    expect(diff).toEqual(KNOWN_PATH_DIFFERENCES);
  });
});
