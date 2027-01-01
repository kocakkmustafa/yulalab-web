import type { ProjectConfig } from "@/lib/types";
import { nameFromRecord, statusFromRecord, storeLinkFromRecord } from "./from-record";

export const ostinato: ProjectConfig = {
  slug: "ostinato",
  name: nameFromRecord("ostinato"),
  monogram: "O",
  kind: ["mobile"],
  status: statusFromRecord("ostinato"),
  category: {
    tr: "Enstrüman Pratik Koçu",
    en: "Instrument & Music Practice Coach",
  },
  tagline: {
    tr: "Seni dinleyen gitar ve kulak eğitimi uygulaması.",
    en: "A guitar and ear-training app that listens to you.",
  },
  description: {
    tr: "Seni dinleyen gitar ve kulak eğitimi uygulaması. Ostinato gitarı ilk sesten itibaren ölçülü pratikle öğretir; kulağını alıştırmalar ve alkışla eğitir. Gitar kursu dört seviyede {gtrLessons} dersle, kulak eğitimi iki seviyede {earLessons} dersle gelir; toplam {totalLessons} ders. Kulak eğitiminde ekran alıştırmaları, klikle alkış ve bölüm bölüm testler var; şarkı söyleme ölçülmez, onu kendin kontrol edersin. Her nota için doğru, farklı nota ya da duyamadım diye geri bildirim verir; akort aleti, metronom ve kurulum sihirbazı uygulamanın içindedir. Gitarın ilk seviyesi (39 ders) ve kulak eğitiminin ilk seviyesi (24 ders) ücretsizdir ve hesap gerektirmez; sonraki dersler Ostinato üyeliğiyle App Store üzerinden açılır. Uygulamanın kendi metni mikrofon sesinin cihazında işlendiğini ve yüklenmediğini söyler.",
    en: "A guitar and ear-training app that listens to you. Ostinato teaches guitar from the first sound through measured practice, and trains your ear with drills and clapping. The guitar course comes with {gtrLessons} lessons across four levels, and ear training with {earLessons} lessons across two levels, {totalLessons} lessons in total. Ear training uses on-screen drills, clapping with the click and part-by-part tests; singing is not measured, so you check it yourself. It gives feedback on every note as correct, a different note or couldn't hear, with a tuner, metronome and setup wizard inside the app. Guitar level 1 (39 lessons) and ear training level 1 (24 lessons) are free and need no account; later lessons open with an Ostinato membership through the App Store. The app's own text says microphone audio is processed on your device and is not uploaded.",
  },
  short: {
    tr: "Seni dinleyen gitar ve kulak eğitimi uygulaması. Gitar {gtrLessons} dersle, kulak eğitimi {earLessons} dersle gelir; toplam {totalLessons} ders. Gitarın ilk seviyesi (39 ders) ve kulak eğitiminin ilk seviyesi (24 ders) ücretsiz ve hesapsız; gerisi Ostinato üyeliğiyle App Store üzerinden açılır.",
    en: "A guitar and ear-training app that listens to you. Guitar comes with {gtrLessons} lessons and ear training with {earLessons}, {totalLessons} lessons in total. Guitar level 1 (39 lessons) and ear training level 1 (24 lessons) are free, with no account. The rest opens with an Ostinato membership through the App Store.",
  },
  brand: {
    primary: "#5F4CA0",
    primaryOnDark: "#8F82BD",
    secondary: "#8B5E3C",
    accent: "#E8C87A",
    background: "#0C0906",
    foreground: "#F1E9DC",
    gradient: "linear-gradient(135deg, #5F4CA0 0%, #E8C87A 55%, #8B5E3C 100%)",
    glow: "0 0 70px -10px rgba(95,76,160,0.4)",
    fontDisplay: "Inter, sans-serif",
    fontBody: "Inter, sans-serif",
    fontMono: '"JetBrains Mono", ui-monospace, monospace',
    mood: "wood-and-resonance",
  },
  visuals: {
    logo: "/projects/ostinato/icon.png",
    icon: "/projects/ostinato/icon.png",
    screenshots: [],
  },
  features: [
    {
      title: { tr: "Kurslar", en: "Courses" },
      description: {
        tr: "Gitar kursu dört seviyede {gtrLessons} dersle, kulak eğitimi iki seviyede {earLessons} dersle gelir.",
        en: "The guitar course comes with {gtrLessons} lessons across four levels, and ear training with {earLessons} lessons across two levels.",
      },
      icon: "Sparkles",
    },
    {
      title: { tr: "Ücretsiz kısım", en: "Free part" },
      description: {
        tr: "Gitarın ilk seviyesi (39 ders) ve kulak eğitiminin ilk seviyesi (24 ders) ücretsizdir. Ücretsiz dersler hesap, kamera veya mikrofon olmadan çalışır; ilerleme kayıtların her zaman görünür kalır.",
        en: "Guitar level 1 (39 lessons) and ear training level 1 (24 lessons) are free. Free lessons work without an account, camera or microphone; your progress records always stay visible.",
      },
      icon: "Eye",
    },
    {
      title: { tr: "Abonelik", en: "Subscription" },
      description: {
        tr: "Uygulama üyeliği bu uygulamadaki ücretli dersleri açar. Kamera koçluğu ve henüz yayımlanmamış dersler dahil değildir. Uygun yeni aboneler 14 günlük ücretsiz denemeyle başlar; fiyat ülkeye göre değişir ve App Store'da gösterilir. İptal mağaza hesabından yapılır.",
        en: "An app membership opens the paid lessons in this app. Camera coaching and lessons not yet released are not included. Eligible new subscribers start with a 14-day free trial; the price varies by country and is shown in the App Store. Cancel in your store account.",
      },
      icon: "BadgeCheck",
    },
    {
      title: { tr: "Kamera kapalı, mikrofon isteğe bağlı", en: "Camera off, microphone optional" },
      description: {
        tr: "Canlı kamera pratiği bu sürümde kapalıdır. Gitar kursunda istersen tek nota gözlemi için mikrofonu başlatırsın; gözlem doğruluk puanı vermez. Uygulamanın kendi metni sesin cihazında işlendiğini ve yüklenmediğini söyler. Kendi kaydını dinleme isteğe bağlıdır ve varsayılan olarak kapalıdır: açarsan cihazında geçici bir ses dosyası (WAV) tutulur ve uygulamanın kendi metni bu dosyanın yüklenmediğini söyler; dosya sonraki tur başlayınca, tur başarısız olur ya da terk edilirse ve dersten çıkınca silinir.",
        en: "Live camera practice is off in this release. In the guitar course you can choose to start the microphone to observe a single note; the observation gives no correctness score. The app's own text says audio is processed on your device and is not uploaded. Listening to your own recording is optional and off by default: if you turn it on, a temporary audio file (WAV) is kept on your device, and the app's own text says it is not uploaded; it is deleted when you start the next run, when a run fails or is abandoned, and when you leave the lesson.",
      },
      icon: "Lock",
    },
  ],
  // Lesson counts are stated in the copy; a stat card would need a registry claim.
  stats: [],
  vision: {
    tr: "Enstrüman pratiğinin, öğretmen olmadan geçen saatlerini de değerli kılmak.",
    en: "Make the hours you practise without a teacher count too.",
  },
  mission: {
    tr: "Gitar pratiğini anlaşılır dersler ve dürüst ilerleme kayıtlarıyla bilinçli bir alışkanlığa çevirmek.",
    en: "Turn guitar practice into a deliberate habit with clear lessons and honest progress records.",
  },
  order: 7,
  // The CTA copy says "Open in the App Store"; this is what makes it true.
  primaryCtaKind: "appstore" as const,
  links: [
    // iOS 1.0.2 on sale (public Apple lookup 2026-12-01). No Android listing
    // exists yet → the Play link stays hidden until one is live.
    storeLinkFromRecord("ostinato", "appstore"),
    storeLinkFromRecord("ostinato", "playstore"),
  ],
};
