import { fillOstinatoCounts } from "@/data/ostinato-counts";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { firstPublicLink } from "@/lib/store-slots";

/** Canonical production origin for absolute schema.org URLs. */
const ORIGIN = "https://yulalab.com";

/** schema.org applicationCategory + honest live operatingSystem per product. */
const APP_META: Record<string, { category: string; os: string }> = {
  lifeos: { category: "HealthApplication", os: "iOS" },
  braavolabs: { category: "BusinessApplication", os: "iOS, Web" },
  ostinato: { category: "EducationalApplication", os: "iOS" },
};

// The two JS line terminators that JSON allows raw but older parsers reject
// inside script text. Built from char codes so the source holds no raw U+2028/9.
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), "g");
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), "g");

/**
 * JSON for an inline `<script type="application/ld+json">`. `JSON.stringify`
 * leaves `<`, `>` and `&` untouched, so a string value containing `</script>`
 * would end the element early and the rest would parse as HTML (DNT-GUV-08).
 * The escapes below stay valid JSON and decode to the same characters.
 */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(LINE_SEPARATOR, "\\u2028")
    .replace(PARAGRAPH_SEPARATOR, "\\u2029");
}

/**
 * The schema.org graph for the umbrella site:
 *   - Organization (the studio: legalName, contactPoint)
 *   - WebSite
 *   - one SoftwareApplication per live/beta product that has a registered
 *     public listing
 *
 * No date logic (WEB-180-B): the site is served fully static, so anything that
 * depended on "now" would freeze at build time and turn into a false statement
 * once its verification window closed. A store/web listing is a standing fact,
 * so the application node stays; `offers` (price 0 / InStock) are NOT emitted at
 * all, because a price and availability are timed claims. Research and
 * coming-soon products and products without a registered live surface never
 * appear. The `now` argument is accepted for compatibility and ignored.
 *
 * No social `sameAs` until the handles are verified live; the brand rule
 * forbids advertising dead profiles.
 */
export function buildStructuredData(_now?: Date) {
  const organization = {
    "@type": "Organization",
    "@id": `${ORIGIN}/#organization`,
    name: company.name,
    // Legal name: founder decision 2026-12-02 (WEB-026) is "Yula Lab". The 2026-10-29 REL-03
    // record (tests/publisher-identity.test.ts) still holds: sole proprietorship, no postal
    // address published beyond the country.
    legalName: company.legalName,
    address: { "@type": "PostalAddress", addressCountry: "TR" },
    url: ORIGIN,
    email: company.contact.email,
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: company.contact.email,
        url: `${ORIGIN}/support`,
      },
    ],
    logo: `${ORIGIN}/brand/yulalab-banner.png`,
    founder: { "@type": "Person", name: company.founder.name },
    foundingDate: "2025",
    areaServed: "TR",
  };

  const website = {
    "@type": "WebSite",
    "@id": `${ORIGIN}/#website`,
    url: ORIGIN,
    name: company.name,
    inLanguage: SUPPORTED_LOCALES,
    publisher: { "@id": `${ORIGIN}/#organization` },
  };

  const apps = projects
    .map((p) => {
      const record = publicRegistry.find((entry) => entry.slug === p.slug);
      if (!record || (record.lifecycle !== "live" && record.lifecycle !== "beta")) return null;
      const primary = firstPublicLink(p, p.primaryCtaKind ?? "web");
      if (!primary) return null;
      const surface = record.surfaces.find(
        (s) =>
          (s.status === "live" || s.status === "beta") &&
          s.url.replace(/\/$/, "") === primary.replace(/\/$/, ""),
      );
      if (!surface) return null;
      return { p, primary };
    })
    .filter((entry): entry is { p: (typeof projects)[number]; primary: string } => entry !== null)
    .map(({ p, primary }) => {
      const meta = APP_META[p.slug] ?? { category: "MobileApplication", os: "iOS" };
      const stores = [firstPublicLink(p, "appstore"), firstPublicLink(p, "playstore")].filter(
        (href): href is string => Boolean(href),
      );
      // Where the app is installed from: the web app itself, else the store listing
      // (the pre-WEB-025 rule; closed-test links never qualify, see firstPublicLink).
      const installUrl = firstPublicLink(p, "web") ?? stores[0] ?? primary;
      return {
        "@type": "SoftwareApplication",
        "@id": `${ORIGIN}/projects/${p.slug}#app`,
        name: p.name,
        applicationCategory: meta.category,
        operatingSystem: meta.os,
        url: `${ORIGIN}/projects/${p.slug}`,
        installUrl,
        // Public store listings, when the app has any (App Store / Google Play).
        ...(stores.length > 0 ? { sameAs: stores } : {}),
        ...(p.visuals?.icon ? { image: `${ORIGIN}${p.visuals.icon}` } : {}),
        description: fillOstinatoCounts(p.short.en),
        inLanguage: SUPPORTED_LOCALES,
        publisher: { "@id": `${ORIGIN}/#organization` },
      };
    });

  return { "@context": "https://schema.org", "@graph": [organization, website, ...apps] };
}

/** The text of the script; `StructuredData` puts it into every page of the site. */
export function structuredDataText(): string {
  return serializeJsonLd(buildStructuredData());
}

/** The same script as a server component. */
export function JsonLd(_props: { now?: Date } = {}) {
  return (
    <script
      type="application/ld+json"
      // Static data derived from local config, with `<`, `>`, `&` escaped (serializeJsonLd).
      dangerouslySetInnerHTML={{ __html: structuredDataText() }}
    />
  );
}
