import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord } from "./from-record";

export const gravita: ProjectConfig = {
  slug: "gravita",
  name: nameFromRecord("gravita"),
  monogram: "G",
  kind: ["mobile"],
  status: statusFromRecord("gravita"),
  category: {
    tr: "Kalistenik ve Kuvvet Pratiği",
    en: "Calisthenics & Strength Practice",
  },
  tagline: {
    tr: "Vücut ağırlığınla kuvvet ve beceri kazandığın uygulama. Araştırmada.",
    en: "The app where you build strength and skill with your own bodyweight. In research.",
  },
  description: {
    tr: "Gravita araştırma aşamasında. Fikir: kendi vücut ağırlığınla adım adım kuvvet ve beceri pratiği. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "Gravita is in research. The idea: step-by-step strength and skill practice with your own bodyweight. It is not available and has no release date.",
  },
  short: {
    tr: "Gravita araştırma aşamasında. Fikir: kendi vücut ağırlığınla adım adım kuvvet ve beceri pratiği. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "Gravita is in research. The idea: step-by-step strength and skill practice with your own bodyweight. It is not available and has no release date.",
  },
  brand: {
    primary: "#FF6A45",
    secondary: "#FFB199",
    accent: "#FFD166",
    background: "#0B0805",
    foreground: "#F5EFE8",
    gradient: "linear-gradient(135deg, #FF6A45 0%, #FFB199 55%, #FFD166 100%)",
    glow: "0 0 70px -10px rgba(255,106,69,0.4)",
    fontDisplay: "Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "forge-and-form",
  },
  visuals: {
    logo: "/projects/gravita/icon.png",
    icon: "/projects/gravita/icon.png",
    screenshots: [],
  },
  // Research product: no feature list, no lesson counts, no store, trial or price.
  features: [],
  stats: [],
  vision: {
    tr: "Kuvvet ve beceri pratiğini herkesin kendi temposunda, anlaşılır adımlarla kurabilmesi.",
    en: "Strength and skill practice that anyone can build at their own pace, in clear steps.",
  },
  mission: {
    tr: "Vücut becerisi pratiğini anlaşılır kurs adımları ve dürüst ilerleme kayıtlarıyla desteklemek.",
    en: "Support bodyweight-skills practice with clear course steps and honest progress records.",
  },
  order: 4,
  links: [],
};
