import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord } from "./from-record";

export const jablab: ProjectConfig = {
  slug: "jablab",
  name: nameFromRecord("jablab"),
  monogram: "JL",
  kind: ["mobile"],
  status: statusFromRecord("jablab"),
  category: {
    tr: "Solo Dövüş Sanatları Pratiği",
    en: "Solo Martial Arts Practice",
  },
  tagline: {
    tr: "Boks ve dövüş sanatlarını temassız, tek başına çalıştığın uygulama. Araştırmada.",
    en: "The app where you practise boxing and martial arts on your own, without contact. In research.",
  },
  description: {
    tr: "JabLab araştırma aşamasında. Fikir: boks ve diğer dövüş sanatlarında temassız solo pratik. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "JabLab is in research. The idea: non-contact solo practice in boxing and other martial arts. It is not available and has no release date.",
  },
  short: {
    tr: "JabLab araştırma aşamasında. Fikir: boks ve diğer dövüş sanatlarında temassız solo pratik. Henüz kullanılamıyor ve yayın tarihi yok.",
    en: "JabLab is in research. The idea: non-contact solo practice in boxing and other martial arts. It is not available and has no release date.",
  },
  brand: {
    primary: "#FF3B3B",
    secondary: "#FF8A3B",
    accent: "#E8E8EC",
    background: "#0A0A0B",
    foreground: "#F2F0EE",
    gradient: "linear-gradient(135deg, #FF3B3B 0%, #FF8A3B 55%, #E8E8EC 100%)",
    glow: "0 0 70px -10px rgba(255,59,59,0.4)",
    fontDisplay: "Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "canvas-and-grit",
  },
  visuals: {
    logo: "/projects/jablab/icon.png",
    icon: "/projects/jablab/icon.png",
    screenshots: [],
  },
  // Research product: no feature list, no lesson counts, no store, trial or price.
  features: [],
  stats: [],
  vision: {
    tr: "Antrenman arkadaşı veya salon olmadan da düzenli sürdürülebilen bir solo pratik.",
    en: "Solo practice you can keep up regularly, without a training partner or a gym.",
  },
  mission: {
    tr: "Solo boks pratiğini anlaşılır dersler ve dürüst ilerleme kayıtlarıyla desteklemek.",
    en: "Support solo boxing practice with clear lessons and honest progress records.",
  },
  order: 6,
  links: [],
};
