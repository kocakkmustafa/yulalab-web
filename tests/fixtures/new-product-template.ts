// YL-109a: a made-up product that lives only in tests. It is not in src/data, not in messages/, not in
// public/. tests/new-product-template.test.ts lays it over the real repository state and asks the real
// checks whether it may be shown as usable; the doc is docs/operations/new-product.md.
import type { ProductPublicRecord, ProjectConfig } from "../../src/lib/types";
import type { DevelopmentPreview } from "../../src/data/product-presentations";
import { SUPPORTED_LOCALES, type Locale } from "../../src/i18n/locales";

export const TEMPLATE_SLUG = "zz-template";
export const TEMPLATE_STORE_URL = "https://apps.apple.com/app/id1000000000";
export const TEMPLATE_PREVIEW_PATH = `/projects/${TEMPLATE_SLUG}/preview-native-20261201.png`;

export const templateConfig: ProjectConfig = {
  slug: TEMPLATE_SLUG,
  name: "Zztemplate",
  monogram: "Z",
  kind: ["mobile"],
  status: "live",
  category: { tr: "Örnek Uygulama", en: "Sample App" },
  tagline: { tr: "Örnek ürün cümlesi.", en: "A sample product sentence." },
  description: {
    tr: "Bu ürün yalnız testte yaşar; gerçek bir ürünü anlatmaz.",
    en: "This product lives only in a test; it describes no real product.",
  },
  short: { tr: "Yalnız testte yaşayan örnek.", en: "A sample that lives only in a test." },
  brand: {
    primary: "#335577",
    secondary: "#557799",
    accent: "#99BBDD",
    background: "#0B0F14",
    foreground: "#EEF3F8",
    gradient: "linear-gradient(135deg, #335577 0%, #99BBDD 100%)",
    glow: "0 0 70px -10px rgba(51,85,119,0.4)",
    fontDisplay: "Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: "ui-monospace, monospace",
  },
  visuals: { logo: `/projects/${TEMPLATE_SLUG}/icon.png`, icon: `/projects/${TEMPLATE_SLUG}/icon.png`, screenshots: [] },
  features: [
    {
      title: { tr: "Örnek özellik", en: "Sample feature" },
      description: { tr: "Örnek özellik açıklaması.", en: "A sample feature description." },
      icon: "Sparkles",
    },
  ],
  stats: [],
  vision: { tr: "Örnek vizyon.", en: "A sample vision." },
  mission: { tr: "Örnek misyon.", en: "A sample mission." },
  order: 99,
  primaryCtaKind: "appstore",
  links: [
    { kind: "appstore", href: TEMPLATE_STORE_URL },
    { kind: "playstore", href: null },
  ],
};

export const templateRecord: ProductPublicRecord = {
  slug: TEMPLATE_SLUG,
  name: "Zztemplate",
  lifecycle: "live",
  surfaces: [
    {
      kind: "ios",
      url: TEMPLATE_STORE_URL,
      status: "live",
      source: "made-up record for tests/new-product-template.test.ts; no real readback",
      verifiedAt: "2026-12-22",
      expiresAt: "2027-02-01",
    },
  ],
  primaryCta: { labelTr: "Zztemplate'i incele", labelEn: "Explore Zztemplate", url: `/projects/${TEMPLATE_SLUG}` },
  screenshots: [],
  claims: [],
  privacyUrl: "/privacy/motion",
  supportUrl: "/support",
  deleteAccountUrl: "/delete-account/motion",
  deleteAccountSource: "src/app/[locale]/delete-account/motion/page.tsx (own-site route)",
  updatedAt: "2026-12-22",
};

export const templatePreview: DevelopmentPreview = {
  path: TEMPLATE_PREVIEW_PATH,
  sourceBuild: "development-ios-0000000000000000000000000000000000000000",
  capturedAt: "2026-12-01",
  captureKind: "functional",
  alt: { tr: "Örnek geliştirme ekranı.", en: "A sample development screen." },
};

export const TEMPLATE_PREVIEW_SIZE = { width: 1206, height: 2622 };

/** `product.<slug>` copy of the product page, English source. */
export const templateCopyEn: Record<string, string> = {
  eyebrow: "Product {n} · Sample",
  lede: "A sample lede that lives only in a test.",
};

/** A distinct text per language so "same as English" (pending) never fires for the complete case. */
export function templateCopy(locale: Locale): Record<string, string> {
  if (locale === "en") return { ...templateCopyEn };
  return Object.fromEntries(Object.entries(templateCopyEn).map(([k, v]) => [k, `[${locale}] ${v}`]));
}

export const templateLocales: readonly Locale[] = SUPPORTED_LOCALES;
