import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord, storeLinkFromRecord } from "./from-record";

export const braavolabs: ProjectConfig = {
  slug: "braavolabs",
  name: nameFromRecord("braavolabs"),
  monogram: "B",
  kind: ["platform", "web", "mobile"],
  status: statusFromRecord("braavolabs"),
  category: {
    tr: "Kendi AI Şirketin",
    en: "Your Own AI Company",
  },
  tagline: {
    tr: "Ajanlarını kurup yönettiğin yer: web'de, iPhone'da ve Mac'in komut satırında.",
    en: "The place where you set up and run your agents: on the web, on iPhone and on the Mac command line.",
  },
  description: {
    tr: "Ajanlarını kurup yönettiğin yer: web'de, iPhone'da ve Mac'in komut satırında.",
    en: "The place where you set up and run your agents: on the web, on iPhone and on the Mac command line.",
  },
  short: {
    tr: "Ajanlarını kurup yönettiğin yer: web'de, iPhone'da ve Mac'in komut satırında.",
    en: "The place where you set up and run your agents: on the web, on iPhone and on the Mac command line.",
  },
  brand: {
    primary: "#00D1FF",
    secondary: "#4060FF",
    accent: "#6D11AD",
    background: "#050810",
    foreground: "#E1E2EB",
    gradient: "linear-gradient(135deg, #00D1FF 0%, #4060FF 50%, #6D11AD 100%)",
    glow: "0 0 80px -10px rgba(64,96,255,0.55)",
    fontDisplay: '"Space Grotesk", Inter, sans-serif',
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "linear-superhuman-vercel",
  },
  visuals: {
    logo: "/projects/braavolabs/logo.png",
    icon: "/projects/braavolabs/icon.png",
    ogImage: "/projects/braavolabs/og.png",
    // Y2 captures dropped from the site 2026-11-18 (founder decision). The two PNGs stay on
    // disk, unreferenced, because the publication-source gate cannot express a deletion.
    screenshots: [],
  },
  features: [
    {
      title: { tr: "Primitif katmanı", en: "Primitive layer" },
      description: {
        tr: "Edinim, satış, teslimat, içerik, operasyon, finans, analitik, bellek ve yönetişim: 9 yeniden kullanılabilir primitif.",
        en: "Acquisition, sales, delivery, content, operations, finance, analytics, memory and governance: 9 reusable primitives.",
      },
      icon: "LayoutGrid",
    },
    {
      title: { tr: "Çoklu sağlayıcı", en: "Multi-provider" },
      description: {
        tr: "Sağlayıcını sen seç: kendi anahtarınla 10 seçenek, kendi bilgisayarındaki model de dahil.",
        en: "Choose your provider: 10 options with your own key, including a model on your own computer.",
      },
      icon: "KeyRound",
    },
    {
      title: { tr: "Şeffaf maliyet", en: "Transparent cost" },
      description: {
        tr: "Her ajan, her token, her saniye — kim ne harcadı, hangi karar için harcadı, açık panelde.",
        en: "Every agent, every token, every second — who spent what for which decision, in plain view.",
      },
      icon: "FileSearch",
    },
    {
      title: { tr: "İnsan onayı", en: "Human approval" },
      description: {
        tr: "Ajanın onay istediğinde son söz senin.",
        en: "When your agent asks for approval, you have the last word.",
      },
      icon: "ShieldCheck",
    },
    {
      title: { tr: "Politika motoru", en: "Policy engine" },
      description: {
        tr: "Roller ve izinler.",
        en: "Roles and permissions.",
      },
      icon: "Network",
    },
    {
      title: { tr: "14 dil", en: "14 languages" },
      description: {
        tr: "Braavolabs mobil uygulaması 14 dilde kullanılabilir.",
        en: "The Braavolabs mobile app is available in 14 languages.",
      },
      icon: "Globe",
    },
  ],
  stats: [
    {
      value: "9",
      label: { tr: "Primitif", en: "Primitives" },
      claimId: "braavolabs-primitive-count",
    },
    {
      value: "10",
      label: { tr: "LLM Sağlayıcı", en: "LLM Providers" },
      claimId: "braavolabs-provider-count",
    },
    { value: "14", label: { tr: "Dil (mobil uygulama)", en: "Languages (mobile app)" } },
  ],
  vision: {
    tr: "Her küçük ekibin, kendi otonom dijital iş gücünü dakikalar içinde kurabildiği bir dünya.",
    en: "A world where every small team can stand up their own autonomous digital workforce in minutes.",
  },
  mission: {
    tr: "Ajan tabanlı sistemleri pazarlama jargonundan çıkarıp, gerçekten kullanışlı, ölçülebilir, denetlenebilir bir mühendislik disiplinine çevirmek.",
    en: "Move agent-based systems out of marketing jargon and into a useful, measurable, auditable engineering discipline.",
  },
  order: 1,
  links: [
    { kind: "web", href: "https://braavolabs.com" },
    storeLinkFromRecord("braavolabs", "appstore"),
    { kind: "x", href: "https://x.com/braavolabs" },
    { kind: "linkedin", href: "https://www.linkedin.com/company/braavolabs" },
  ],
  contactEmail: "support@yulalab.com",
};
