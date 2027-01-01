import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord } from "./from-record";

export const lissom: ProjectConfig = {
  slug: "lissom",
  name: nameFromRecord("lissom"),
  monogram: "LS",
  kind: ["mobile"],
  status: statusFromRecord("lissom"),
  category: {
    tr: "Yoga ve Mobilite",
    en: "Yoga & Mobility",
  },
  tagline: {
    tr: "Yoga ve hareketliliği kendi temponda çalıştığın uygulama. Araştırmada.",
    en: "The app where you practise yoga and mobility at your own pace. In research.",
  },
  description: {
    tr: "Lissom araştırma aşamasında. Fikir: kendi temponda yoga ve mobilite pratiği. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "Lissom is in research. The idea: yoga and mobility practice at your own pace. It is not available and has no release date.",
  },
  short: {
    tr: "Lissom araştırma aşamasında. Fikir: kendi temponda yoga ve mobilite pratiği. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "Lissom is in research. The idea: yoga and mobility practice at your own pace. It is not available and has no release date.",
  },
  brand: {
    primary: "#6EE7C8",
    secondary: "#B9A6FF",
    accent: "#FFD1E8",
    background: "#070A0C",
    foreground: "#EDF3F1",
    gradient: "linear-gradient(135deg, #6EE7C8 0%, #B9A6FF 55%, #FFD1E8 100%)",
    glow: "0 0 70px -10px rgba(110,231,200,0.4)",
    fontDisplay: "Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "silk-and-breath",
  },
  visuals: {
    logo: "/projects/lissom/icon.png",
    icon: "/projects/lissom/icon.png",
    screenshots: [],
  },
  // Research product: no feature list, no lesson counts, no store, trial or price.
  features: [],
  stats: [],
  vision: {
    tr: "Esnekliği ve hareketliliği kısa, düzenli pratiklerle sürdürülebilir bir alışkanlığa çevirmek.",
    en: "Turn flexibility and mobility into a sustainable habit through short, regular practice.",
  },
  mission: {
    tr: "Yoga pratiğini anlaşılır dersler ve sürdürülebilir çalışma alışkanlıklarıyla desteklemek.",
    en: "Support yoga practice with clear lessons and sustainable practice habits.",
  },
  order: 5,
  links: [],
};
