/**
 * Single source for the header, mobile menu and footer link sets. Routes are
 * never renamed here: each entry only maps a visitor-facing label key to an
 * existing route. `tests/header-footer-routes.test.ts` compares these sets
 * with every `src/app/[locale]/**` page so no route silently becomes
 * unreachable. Rationale: docs/yula-execution/header-footer-routes.md.
 */
export type HeaderKey = "consulting" | "projects" | "manifesto" | "transparency";
export type HeaderHref = "/projects" | "/manifesto" | "/consulting" | "/transparency";

/** Desktop order follows the ticket; `primary` entries are the three prominent mobile entries. */
export const HEADER_NAV: ReadonlyArray<{ key: HeaderKey; href: HeaderHref; primary: boolean }> = [
  // W3-2: the same four entries as the home page menu (ExperienceOverlay), so every page carries one menu.
  { key: "consulting", href: "/consulting", primary: true },
  { key: "projects", href: "/projects", primary: true },
  { key: "manifesto", href: "/manifesto", primary: true },
  { key: "transparency", href: "/transparency", primary: false },
];

/** Secondary mobile-only entries (smaller type, below the three primary ones). */
export const MOBILE_EXTRA_NAV = [
  { key: "home", href: "/" },
  { key: "contact", href: "/contact" },
] as const;

/** Header call-to-action (desktop pill and the mobile panel's closing action). */
export const HEADER_CTA = { key: "ctaProjects", href: "/projects" } as const;

export type FooterCompanyKey =
  | "navConsulting" | "navManifesto" | "navTransparency" | "navWhyYula" | "navProjects" | "navNotes"
  | "navStudio" | "navOperatingSystem" | "navContact";

/** `header` entries reuse a `header.*` label (e.g. `header.doors`) instead of a `footer.*` one. */
export const FOOTER_COMPANY_NAV: ReadonlyArray<
  | { key: FooterCompanyKey; href: string; studioOnly?: boolean; ns?: undefined }
  | { key: "doors" | "lab"; href: string; studioOnly?: boolean; ns: "header" }
> = [
  { key: "doors", href: "/start", ns: "header" },
  { key: "lab", href: "/lab", ns: "header" },
  { key: "navConsulting", href: "/consulting" },
  { key: "navManifesto", href: "/manifesto" },
  { key: "navTransparency", href: "/transparency" },
  { key: "navWhyYula", href: "/why-yula" },
  { key: "navProjects", href: "/projects" },
  { key: "navNotes", href: "/notes" },
  { key: "navStudio", href: "/studio", studioOnly: true },
  { key: "navOperatingSystem", href: "/operating-system" },
  { key: "navContact", href: "/contact" },
];

/**
 * Footer company links a visitor should see. The case-study pages were removed
 * (WEB-034; /case-studies answers a 307 to /lab), so no footer entry points at
 * them; a returning case-study surface adds its own entry and gate here.
 */
export function visibleFooterCompanyNav(opts: { studioEnabled: boolean }) {
  return FOOTER_COMPANY_NAV.filter((item) => !item.studioOnly || opts.studioEnabled);
}

export const FOOTER_LEGAL_NAV = [
  { key: "navPrivacy", href: "/privacy" },
  { key: "navTerms", href: "/terms" },
  { key: "navSupport", href: "/support" },
  { key: "navAccessibility", href: "/accessibility" },
] as const;

/**
 * Footer links that point at a static file, not a locale page (WEB-071). They
 * render as a plain `<a>`: the i18n `Link` would put a language prefix in front
 * (`/en/.well-known/…`), which does not exist. The file must exist in `public/`
 * (`tests/header-footer-routes.test.ts` checks it). A status page link is NOT
 * here: the status address depends on WEB-007 and is not final.
 */
export const FOOTER_TRUST_NAV = [
  { key: "navSecurity", href: "/.well-known/security.txt" },
] as const;

/** Footer social labels: proper names, identical in every language. */
export const SOCIAL_LABEL = { x: "X", linkedin: "LinkedIn", instagram: "Instagram" } as const;
