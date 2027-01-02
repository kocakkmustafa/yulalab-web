import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { buildRedirectsFile } from "../scripts/cloudflare-static-config.mjs";
import { DEFAULT_LOCALE, ENGLISH_PREFIX_STATUS, SUPPORTED_LOCALES } from "../src/i18n/locales";
import { publicRegistry } from "../src/data/public-registry";
import { buildStructuredData } from "../src/components/common/JsonLd";
import { checkRegistryExport, listPresentableClaims, siteDate } from "../src/lib/public-registry";
import { DYNAMIC_ROUTES, LOCALES, NOT_FOUND_PATH, OG_REDIRECT_CASES, REDIRECT_CASES, STATIC_PAGES, URL_MATRIX, VERIFICATION_ROUTES } from "./fixtures/url-matrix";

/**
 * WEB-181, layer 1 of the static contract: NO build, NO server. The URL matrix
 * (tests/fixtures/url-matrix.ts) must agree with next.config.mjs redirects(),
 * the generated Cloudflare `_redirects`, the locale list, the store addresses
 * in the registry and the route files under src/app. Layer 2 is
 * e2e/static-contract.spec.ts (same matrix, against BASE_URL).
 */
const ROOT = path.resolve(import.meta.dirname, "..");
type NextRedirect = { source: string; destination: string; permanent?: boolean };
let redirects: NextRedirect[];
let redirectsFile: string;

beforeAll(async () => {
  const config = (await import("../next.config.mjs")).default;
  redirects = (await config.redirects!()) as NextRedirect[];
  redirectsFile = buildRedirectsFile(redirects);
});

function nextRedirect(url: string) {
  for (const r of redirects) {
    const params = getPathMatch(r.source, { removeUnnamedParams: true, strict: false })(url);
    if (!params) continue;
    let dest = r.destination;
    for (const [k, v] of Object.entries(params as Record<string, string>)) dest = dest.replaceAll(`:${k}`, v);
    return { destination: dest, code: r.permanent ? 308 : 307 };
  }
  return null;
}

/** `_redirects` semantics: exact line, or `prefix/*` splat. Returns "<dest> <code>" or null. */
function cloudflareRedirect(url: string) {
  for (const line of redirectsFile.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [pattern, dest, code] = line.split(" ");
    const hit = pattern.endsWith("/*") ? url.startsWith(pattern.slice(0, -1)) : url === pattern;
    if (hit) return `${dest} ${code}`;
  }
  return null;
}

describe("matrix shape", () => {
  it("has unique ids and unique paths", () => {
    expect(new Set(URL_MATRIX.map((e) => e.id)).size).toBe(URL_MATRIX.length);
    expect(new Set(URL_MATRIX.map((e) => e.path)).size).toBe(URL_MATRIX.length);
  });

  it("covers all fourteen languages; en is unprefixed, every other language is prefixed", () => {
    expect(LOCALES).toEqual(SUPPORTED_LOCALES);
    expect(LOCALES).toHaveLength(14);
    for (const locale of LOCALES) {
      for (const page of STATIC_PAGES) {
        const p = locale === "en" ? page : `/${locale}${page === "/" ? "" : page}`;
        const entry = URL_MATRIX.find((e) => e.path === p);
        expect(entry, p).toBeDefined();
        expect(entry).toMatchObject({ kind: "page", firstStatus: 200, worker: "none" });
      }
    }
    // en never carries a prefix in a canonical (page) address.
    expect(URL_MATRIX.filter((e) => e.kind === "page" && /^\/en(\/|$)/.test(e.path))).toEqual([]);
  });

  it("every static page has its route file; every dynamic route has its handler", () => {
    for (const page of STATIC_PAGES) {
      const dir = page === "/" ? "" : page;
      expect(fs.existsSync(path.join(ROOT, "src/app/[locale]", dir, "page.tsx")), page).toBe(true);
    }
    for (const r of VERIFICATION_ROUTES) {
      expect(fs.existsSync(path.join(ROOT, "src/app/[locale]", r, "route.ts")), r).toBe(true);
    }
    const apiDirs = (fs.readdirSync(path.join(ROOT, "src/app/api"), { recursive: true }) as string[])
      .filter((f) => path.basename(f) === "route.ts")
      .map((f) => path.dirname(f))
      .sort();
    expect(DYNAMIC_ROUTES.map((d) => d.path.replace("/api/", "")).sort()).toEqual(apiDirs);
  });

  it("dynamic = /api/* and the two verification routes (Worker required); static pages need no Worker", () => {
    const required = URL_MATRIX.filter((e) => e.worker === "required");
    expect(required.every((e) => e.kind === "dynamic")).toBe(true);
    expect(required.filter((e) => e.path.startsWith("/api/"))).toHaveLength(DYNAMIC_ROUTES.length);
    expect(required.filter((e) => !e.path.startsWith("/api/"))).toHaveLength(VERIFICATION_ROUTES.length * LOCALES.length);
    expect(URL_MATRIX.filter((e) => e.kind === "page").every((e) => e.worker === "none" && e.firstStatus === 200)).toBe(true);
  });
});

describe("store addresses", () => {
  it("every own-site privacy / support / delete-account address in the registry is a matrix 200 in 14 languages", () => {
    const paths = new Set<string>();
    for (const record of publicRegistry) {
      for (const url of [record.privacyUrl, record.supportUrl, record.deleteAccountUrl]) {
        if (url?.startsWith("/")) paths.add(url);
      }
    }
    expect(paths.size).toBeGreaterThan(0);
    for (const p of paths) {
      const pathOnly = p.split("#")[0].split("?")[0];
      expect(STATIC_PAGES as readonly string[], p).toContain(pathOnly);
    }
  });
});

describe("redirects: matrix = next.config = generated Cloudflare _redirects", () => {
  const redirectEntries = URL_MATRIX.filter((e) => e.kind === "redirect");

  it("matrix redirects: every case in 14 languages, the former /en of those that stay on this site, plus the eight fixed OG redirects", () => {
    expect(OG_REDIRECT_CASES).toHaveLength(8);
    expect(redirectEntries).toHaveLength(REDIRECT_CASES.length * LOCALES.length + REDIRECT_CASES.filter((r) => r.to.startsWith("/")).length + OG_REDIRECT_CASES.length);
    expect(new Set(redirectEntries.map((e) => e.firstStatus))).toEqual(new Set([307, 308]));
  });

  it.each(redirectEntries.map((e) => [e.path, e] as const))("%s: next.config and _redirects give the matrix answer", (_p, e) => {
    const n = nextRedirect(e.path);
    expect(n, "next.config has the rule").not.toBeNull();
    expect(n).toEqual({ destination: e.location, code: e.firstStatus });
    expect(cloudflareRedirect(e.path)).toBe(`${e.location} ${e.firstStatus}`);
  });

  it("the languages written out in next.config are the ones of src/i18n, and no former address is kept by a browser", () => {
    const lists = redirects.flatMap((r) => {
      const written = /^\/:locale\(([^)]*)\)/.exec(r.source);
      return written ? [{ r, list: written[1].split("|") }] : [];
    });
    expect(lists.length).toBeGreaterThan(0);
    for (const { r, list } of lists) {
      // To another site no language goes along: there the former /en may stand in the same rule.
      const own = r.destination.startsWith("/");
      expect([...list].sort(), r.source).toEqual(SUPPORTED_LOCALES.filter((l) => !own || l !== DEFAULT_LOCALE).sort());
      if (own) expect(r.destination, r.source).toMatch(/^\/:locale(\/|$)/);
    }
    const english = redirects.filter((r) => r.source.startsWith(`/${DEFAULT_LOCALE}/`));
    expect(english).toHaveLength(3);
    for (const r of english) expect(r.permanent ? 308 : 307, r.source).toBe(r.source.startsWith("/en/case-studies/") ? 307 : ENGLISH_PREFIX_STATUS);
    expect(redirects.filter((r) => /^\/tr(\/|$)/.test(r.source))).toEqual([]);
  });

  it("no redirect rule of next.config is missing from the matrix, and no extra rule exists", () => {
    // 6 sources, each for English and for the 13 languages with a prefix, plus the former /en of the three that stay on this site
    const covered = new Set([...REDIRECT_CASES, ...OG_REDIRECT_CASES].map((c) => c.from.replace(/^\/(case-studies)\/.*$/, "/$1")));
    const sources = new Set(
      redirects.map((r) => r.source.replace(/^\/(?::locale\([^)]*\)|en(?=\/))/, "").replace(/\/:path\*$/, "")),
    );
    expect([...sources].sort()).toEqual([...covered].sort());
  });

  it("an own-site redirect lands on a matrix 200", () => {
    for (const e of redirectEntries.filter((x) => x.finalPath)) {
      expect(URL_MATRIX.find((m) => m.path === e.finalPath), e.id).toMatchObject({ firstStatus: 200 });
    }
  });

  it("the other pages and unknown addresses get no redirect rule (404 stays 404)", () => {
    for (const e of URL_MATRIX.filter((x) => x.kind === "page" || x.kind === "not-found")) {
      expect(nextRedirect(e.path), e.path).toBeNull();
      expect(cloudflareRedirect(e.path), e.path).toBeNull();
    }
  });
});

describe("404", () => {
  it("one unknown address per language is a real 404 and every language has a not-found title to render", () => {
    const nf = URL_MATRIX.filter((e) => e.kind === "not-found");
    expect(nf).toHaveLength(14);
    expect(nf.every((e) => e.firstStatus === 404 && e.path.endsWith(NOT_FOUND_PATH))).toBe(true);
    for (const locale of LOCALES) {
      const copy = JSON.parse(fs.readFileSync(path.join(ROOT, "messages", `${locale}.json`), "utf8"));
      expect(String(copy.notFound?.title ?? "").trim().length, locale).toBeGreaterThan(0);
    }
  });
});

/* ---- Istanbul day boundary -------------------------------------------------
 * After Istanbul midnight, with NO new build, what is published must not turn
 * wrong. Green here: what is already clock-free. The checks that still depend
 * on "today" (time-limited claim, ISR) were added by WEB-180-F2 (last two tests). */
const claimExpiries = [
  ...new Set(
    publicRegistry.flatMap((r) => [
      ...r.claims.map((c) => c.expiresAt),
      ...(r.surfaces ?? []).map((s: { expiresAt?: string }) => s.expiresAt),
    ]).filter((d): d is string => typeof d === "string"),
  ),
].sort();
const justBefore = (day: string) => new Date(`${day}T23:59:59+03:00`);
const justAfter = (day: string) => new Date(new Date(`${day}T00:00:00+03:00`).getTime() + 24 * 3600_000 + 1000);
// Must not be before the asOf of public/portfolio-registry.json (the file is re-exported on every renewal).
const SAMPLE_DAY = "2026-12-31";

describe("Istanbul day boundary (no new build)", () => {
  it("the sample boundary is a real Istanbul midnight with no expiry on it", () => {
    expect(siteDate(justBefore(SAMPLE_DAY))).toBe("2026-12-31");
    expect(siteDate(justAfter(SAMPLE_DAY))).toBe("2027-01-01");
    expect(claimExpiries).not.toContain(SAMPLE_DAY);
  });

  it("structured data (JSON-LD) is identical across a midnight that expires nothing", () => {
    expect(JSON.stringify(buildStructuredData(justAfter(SAMPLE_DAY)))).toBe(
      JSON.stringify(buildStructuredData(justBefore(SAMPLE_DAY))),
    );
  });

  it("the published registry file stays verifiable the day after the sample midnight", () => {
    const file = fs.readFileSync(path.join(ROOT, "public/portfolio-registry.json"), "utf8");
    const result = checkRegistryExport(file, publicRegistry, justAfter(SAMPLE_DAY));
    expect(result.errors).toEqual([]);
  });

  it("share card, sitemap, robots, RSS and layout read no clock", () => {
    const files = [
      "src/app/sitemap.ts",
      "src/app/robots.ts",
      "src/app/rss/feed.ts",
      "src/app/rss.xml/route.ts",
      "src/app/[locale]/layout.tsx",
      ...fs.readdirSync(path.join(ROOT, "src/app/opengraph-image")).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/app/opengraph-image/${f}`),
    ];
    for (const f of files) {
      const src = fs.readFileSync(path.join(ROOT, f), "utf8");
      expect(src, f).not.toMatch(/new Date\(\s*\)|Date\.now\(|siteDate\(/);
    }
  });

  it("the shipped registry file carries no clock stamp other than the fixed asOf", () => {
    const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, "public/portfolio-registry.json"), "utf8"));
    expect(parsed.generatedAt).toBe("static");
    expect(parsed.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("time-limited claim: the static guard rejects built output that prints a claim, so nothing can lapse after the build", () => {
    // The sample midnight expires no claim, so the presentable set is the same on both sides...
    const presentable = (d: Date) => publicRegistry.flatMap((r) => listPresentableClaims(r, d).map((c) => c.id)).sort();
    expect(presentable(justAfter(SAMPLE_DAY))).toEqual(presentable(justBefore(SAMPLE_DAY)));
    // ...and the build guard (WEB-180-A auditor claim check, wired by WEB-180-F2) is red on a page that carries one.
    const statement = publicRegistry.flatMap((r) => r.claims).map((c) => c.statementEn).find((s) => s && s.length > 10);
    expect(statement).toBeTruthy();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daybound-claim-"));
    fs.mkdirSync(path.join(dir, ".next/server/app"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".next/prerender-manifest.json"), JSON.stringify({ routes: { "/en": { initialRevalidateSeconds: false } } }));
    fs.writeFileSync(path.join(dir, ".next/server/app/en.html"), `<p>${statement}</p>`);
    const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/verify-render-mode.mjs")], { cwd: dir, encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(`${res.stdout}${res.stderr}`).toContain("time-limited claim text found");
  });

  it("ISR: no page, route or config can regenerate after the build (the 'today' of a page is the build day)", () => {
    const walk = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(d, e.name);
        return e.isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(e.name) ? [p] : [];
      });
    const offenders = walk(path.join(ROOT, "src/app")).filter((f) =>
      /export\s+const\s+(revalidate|fetchCache)\b|\bunstable_cache\b|\brevalidate\s*:\s*\d/.test(fs.readFileSync(f, "utf8")),
    );
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
    // and the guard itself is red on a manifest that regenerates
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daybound-isr-"));
    fs.mkdirSync(path.join(dir, ".next"));
    fs.writeFileSync(path.join(dir, ".next/prerender-manifest.json"), JSON.stringify({ routes: { "/en": { initialRevalidateSeconds: 3600 } } }));
    const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/verify-render-mode.mjs")], { cwd: dir, encoding: "utf8" });
    expect(res.status).toBe(1);
  });
});
