import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord } from "./from-record";

export const choreia: ProjectConfig = {
  slug: "choreia",
  name: nameFromRecord("choreia"),
  monogram: "CH",
  kind: ["mobile"],
  status: statusFromRecord("choreia"),
  category: {
    tr: "Solo Dans Pratiği",
    en: "Solo Dance Practice",
  },
  tagline: {
    tr: "Tek başına dans çalıştığın uygulama. Araştırmada.",
    en: "The app where you practice dance on your own. In research.",
  },
  description: {
    tr: "Choreia araştırma aşamasında. Fikir: ilk adımdan başlayan solo dans pratiği. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "Choreia is in research. The idea: solo dance practice, from the first step. It is not available and has no release date.",
  },
  short: {
    tr: "Choreia araştırma aşamasında. Fikir: ilk adımdan başlayan solo dans pratiği. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "Choreia is in research. The idea: solo dance practice, from the first step. It is not available and has no release date.",
  },
  brand: {
    primary: "#FF3DA6",
    secondary: "#7B5CFA",
    accent: "#4DE8FF",
    background: "#0A0710",
    foreground: "#F5EEF8",
    gradient: "linear-gradient(135deg, #FF3DA6 0%, #7B5CFA 55%, #4DE8FF 100%)",
    glow: "0 0 70px -10px rgba(255,61,166,0.4)",
    fontDisplay: "Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "stage-and-pulse",
  },
  visuals: {
    logo: "/projects/choreia/icon.png",
    icon: "/projects/choreia/icon.png",
    screenshots: [],
  },
  // Research product: no feature list, no lesson counts, no store, trial or price.
  features: [],
  stats: [],
  vision: {
    tr: "Dans pratiğini kendi odanda, kendi hızında sürdürebilmek.",
    en: "Dance practice you can keep up in your own room, at your own pace.",
  },
  mission: {
    tr: "Dans pratiğini anlaşılır kurs adımları ve dürüst ilerleme kayıtlarıyla desteklemek.",
    en: "Support dance practice with clear course steps and honest progress records.",
  },
  order: 8,
  links: [],
};
