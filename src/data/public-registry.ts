import type { StoreAddressField, StoreAddressRead, StoreAddressValue } from "@/lib/public-registry";
import type { ProductPublicRecord } from "@/lib/types";

// Single source of truth for sanitised public product status/claim data —
// roadmap §4.1/§6 (Y-P0-003). Consumed by the main site (via
// src/lib/public-registry.ts + scripts/export-public-registry.ts) and by
// links.yulalab.com (via the generated public/portfolio-registry.json).
//
// Every surface/claim below carries a real source and verifiedAt — where
// this session could freshly confirm a fact against actual code (the
// explainability/Sentry/primitive-count corrections — see
// EVIDENCE-LEDGER.md Y-20260819-P0-001), evidenceKind is "measured" or
// "source-code-verified" with that date.
// Where the only evidence is "this is what our own ProjectConfig data
// says" without a fresh independent re-check, evidenceKind is honestly
// "self-reported" — a weaker claim than "measured", not a stronger one
// dressed up with a fake verification event. Nothing here invents a
// verifiedAt for a check that was never actually performed.
export const publicRegistry: ProductPublicRecord[] = [
  {
    slug: "braavolabs",
    name: "Braavolabs",
    lifecycle: "beta",
    surfaces: [
      {
        kind: "web",
        url: "https://braavolabs.com",
        status: "live",
        source: "https://braavolabs.com (second public readback on 2026-12-22, YL-012 read 11:52-12:02: https://braavolabs.com, /support and /legal/account-deletion each answered 308 to the www.braavolabs.com address with the same path and 200, English, right page; status code, final address and language only, title and page content not read; this renews the window, the earlier readback follows) (public HTTP readback on 2026-12-04T00:03:37Z (Europe/Istanbul date 2026-12-04): redirected to https://www.braavolabs.com/ with 200; title 'Cross-vendor AI, under your control. | Braavolabs'; https://braavolabs.com/legal/account-deletion redirected to https://www.braavolabs.com/legal/account-deletion with 200; status code, final address and title only, page content (pricing, claims) not read; authenticated features not reverified)",
        verifiedAt: "2026-12-22",
        expiresAt: "2027-02-20",
      },
      {
        kind: "ios",
        url: "https://apps.apple.com/us/app/braavolabs/id6771440905",
        status: "live",
        source: "https://itunes.apple.com/lookup?id=6771440905&country=us (YL-012 read 2026-12-22 11:52-12:02: public Apple lookup finds the app in TR, US and DE, live version 1.2.0; the full country list was not read; earlier US and TR public Apple lookup on 2026-12-02: resultCount=1, Braavolabs 1.2.0 (current version released 2026-11-24), Free, minimum iOS 17.0; store page https://apps.apple.com/us/app/braavolabs/id6771440905 returned 200; listing availability only)",
        verifiedAt: "2026-12-22",
        expiresAt: "2027-02-20",
      },
    ],
    primaryCta: { labelTr: "Braavolabs'ı incele", labelEn: "Explore Braavolabs", url: "/projects/braavolabs" },
    screenshots: [],
    claims: [
      {
        id: "braavolabs-primitive-count",
        subjectTr: "Konu: yapı taşı türlerinin sayısı",
        subjectEn: "Subject: number of building block types",
        claimState: "source_verified",
        verificationMethod: "source_review",
        buildOrCommit: "braavolabs/platform@d23b607042c3 (main, temiz ağaç, 2026-12-30; v0.2.13 etiketinde de aynı)",
        publishableAsPresentTense: true,
        figures: ["9"],
        figureWords: { "9": { tr: "Dokuz", en: "Nine" } },
        statementTr: "Dokuz primitif: ACQUISITION, SALES, DELIVERY, CONTENT, OPERATIONS, FINANCE, ANALYTICS, MEMORY, GOVERNANCE.",
        statementEn: "Nine primitives: ACQUISITION, SALES, DELIVERY, CONTENT, OPERATIONS, FINANCE, ANALYTICS, MEMORY, GOVERNANCE.",
        evidenceKind: "source-code-verified",
        source: "ventures/braavolabs/platform/packages/core/src/constants/primitives.ts",
        scopeTr: "Primitif tipi/adı sayısı; kombinasyon uzayının büyüklüğü değil.",
        scopeEn: "The number of primitive types by name; not the size of the combination space.",
        owner: "braavolabs",
        verifiedAt: "2026-12-30",
        expiresAt: "2027-02-28",
      },
      {
        id: "braavolabs-provider-count",
        subjectTr: "Konu: desteklenen yapay zekâ sağlayıcılarının sayısı",
        subjectEn: "Subject: number of supported AI providers",
        claimState: "source_verified",
        verificationMethod: "source_review",
        buildOrCommit: "braavolabs/platform@d23b607042c3 (main, temiz ağaç, 2026-12-30; v0.2.13 etiketinde de aynı)",
        publishableAsPresentTense: true,
        figures: ["10"],
        statementTr: "10 LLM sağlayıcı türü (BYOK); yerel ve özel adresli seçenekler dahil — 2026-12-30 itibarıyla.",
        statementEn: "10 LLM provider types (BYOK), including local and own-address options — as of 2026-12-30.",
        evidenceKind: "source-code-verified",
        source: "ventures/braavolabs/platform/packages/api/src/services/ai-client.ts (AIProviderType) + modules/settings/router.ts (aiConfigSchema: the types a settings save accepts)",
        scopeTr: "Desteklenen sağlayıcı sayısı; her sağlayıcının her modelinin aynı kalitede test edildiği iddiası değil.",
        scopeEn: "The number of supported providers; not a claim that every model from every provider is tested to the same standard.",
        owner: "braavolabs",
        verifiedAt: "2026-12-30",
        expiresAt: "2027-02-28",
      },
      {
        id: "braavolabs-combination-space",
        subjectTr: "Konu: bir çalıştırmadaki adım sınırı",
        subjectEn: "Subject: limit of steps in one run",
        claimState: "source_verified",
        verificationMethod: "source_review",
        buildOrCommit: "braavolabs/platform@d23b607042c3 (main, temiz ağaç, 2026-12-30; v0.2.13 etiketinde de aynı)",
        publishableAsPresentTense: true,
        statementTr: "Geniş (şablonsuz) birleşim uzayı — çalıştırmaların sabit tavanları var (sıradan bir çalıştırmada en çok 50 adım; hiyerarşik çalıştırmanın her yürütmesi devir sayısıyla sınırlı), matematiksel olarak sınırsız değil.",
        statementEn: "An open-ended (template-free) combination space — runs have fixed caps (at most 50 steps in an ordinary run; each execution of a hierarchical run is capped by the number of delegations), not mathematically unlimited.",
        evidenceKind: "source-code-verified",
        source: "ventures/braavolabs/platform/packages/api/src/modules/pipeline/runner.ts (MAX_STEPS_PER_RUN) + router.ts (maxDelegationDepth) + hierarchical.ts (trackDelegation, delegation cap per execution)",
        scopeTr: "Teknik kapasite tavanı; kullanıcı deneyimindeki pratik çeşitlilik iddiası değil.",
        scopeEn: "A technical capacity ceiling; not a claim about the practical variety a user experiences.",
        owner: "braavolabs",
        verifiedAt: "2026-12-30",
        expiresAt: "2027-02-28",
      },
    ],
    privacyUrl: "/privacy/braavolabs",
    supportUrl: "/support",
    deleteAccountUrl: "https://www.braavolabs.com/legal/account-deletion",
    deleteAccountSource: "https://braavolabs.com/legal/account-deletion (readback 2026-12-22, YL-012 read 11:52-12:02: 308 to https://www.braavolabs.com/legal/account-deletion, 200, English, right page; status code, final address and language only; earlier public HTTP readback on 2026-12-04T00:03:37Z (Europe/Istanbul date 2026-12-04): redirected to https://www.braavolabs.com/legal/account-deletion with 200; status code and final address only, page content not read)",
    // Same readback and the same 60-day window as the web surface above; after 2027-02-20 the link is not shown.
    deleteAccountVerifiedAt: "2026-12-22",
    deleteAccountExpiresAt: "2027-02-20",
    updatedAt: "2026-12-30",
  },
  {
    slug: "lifeos",
    name: "LifeOS",
    lifecycle: "live",
    surfaces: [
      {
        kind: "ios",
        url: "https://apps.apple.com/app/id6771527233",
        status: "live",
        source: "https://itunes.apple.com/lookup?id=6771527233&country=us (YL-012 read 2026-12-22 11:52-12:02: public Apple lookup finds the app in TR, US and DE, live version 1.6.1; the full country list was not read; earlier US and TR public Apple lookup on 2026-11-18: resultCount=1, LifeOS: Personal Life Tracker 1.6.1 (released 2026-11-15), Free, minimum iOS 16.0; store page https://apps.apple.com/app/id6771527233 returned 200; listing availability only)",
        verifiedAt: "2026-12-22",
        expiresAt: "2027-02-20",
      },
      {
        kind: "android",
        url: "",
        status: "coming-soon",
        source: "https://play.google.com/store/apps/details?id=com.mustafakaankocak.lifeos&hl=tr (public readback on 2026-11-18: HTTP 404, no public Play listing; consistent with coming-soon) + ventures/yulalab-com/site/src/data/projects/lifeos.ts links array code comment (Play link hidden until production track is live)",
        verifiedAt: "2026-11-18",
        expiresAt: "2027-01-17",
      },
    ],
    primaryCta: { labelTr: "LifeOS'u incele", labelEn: "Explore LifeOS", url: "/projects/lifeos" },
    screenshots: [],
    claims: [
      {
        id: "lifeos-on-device-encryption",
        subjectTr: "Konu: cihazdaki veritabanının şifrelenmesi",
        subjectEn: "Subject: encryption of the on-device database",
        claimState: "source_verified",
        verificationMethod: "source_review",
        buildOrCommit: "lifeos/app@faf7c0d7b6de (v1.6.1-30 etiketi, 2026-12-30)",
        publishableAsPresentTense: true,
        figures: ["AES-256"],
        statementTr: "Cihaz-üstü veritabanı AES-256 ile şifrelenir (256-bit anahtar, güvenli rastgele üretim); bulut senkronu bu sürümde kapalı.",
        statementEn: "The on-device database is encrypted with AES-256 (256-bit key, cryptographically secure generation); cloud sync is turned off in this release.",
        evidenceKind: "source-code-verified",
        source: "ventures/lifeos/app/lib/core/database/encryption_key_manager.dart + db_factory.dart + core/services/sync_enabled_provider.dart",
        scopeTr: "Şifreleme mekanizması ve anahtar üretimi; 'SQLCipher' adı artık o kütüphanenin kendisi değil, sqlite3mc'nin SQLCipher-uyumlu modu (PRAGMA cipher='sqlcipher') — işlevsel olarak aynı, isimlendirme tarihsel.",
        scopeEn: "The encryption mechanism and key generation; the name 'SQLCipher' no longer refers to that literal library but to sqlite3mc's SQLCipher-compatible mode (PRAGMA cipher='sqlcipher') — functionally the same, the naming is historical.",
        owner: "lifeos",
        verifiedAt: "2026-12-30",
        expiresAt: "2027-02-28",
      },
    ],
    privacyUrl: "/privacy/lifeos",
    supportUrl: "/support",
    deleteAccountUrl: "/delete-account/lifeos",
    deleteAccountSource: "src/app/[locale]/delete-account/lifeos/page.tsx (own-site route in this repository)",
    updatedAt: "2026-12-30",
  },
  {
    slug: "gravita",
    name: "Gravita",
    lifecycle: "research",
    surfaces: [],
    primaryCta: { labelTr: "Gravita'yı incele", labelEn: "Explore Gravita", url: "/projects/gravita" },
    screenshots: [],
    claims: [],
    privacyUrl: "/privacy/motion",
    supportUrl: "/support",
    updatedAt: "2026-08-19",
  },
  {
    slug: "lissom",
    name: "Lissom",
    lifecycle: "research",
    surfaces: [],
    primaryCta: { labelTr: "Lissom'ı incele", labelEn: "Explore Lissom", url: "/projects/lissom" },
    screenshots: [],
    claims: [],
    privacyUrl: "/privacy/motion",
    supportUrl: "/support",
    updatedAt: "2026-08-19",
  },
  {
    slug: "jablab",
    name: "JabLab",
    lifecycle: "research",
    surfaces: [],
    primaryCta: { labelTr: "JabLab'ı incele", labelEn: "Explore JabLab", url: "/projects/jablab" },
    screenshots: [],
    claims: [],
    privacyUrl: "/privacy/motion",
    supportUrl: "/support",
    updatedAt: "2026-08-19",
  },
  {
    slug: "ostinato",
    name: "Ostinato",
    lifecycle: "live",
    surfaces: [
      {
        kind: "ios",
        url: "https://apps.apple.com/app/id6794717868",
        status: "live",
        source: "https://itunes.apple.com/lookup?id=6794717868&country=tr (YL-012 read 2026-12-22 11:52-12:02: public Apple lookup finds the app in TR, US and DE, live version 1.0.2; the full country list was not read; earlier public Apple lookup on 2026-12-01: resultCount=1, Ostinato: Music Practice 1.0.2 (current version released 2026-11-24), Free, minimum iOS 15.0; listing availability only; no Google Play listing exists)",
        verifiedAt: "2026-12-22",
        expiresAt: "2027-02-20",
      },
    ],
    primaryCta: { labelTr: "Ostinato'yu incele", labelEn: "Explore Ostinato", url: "/projects/ostinato" },
    screenshots: [],
    claims: [],
    privacyUrl: "/privacy/motion",
    supportUrl: "/support",
    // The shared Motion deletion page names Ostinato in its own description (WEB-072).
    deleteAccountUrl: "/delete-account/motion",
    deleteAccountSource: "src/app/[locale]/delete-account/motion/page.tsx (own-site route; its description names Ostinato among the apps sharing the Motion account)",
    updatedAt: "2026-12-22",
  },
  {
    slug: "choreia",
    name: "Choreia",
    lifecycle: "research",
    surfaces: [],
    primaryCta: { labelTr: "Choreia'yı incele", labelEn: "Explore Choreia", url: "/projects/choreia" },
    screenshots: [],
    claims: [],
    privacyUrl: "/privacy/motion",
    supportUrl: "/support",
    updatedAt: "2026-08-19",
  },
];

// YL-022a — Apple store address fields, per language, as read on 2026-12-22. Only addresses a visitor can see anyway: public yulalab.com paths and the
// public Braavolabs addresses. Paths without a host are on https://yulalab.com. The full country list was
// not read; the lookup found each app in TR, US and DE. Fields are per language, not per country. The
// language keys are the site's path names (ar, es-419, pt-BR, zh-Hans), except LifeOS, which uses the store's
// own codes (tr, en-US). That Braavolabs and Ostinato list exactly the site's 14 languages is taken from the
// read's "14" and its path names, not from a list of store codes.
// Google Play: the store-listing fields were read on 2026-12-22 (one value per app, no country variants seen).
// Only addresses of web pages are recorded; a contact mail is `notRecorded` (a mail address is not a page). No
// version and no country: there is no public Google Play listing. Never filled from Apple.
// An empty field was read and is empty. Dates only move with a new read of the same fields. A store that was
// not read carries no date at all.
const APPLE_READ =
  "Apple store address fields and live version read on 2026-12-22 (public Apple lookup in TR, US and DE); full country list not read";
const APPLE_VERIFIED_AT = "2026-12-22";
const APPLE_EXPIRES_AT = "2027-02-20";

const set = (url: string): StoreAddressValue => ({ state: "set", url });
const empty: StoreAddressValue = { state: "empty" };
const notRecorded: StoreAddressValue = { state: "notRecorded" };
const PLAY_READ = "Google Play store address fields read on 2026-12-22: one value per app, no country variants seen; page addresses only, a contact mail is not recorded here; no version and no country read";
const fields = (
  privacyPolicy: StoreAddressValue,
  privacyChoices: StoreAddressValue,
  support: StoreAddressValue,
  marketing: StoreAddressValue,
): Record<StoreAddressField, StoreAddressValue> => ({ privacyPolicy, privacyChoices, support, marketing });

const SITE_LANGUAGES = ["tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"] as const;
const perLanguage = (build: (lang: (typeof SITE_LANGUAGES)[number]) => Record<StoreAddressField, StoreAddressValue>) =>
  Object.fromEntries(SITE_LANGUAGES.map((lang) => [lang, build(lang)]));

export const storeAddressReads: StoreAddressRead[] = [
  {
    product: "lifeos",
    store: "apple",
    liveVersion: "1.6.1",
    countriesRead: ["tr", "us", "de"],
    languages: {
      tr: fields(set("/privacy/lifeos"), set("/delete-account/lifeos"), set("/support"), set("/projects/lifeos")),
      "en-US": fields(set("/en/privacy/lifeos"), set("/en/delete-account/lifeos"), set("/en/support"), set("/projects/lifeos")),
    },
    source: APPLE_READ,
    verifiedAt: APPLE_VERIFIED_AT,
    expiresAt: APPLE_EXPIRES_AT,
  },
  {
    product: "lifeos",
    store: "google-play",
    liveVersion: null,
    countriesRead: [],
    languages: {
      default: fields(set("/privacy/lifeos"), set("/delete-account/lifeos"), notRecorded, set("/projects/lifeos")),
    },
    source: PLAY_READ,
    verifiedAt: "2026-12-22",
    expiresAt: "2027-02-20",
  },
  {
    product: "braavolabs",
    store: "apple",
    liveVersion: "1.2.0",
    countriesRead: ["tr", "us", "de"],
    languages: perLanguage((lang) =>
      fields(
        set(lang === "tr" ? "/privacy/braavolabs" : "/en/privacy/braavolabs"),
        set("https://braavolabs.com/legal/account-deletion"),
        set("https://braavolabs.com/support"),
        set("https://braavolabs.com"),
      ),
    ),
    source: `${APPLE_READ}; the read noted the Braavolabs addresses by host and path, https is the scheme of the readback`,
    verifiedAt: APPLE_VERIFIED_AT,
    expiresAt: APPLE_EXPIRES_AT,
  },
  {
    product: "braavolabs",
    store: "google-play",
    liveVersion: null,
    countriesRead: [],
    languages: {
      default: fields(set("https://braavolabs.com/privacy"), set("https://braavolabs.com/legal/account-deletion"), notRecorded, set("https://braavolabs.com")),
    },
    source: PLAY_READ,
    verifiedAt: "2026-12-22",
    expiresAt: "2027-02-20",
  },
  {
    product: "ostinato",
    store: "apple",
    liveVersion: "1.0.2",
    countriesRead: ["tr", "us", "de"],
    // Privacy choices and marketing are empty in all 14 languages. Support: tr /tr/support, the other 13 /en/support.
    languages: perLanguage((lang) =>
      fields(set(`/${lang}/privacy/motion`), empty, set(lang === "tr" ? "/tr/support" : "/en/support"), empty),
    ),
    source: APPLE_READ,
    verifiedAt: APPLE_VERIFIED_AT,
    expiresAt: APPLE_EXPIRES_AT,
  },
  {
    product: "ostinato",
    store: "google-play",
    liveVersion: null,
    countriesRead: [],
    languages: {
      default: fields(set("/en/privacy/motion"), set("/en/delete-account/motion"), notRecorded, set("/")),
    },
    source: PLAY_READ,
    verifiedAt: "2026-12-22",
    expiresAt: "2027-02-20",
  },
];
