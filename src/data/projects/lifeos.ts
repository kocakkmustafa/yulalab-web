import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord, storeLinkFromRecord } from "./from-record";

export const lifeos: ProjectConfig = {
  slug: "lifeos",
  name: nameFromRecord("lifeos"),
  monogram: "L",
  kind: ["mobile"],
  status: statusFromRecord("lifeos"),
  category: {
    tr: "Kişisel Yaşam İşletim Sistemi",
    en: "Personal Life Operating System",
  },
  tagline: {
    tr: "Hayatını not etmenin kolay yolu: konuşur gibi anlat, sen onayla, LifeOS kaydetsin.",
    en: "The easy way to note your life down: tell it the way you'd talk, you confirm, and LifeOS saves it.",
  },
  description: {
    tr: "Hayatını not etmenin kolay yolu: konuşur gibi anlat, sen onayla, LifeOS kaydetsin. Kayıtlar cihazında kalır ve hesap gerekmez. Bazı özellikler App Store aboneliği gerektirir.",
    en: "The easy way to note your life down: tell it the way you'd talk, you confirm, and LifeOS saves it. Records stay on your device and no account is needed. Some features need an App Store subscription.",
  },
  short: {
    tr: "Hayatını not etmenin kolay yolu: konuşur gibi anlat, sen onayla, LifeOS kaydetsin.",
    en: "The easy way to note your life down: tell it the way you'd talk, you confirm, and LifeOS saves it.",
  },
  brand: {
    primary: "#76558F",
    primaryOnDark: "#9880AB",
    secondary: "#E9B3FF",
    accent: "#FFB3B5",
    background: "#000000",
    foreground: "#FFFFFF",
    gradient: "linear-gradient(135deg, #76558F 0%, #E9B3FF 60%, #FFB3B5 100%)",
    glow: "0 0 80px -10px rgba(118,85,143,0.45)",
    fontDisplay: "Manrope, Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "night-pulse",
  },
  visuals: {
    logo: "/projects/lifeos/icon.png",
    icon: "/projects/lifeos/icon.png",
    screenshots: [],
  },
  features: [
    {
      title: { tr: "Beş alan, tek panel", en: "Five areas, one panel" },
      description: {
        tr: "Sağlık, finans, varlıklar, eğitim ve yaşam.",
        en: "Health, finance, assets, education and life.",
      },
      icon: "LayoutDashboard",
    },
    {
      title: { tr: "Çevrimdışı öncelikli", en: "Offline-first" },
      description: {
        tr: "Temel kayıtlar yerel çalışır; hesap gerekmez ve bu sürümde bulut senkronu sunulmaz.",
        en: "Core records work locally; no account is needed and cloud sync is not offered in this version.",
      },
      icon: "Lock",
    },
    {
      title: { tr: "Sağlık verisi, yalnız okuma", en: "Health data, read-only" },
      description: {
        tr: "İzin verirsen adım, kalp atışı, uyku, egzersiz, kilo ve kan oksijeni Apple Health veya Health Connect'ten okunur ve cihazda işlenir; sunucuya gönderilmez.",
        en: "With your permission, steps, heart rate, sleep, workouts, weight and blood oxygen are read from Apple Health or Health Connect and processed on the device; they are not sent to a server.",
      },
      icon: "ShieldCheck",
    },
    {
      title: { tr: "Sıfır reklam", en: "Zero ads" },
      description: {
        tr: "Reklam ve reklam takibi yok.",
        en: "No ads and no ad tracking.",
      },
      icon: "Sparkles",
    },
  ],
  stats: [
    { value: "5", label: { tr: "Hayat alanı", en: "Life areas" } },
    {
      value: "AES-256",
      label: { tr: "Cihaz üstü şifreleme", en: "On-device encryption" },
      claimId: "lifeos-on-device-encryption",
    },
    { value: "0", label: { tr: "Reklam", en: "Ads" } },
  ],
  vision: {
    tr: "Bir insanın hayatının kalitesini, kendi veri tercihlerini koruyarak, ölçebileceği ve geliştirebileceği bir özel OS.",
    en: "A private OS where a person can measure and improve life quality while controlling how their data is used.",
  },
  mission: {
    tr: "Veriyi sahibine geri vermek; gizliliği bir özellik değil, başlangıç koşulu yapmak; sade ve bilimsel araçlarla insana dürüst aynayı tutmak.",
    en: "Give data back to its owner; make privacy a starting condition, not a feature; hold up an honest, scientific mirror with calm tools.",
  },
  order: 3,
  // The CTA copy says "Open in the App Store"; this is what makes it true.
  primaryCtaKind: "appstore" as const,
  links: [
    // iOS live on the App Store (verified 2026-07-10). Android still in closed
    // testing → Play link stays hidden until the production track goes live.
    storeLinkFromRecord("lifeos", "appstore"),
    // The legal microsite is not a dedicated product website; keep this
    // hidden until a LifeOS website has a verified live URL.
    { kind: "web", href: null },
    storeLinkFromRecord("lifeos", "playstore"),
    { kind: "x", href: null },
    { kind: "instagram", href: null },
  ],
  contactEmail: "support@yulalab.com",
};
