import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FOOTER_COMPANY_NAV, FOOTER_LEGAL_NAV, FOOTER_TRUST_NAV, HEADER_CTA, HEADER_NAV, MOBILE_EXTRA_NAV, visibleFooterCompanyNav } from "@/components/layout/nav-config";
import { projects } from "@/data/projects";
import { company } from "@/data/company";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

const pagesRoot = path.join(process.cwd(), "src/app/[locale]");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name === "page.tsx" ? [path.join(dir, entry.name)] : [],
  );
}
const routes = walk(pagesRoot).map((file) => {
  const route = "/" + path.relative(pagesRoot, path.dirname(file)).split(path.sep).join("/");
  return route === "/." ? "/" : route;
}).sort();

/** Links a visitor can reach from the header, the mobile menu and the footer (studio counted as enabled). */
const linked = new Set<string>([
  "/",
  ...HEADER_NAV.map((n) => n.href),
  ...MOBILE_EXTRA_NAV.map((n) => n.href),
  HEADER_CTA.href,
  ...FOOTER_COMPANY_NAV.map((n) => n.href),
  ...FOOTER_LEGAL_NAV.map((n) => n.href),
]);

/** Routes not in header/footer on purpose; every entry needs a reason and a reachable parent. */
const ALLOWLIST: Record<string, { reason: string; via: string | null; orphanReason?: string }> = {
  "/[...rest]": { reason: "catch-all that renders the localized 404; not a destination", via: "/" },
  "/page-not-found": { reason: "the localized 404, made once per language while building (YL-091); answers 404, not a destination", via: "/" },
  "/privacy/braavolabs": { reason: "per-product privacy notice, listed on the privacy hub", via: "/privacy" },
  "/privacy/burunfarki": { reason: "store privacy URL of a product no longer shown on the site; page stays live, not listed on the privacy hub, reached from the privacy page footer links only", via: "/privacy" },
  "/privacy/lifeos": { reason: "per-product privacy notice, listed on the privacy hub", via: "/privacy" },
  "/privacy/motion": { reason: "per-product privacy notice, listed on the privacy hub and support page", via: "/privacy" },
  "/delete-account/lifeos": { reason: "store data-deletion URL for the store listing; also linked from the support page", via: "/support" },
  "/press": { reason: "press page (YL-108), closed by default (NEXT_PUBLIC_PRESS_PAGE_ENABLED!==1 answers 404)", via: null, orphanReason: "closed-by-default page; its link comes with the switch, on the founder's word" },
  "/prototype/contact": { reason: "WEB-UX-04 prototype route, closed by default (UX_PROTOTYPE!==1 answers 404)", via: null, orphanReason: "closed-by-default prototype; no in-site link by design" },
  "/prototype/projects": { reason: "WEB-UX-04 prototype route, closed by default (UX_PROTOTYPE!==1 answers 404)", via: null, orphanReason: "closed-by-default prototype; no in-site link by design" },
  "/prototype/projects/[slug]": { reason: "WEB-UX-04 prototype route, closed by default (UX_PROTOTYPE!==1 answers 404)", via: null, orphanReason: "closed-by-default prototype; no in-site link by design" },
  "/prototype/start": { reason: "WEB-UX-04 prototype route, closed by default (UX_PROTOTYPE!==1 answers 404)", via: null, orphanReason: "closed-by-default prototype; no in-site link by design" },
  "/delete-account/motion": { reason: "store data-deletion URL for the store listings", via: null, orphanReason: "known orphan: only the sitemap links it; no in-site link today" },
};
/** Dynamic routes are covered by their list page (and, for products, by per-product footer links). */
const DYNAMIC_PARENT: Record<string, string> = {
  "/notes/[slug]": "/notes",
  "/projects/[slug]": "/projects",
};

describe("header and footer route table", () => {
  it("discovers the known page set", () => {
    expect(routes.length).toBeGreaterThanOrEqual(20);
    expect(routes).toContain("/projects");
  });

  it("leaves no page unreachable unless allow-listed with a reason", () => {
    const orphans = routes.filter((route) => {
      if (linked.has(route) || route in ALLOWLIST) return false;
      const parent = DYNAMIC_PARENT[route];
      return !(parent && linked.has(parent));
    });
    expect(orphans).toEqual([]);
  });

  it("keeps allow-list entries real, reasoned and anchored to a linked parent", () => {
    for (const [route, entry] of Object.entries(ALLOWLIST)) {
      expect(routes, `stale allow-list entry ${route}`).toContain(route);
      expect(entry.reason.length).toBeGreaterThan(10);
      if (entry.via === null) {
        expect(entry.orphanReason?.length ?? 0, `${route}: orphans need an orphanReason`).toBeGreaterThan(10);
      } else {
        expect(linked.has(entry.via), `${route} via ${entry.via}`).toBe(true);
      }
      expect(linked.has(route), `${route} is linked; drop it from the allow-list`).toBe(false);
    }
  });

  it("points every header, menu and footer entry at an existing page", () => {
    for (const href of linked) expect(routes, href).toContain(href === "/" ? "/" : href);
  });

  it("exposes the home menu entries (W3-2: one menu on every page)", () => {
    expect(HEADER_NAV.map((n) => [n.key, n.href])).toEqual([
      ["consulting", "/consulting"], ["projects", "/projects"], ["manifesto", "/manifesto"], ["transparency", "/transparency"],
    ]);
    expect(HEADER_NAV.filter((n) => n.primary).map((n) => n.key)).toEqual(["consulting", "projects", "manifesto"]);
  });

  it("links the Lab from the footer with the translated header label", () => {
    expect(FOOTER_COMPANY_NAV).toContainEqual({ key: "lab", href: "/lab", ns: "header" });
  });

  it("never gives one visible label two different targets across the header, mobile menu and footer (WEB-015)", () => {
    // Background: the footer "Lab" (/lab) and an older header "Lab" (/notes) once shared a label with two targets.
    const messages = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", "en.json"), "utf8")) as {
      header: Record<string, string>;
      footer: Record<string, string>;
    };
    const entries: Array<{ source: string; label: string | undefined; href: string }> = [
      ...HEADER_NAV.map((n) => ({ source: `header.${n.key}`, label: messages.header[n.key], href: n.href })),
      ...MOBILE_EXTRA_NAV.map((n) => ({ source: `header.${n.key}`, label: messages.header[n.key], href: n.href })),
      { source: `header.${HEADER_CTA.key}`, label: messages.header[HEADER_CTA.key], href: HEADER_CTA.href },
      ...FOOTER_COMPANY_NAV.map((n) => {
        const ns = n.ns === "header" ? "header" : "footer";
        return { source: `${ns}.${n.key}`, label: messages[ns][n.key], href: n.href };
      }),
      ...FOOTER_LEGAL_NAV.map((n) => ({ source: `footer.${n.key}`, label: messages.footer[n.key], href: n.href })),
      ...FOOTER_TRUST_NAV.map((n) => ({ source: `footer.${n.key}`, label: messages.footer[n.key], href: n.href })),
    ];
    const targetsByLabel = new Map<string, Set<string>>();
    for (const { source, label, href } of entries) {
      expect(typeof label === "string" && label.trim().length > 0, `${source} has an English label`).toBe(true);
      const key = (label as string).trim().toLowerCase();
      targetsByLabel.set(key, (targetsByLabel.get(key) ?? new Set()).add(href));
    }
    const clashes = [...targetsByLabel].filter(([, hrefs]) => hrefs.size > 1).map(([label, hrefs]) => `${label}: ${[...hrefs].join(" vs ")}`);
    expect(clashes).toEqual([]);
    expect(targetsByLabel.get("lab")).toEqual(new Set(["/lab"]));
    expect(targetsByLabel.get("security contact")).toEqual(new Set(["/.well-known/security.txt"]));
  });

  it("has no case-study page and no footer link to one (WEB-034: /case-studies answers a 307 to /lab)", () => {
    for (const studioEnabled of [true, false]) {
      expect(visibleFooterCompanyNav({ studioEnabled }).map((i) => i.href)).not.toContain("/case-studies");
    }
    expect(FOOTER_COMPANY_NAV.map((n) => n.href)).not.toContain("/case-studies");
    expect(routes.filter((route) => route.startsWith("/case-studies"))).toEqual([]);
  });

  it("renders a footer product link for every project slug", () => {
    const footer = fs.readFileSync(path.join(process.cwd(), "src/components/layout/Footer.tsx"), "utf8");
    expect(footer).toMatch(/projects\.map\(\(p\) =>[\s\S]*href=\{`\/projects\/\$\{p\.slug\}`\}/);
    expect(projects.length).toBeGreaterThan(0);
    expect(routes).toContain("/projects/[slug]");
  });

  it("never links an unverified store from the footer", () => {
    const footer = fs.readFileSync(path.join(process.cwd(), "src/components/layout/Footer.tsx"), "utf8");
    const nav = fs.readFileSync(path.join(process.cwd(), "src/components/layout/nav-config.ts"), "utf8");
    const store = /apps\.apple\.com|itunes\.apple\.com|play\.google\.com|appstore|google\s*play/i;
    expect(footer).not.toMatch(store);
    expect(nav).not.toMatch(store);
    for (const url of Object.values(company.socials)) expect(url).not.toMatch(store);
  });

  it("carries complete header keys in every language", () => {
    const keys = ["products", "lab", "approach", "collaboration", "home", "contact", "ctaProjects", "menuOpen", "menuClose", "language"];
    for (const locale of SUPPORTED_LOCALES) {
      const header = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")).header;
      for (const key of keys) expect(typeof header[key] === "string" && header[key].trim().length > 0, `${locale}.header.${key}`).toBe(true);
    }
  });

  it("carries a label for every footer file link in every language (WEB-071)", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const footer = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")).footer;
      for (const { key } of FOOTER_TRUST_NAV) expect(typeof footer[key] === "string" && footer[key].trim().length > 0, `${locale}.footer.${key}`).toBe(true);
    }
  });

  it("links the security contact file as a plain anchor with no language prefix (WEB-071)", () => {
    expect(FOOTER_TRUST_NAV).toContainEqual({ key: "navSecurity", href: "/.well-known/security.txt" });
    for (const { href } of FOOTER_TRUST_NAV) {
      // the target is a real file in public/, so the address works unchanged in every language
      expect(fs.existsSync(path.join(process.cwd(), "public", href)), `public${href} exists`).toBe(true);
      expect(SUPPORTED_LOCALES.some((locale) => href === `/${locale}` || href.startsWith(`/${locale}/`))).toBe(false);
    }
    // the i18n Link would prefix a locale ("/en/.well-known/…"); the footer must use a plain <a> here
    const footer = fs.readFileSync(path.join(process.cwd(), "src/components/layout/Footer.tsx"), "utf8");
    expect(footer).toMatch(/FOOTER_TRUST_NAV\.map\(\(item\) => \([\s\S]*?<a href=\{item\.href\}/);
    expect(footer).not.toMatch(/FOOTER_TRUST_NAV\.map\(\(item\) => \([\s\S]*?<Link\b[^>]*href=\{item\.href\}/);
  });
});
