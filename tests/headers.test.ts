import { describe, expect, it, beforeAll } from "vitest";
import { translateSource } from "../scripts/cloudflare-static-config.mjs";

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
