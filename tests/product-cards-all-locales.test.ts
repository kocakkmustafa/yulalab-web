import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Scene3Products } from "@/components/landing/Scene3Products";
import { FLAGSHIP_SLUGS } from "@/components/landing/scene3-products";
import { localized } from "@/lib/localized";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { CLOSED_TEST_HREF, firstPublicLink, isComingSoon, isResearch, storeLinksOf } from "@/lib/store-slots";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { STATUS_PILL_KEY } from "@/lib/status-pill-key";

// YL-024b audit as a test: for every product and all 14 languages the status
// shown, the button target and the product text must agree with the registry
// (the single source) and with each other. The expectation table is written by
// hand on purpose (registry as of 2026-12-22): live x2, beta x1, research x4.
const EXPECTED = {
  braavolabs: { lifecycle: "beta", pill: "beta", store: "apps.apple.com", primary: "web" },
  lifeos: { lifecycle: "live", pill: "live", store: "apps.apple.com", primary: "appstore" },
  ostinato: { lifecycle: "live", pill: "live", store: "apps.apple.com", primary: "appstore" },
  gravita: { lifecycle: "research", pill: "research", store: null, primary: "none" },
  lissom: { lifecycle: "research", pill: "research", store: null, primary: "none" },
  jablab: { lifecycle: "research", pill: "research", store: null, primary: "none" },
  choreia: { lifecycle: "research", pill: "research", store: null, primary: "none" },
} as const;

type Msgs = {
  status: Record<string, string>;
  product: Record<string, Record<string, string>>;
};

async function load(locale: string): Promise<Msgs> {
  return (await import(`../messages/${locale}.json`)).default as Msgs;
}

describe("product cards and pages: status, buttons and text in all 14 languages", () => {
  it("covers every product and every supported language", () => {
    expect(SUPPORTED_LOCALES).toHaveLength(14);
    expect(projects.map((p) => p.slug).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))("%s: status, registry and store target agree", (slug, exp) => {
    const project = projects.find((p) => p.slug === slug)!;
    const record = publicRegistry.find((r) => r.slug === slug)!;
    expect(record.lifecycle).toBe(exp.lifecycle);
    expect(STATUS_PILL_KEY[project.status]).toBe(exp.pill);
    expect(isComingSoon(project)).toBe(false);
    expect(isResearch(project)).toBe(exp.pill === "research");

    // every real link: https, no closed-test listing, no placeholder
    const real = project.links.filter((l) => l.href);
    for (const l of real) {
      expect(l.href, `${slug} ${l.kind}`).toMatch(/^https:\/\/[^\s/]+\.[^\s/]+/);
      expect(CLOSED_TEST_HREF.test(l.href as string), `${slug} ${l.kind} closed-test`).toBe(false);
    }

    const stores = storeLinksOf(project);
    if (exp.store) {
      expect(stores.length, `${slug} needs a real store page`).toBeGreaterThan(0);
      for (const s of stores) expect(new URL(s.href).host).toBe(exp.store);
      // the store page must be the one the registry has verified, as a live surface
      for (const s of stores) {
        const surface = record.surfaces.find((x) => x.url === s.href);
        expect(surface, `${slug}: ${s.href} not in registry`).toBeTruthy();
        expect(surface!.status).toBe("live");
      }
    } else {
      // no fake store button: research products carry no store link anywhere
      expect(stores).toEqual([]);
      expect(real.filter((l) => l.kind === "appstore" || l.kind === "playstore")).toEqual([]);
      expect(record.surfaces).toEqual([]);
    }

    // primary button
    const primary = firstPublicLink(project, project.primaryCtaKind ?? "web");
    if (exp.primary === "none") expect(primary).toBeUndefined();
    else {
      expect(primary, `${slug} primary button`).toBeTruthy();
      const host = new URL(primary as string).host;
      expect(host, `${slug} primary host`).toBe(exp.primary === "web" ? "braavolabs.com" : "apps.apple.com");
    }

    // card button leads to the product's own information page, which exists
    expect(record.primaryCta.url).toBe(`/projects/${slug}`);
  });

  it.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: product text matches the status shown", async (locale) => {
    const m = await load(locale);
    const soonLabel = m.status.comingSoon;
    const researchLabel = m.status.research;
    expect(soonLabel).toBeTruthy();
    expect(researchLabel).toBeTruthy();
    for (const [slug, exp] of Object.entries(EXPECTED)) {
      const p = m.product[slug];
      const keys = exp.pill === "research" ? ["eyebrow", "lede", "ctaTitle", "ctaBody", "ctaSecondary"] : ["eyebrow", "lede", "ctaTitle", "ctaBody", "ctaPrimary", "ctaSecondary", "r4v"];
      for (const key of keys) {
        expect(p?.[key]?.trim(), `${locale}.product.${slug}.${key}`).toBeTruthy();
      }
      if (exp.pill === "research") {
        // research (YL-024b6): "in research", never "coming soon"; no primary button text, no status row
        expect(p.ctaTitle, `${locale} ${slug} ctaTitle`).toBe(researchLabel);
        expect(p.eyebrow, `${locale} ${slug} eyebrow`).not.toContain(soonLabel);
        expect(p.ctaPrimary).toBeUndefined();
        expect(p.r4v).toBeUndefined();
      } else {
        // live or beta: never "coming soon" or "in research" in the status places
        expect(p.eyebrow, `${locale} ${slug} eyebrow`).not.toContain(soonLabel);
        expect(p.r4v, `${locale} ${slug} r4v`).not.toContain(soonLabel);
        expect(p.ctaPrimary).not.toBe(soonLabel);
        expect(p.ctaPrimary).not.toBe(researchLabel);
      }
    }
    // YL-024b: the coding agent and the Company are roadmap items in the showcase,
    // so the hero line must not present them as available
    if (locale === "en") expect(m.product.braavolabs.lede).toMatch(/on the roadmap/);
    expect(m.product.braavolabs.lede).not.toMatch(/^Chat, a coding agent|^Sohbet, kodlama ajanı/);
    // the in-store products promise a store button; their wording names it
    expect(m.product.lifeos.ctaPrimary).toContain("App Store");
    expect(m.product.ostinato.ctaPrimary).toContain("App Store");
  });
});

// YL-024b part 2: the Braavolabs card text and home scene 1 must not say again, in
// the present tense, that the coding agent or the company of ready-made agents runs
// today (both are roadmap items; the hero line already says so).
const OLD_CARD_EN = {
  tagline: "Chat, code, scheduled tasks and an AI company.",
  short:
    "A chat and coding agent, scheduled tasks and an AI company of ready-made agents running on your computer, with the cost of every run in view.",
};
const NEW_CARD_EN = {
  tagline: "Chat, scheduled tasks and the cost of every run.",
  short:
    "A chat agent, scheduled tasks and the cost of every run in view. A coding agent and an AI company of ready-made agents are on the roadmap.",
};
// the 14 old translations of the home scene 1 result line, for the "never again" check
const OLD_SCENE1_RESULT = [
  "A chat and coding agent takes it on; you see the cost of every run.",
  "Sohbet ve kodlama ajanı işi üstlenir; her çalıştırmanın maliyetini görürsün.",
  "يتولاها وكيل للمحادثة والبرمجة؛ وترى تكلفة كل تشغيل.",
  "Ein Chat- und Coding-Agent übernimmt sie; die Kosten jedes Laufs sehen Sie.",
  "Un agente de chat y programación la asume; ves el costo de cada ejecución.",
  "Un agent de conversation et de programmation la prend en charge ; vous voyez le coût de chaque exécution.",
  "एक चैट और कोडिंग एजेंट उसे संभालता है; आप हर रन की लागत देखते हैं।",
  "Agen obrolan dan pemrograman mengerjakannya; Anda melihat biaya setiap proses.",
  "Un agente di chat e di programmazione se ne occupa; vedi il costo di ogni esecuzione.",
  "チャット兼コーディングのエージェントが引き受け、実行ごとのコストが見えます。",
  "채팅 및 코딩 에이전트가 맡아 처리하고, 실행마다 드는 비용을 볼 수 있어요.",
  "Zajmuje się nim agent czatu i programowania; widzisz koszt każdego uruchomienia.",
  "Um agente de chat e programação assume a tarefa; você vê o custo de cada execução.",
  "由聊天与编程智能体接手，每次运行的费用一目了然。",
];

// "coding" in each language (a coding agent must not appear as present in the card
// tagline or the scene 1 line) and the roadmap word each language's hero line uses
const CODING_WORDS =
  /coding|Coding|kodlama|programación|programmation|programmazione|programação|programowania|pemrograman|कोडिंग|コーディング|코딩|编程|البرمجة/;
const ROADMAP_WORD: Record<string, string> = {
  ar: "خارطة الطريق",
  de: "Roadmap",
  "es-419": "hoja de ruta",
  fr: "feuille de route",
  hi: "रोडमैप",
  id: "rencana pengembangan",
  it: "roadmap",
  ja: "ロードマップ",
  ko: "로드맵",
  pl: "w planach",
  "pt-BR": "roadmap",
  "zh-Hans": "路线图",
};

describe("Braavolabs card and home scene 1 do not claim the coding agent or the Company run today", () => {
  const braavolabs = projects.find((p) => p.slug === "braavolabs")!;

  it("registry card text (tr, en): chat, tasks and run cost; the rest on the roadmap", () => {
    expect(braavolabs.tagline.en).toBe(NEW_CARD_EN.tagline);
    expect(braavolabs.short.en).toBe(NEW_CARD_EN.short);
    expect(braavolabs.tagline.tr).not.toMatch(/kod|AI şirketi/i);
    expect(braavolabs.short.tr).toMatch(/yol haritasında/);
    expect(braavolabs.short.tr).not.toMatch(/Sohbet ve kodlama/);
    expect(braavolabs.short.en).not.toMatch(/chat and coding agent|running on your computer/i);
  });

  it.each(SUPPORTED_LOCALES.filter((l) => l !== "en" && l !== "tr").map((l) => [l]))(
    "%s: content twin carries the corrected card text, not the old claim",
    async (locale) => {
      const c = (await import(`../messages/content-${locale}.json`)).default as Record<string, string>;
      expect(c[OLD_CARD_EN.tagline], `${locale} old tagline key`).toBeUndefined();
      expect(c[OLD_CARD_EN.short], `${locale} old short key`).toBeUndefined();
      for (const key of [NEW_CARD_EN.tagline, NEW_CARD_EN.short]) {
        const v = c[key];
        expect(v?.trim(), `${locale} ${key}`).toBeTruthy();
        expect(v, `${locale} still English`).not.toBe(key);
      }
      // the short text keeps both parts: present part, then the roadmap part, worded
      // like this language's own hero line (product.braavolabs.lede)
      expect(c[NEW_CARD_EN.short].length, `${locale} short has both parts`).toBeGreaterThan(
        c[NEW_CARD_EN.tagline].length,
      );
      expect(c[NEW_CARD_EN.short], `${locale} short names the roadmap`).toContain(ROADMAP_WORD[locale]);
      expect((await load(locale)).product.braavolabs.lede, `${locale} lede names the roadmap`).toContain(
        ROADMAP_WORD[locale],
      );
      // the coding agent is not offered as present: the tagline never names coding
      expect(c[NEW_CARD_EN.tagline], `${locale} tagline`).not.toMatch(CODING_WORDS);
    },
  );

  it.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: home scene 1 result no longer says coding agent", async (locale) => {
    const m = (await load(locale)) as unknown as { home: { scene1: { signals: { s1: { result: string } } } } };
    const result = m.home.scene1.signals.s1.result;
    expect(result?.trim()).toBeTruthy();
    expect(OLD_SCENE1_RESULT).not.toContain(result);
    expect(result, `${locale} scene 1 result`).not.toMatch(CODING_WORDS);
    if (locale === "en") expect(result).toBe("A control centre for your AI agents: they work, you watch and decide.");
    if (locale === "tr") expect(result).not.toMatch(/kodlama/);
  });
});

// YL-024b3: the Company body names the Mac it runs on and no longer speaks of a plan, the hero line names
// the iOS app (the only phone app today), and the 2D home cards use the page language.
const PLAN_WORD: Record<string, RegExp> = {
  tr: /planlan/, en: /planned/, ar: /المخطط/, de: /Geplant/, "es-419": /previsto/, fr: /prévue/,
  hi: /योजना/, id: /Direncanakan/, it: /previsto/, ja: /予定/, ko: /계획/, pl: /Ma działać/,
  "pt-BR": /A ideia é/, "zh-Hans": /计划/,
};
const OLD_PRESENT: RegExp[] = [
  /It runs on your computer/, /Bilgisayarında çalışır/, /Es läuft auf/, /Se ejecuta en/, /Elle fonctionne/,
  /यह आपके कंप्यूटर पर चलती है/, /Berjalan di komputer/, /Gira sul tuo/, /確認できます。/,
  /실행되며/, /Działa na/, /Ela roda/, /在您的电脑上运行，组织/, /\. تعمل على حاسوبك/,
];
const OLD_PHONE = [
  "your phone", "telefonundan", "Smartphone", "tu teléfono", "votre téléphone", "आपके फ़ोन", "ponsel Anda",
  "dal telefono", "スマートフォン", "휴대폰", "z telefonu", "seu celular", "手机", "هاتفك",
];

describe("YL-024b3: Braavolabs wording, all 14 languages", () => {
  it.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: Company body names the Mac; hero line names the iOS app", async (locale) => {
    const b = (await load(locale)).product.braavolabs;
    expect(b.pitch3Body, `${locale} pitch3Body names the Mac`).toContain("Mac");
    expect(b.pitch3Body, `${locale} pitch3Body plan wording`).not.toMatch(PLAN_WORD[locale]);
    for (const re of OLD_PRESENT) expect(b.pitch3Body, `${locale} old present tense`).not.toMatch(re);
    expect(b.lede, `${locale} lede names iOS`).toContain("iOS");
    for (const w of OLD_PHONE) expect(b.lede, `${locale} old phone wording`).not.toContain(w);
  });

  it("brand category line stays unchanged", () => {
    const b = projects.find((p) => p.slug === "braavolabs")!;
    expect(b.category).toEqual({ tr: "Kendi AI Şirketin", en: "Your Own AI Company" });
  });
});

describe("YL-024b3: 2D home product cards use the page language", () => {
  it.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: scene 3 tagline of every card is the page-language text", async (locale) => {
    const m = (await load(locale)) as unknown as { home: unknown };
    const t = ((key: string, values?: Record<string, string | number>) => {
      const found = key.split(".").reduce<unknown>((n, p) => (n as Record<string, unknown> | undefined)?.[p], m.home);
      if (typeof found !== "string") throw new Error(`missing ${key}`);
      return found.replace(/\{(\w+)\}/g, (_, k) => String(values?.[k]));
    }) as never;
    const html = renderToStaticMarkup(Scene3Products({ t, locale }));
    const text = html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    for (const slug of FLAGSHIP_SLUGS) {
      const project = projects.find((p) => p.slug === slug)!;
      const expected = localized(project.tagline, locale);
      expect(text, `${locale} ${slug} tagline`).toContain(expected);
      // a language without its own text is recorded, never a silent fallback
      if (locale !== "en") expect(expected, `${locale} ${slug} has no own text`).not.toBe(project.tagline.en);
    }
  });

  it.each(SUPPORTED_LOCALES.filter((l) => l !== "en" && l !== "tr").map((l) => [l]))(
    "%s: every product's tagline exists in this language",
    async (locale) => {
      const c = (await import(`../messages/content-${locale}.json`)).default as Record<string, string>;
      for (const p of projects) expect(c[p.tagline.en]?.trim(), `${locale} ${p.slug}`).toBeTruthy();
    },
  );
});

// YL-024b4: the last two "from your phone" lines of Braavolabs (pitch 2 body and the
// showcase feature title) say what is true today: the web and the iOS app.
const PHONE_WORDS =
  /phone|telefon|Smartphone|teléfono|téléphone|फ़ोन|फोन|ponsel|スマートフォン|휴대폰|celular|手机|هاتف/i;
const OLD_SHOWCASE_TITLE_EN = "Visible costs, managed from your phone.";
const NEW_SHOWCASE_TITLE_EN = "Visible costs, managed from the web and the iOS app.";

describe("YL-024b4: no 'from your phone' line left on the Braavolabs page", () => {
  it.each(SUPPORTED_LOCALES.map((l) => [l]))("%s: pitch 2 body names the web and iOS app, not a phone", async (locale) => {
    const b = (await load(locale)).product.braavolabs;
    expect(b.pitch2Body, `${locale} pitch2Body`).toContain("iOS");
    expect(b.pitch2Body, `${locale} pitch2Body phone wording`).not.toMatch(PHONE_WORDS);
  });

  it("showcase feature title (tr, en) names the web and iOS app", async () => {
    const { productShowcase } = await import("@/data/product-showcase");
    const titles = productShowcase.braavolabs.features.map((f) => f.title);
    expect(titles.map((t) => t.en)).toContain(NEW_SHOWCASE_TITLE_EN);
    for (const t of titles) {
      expect(t.en).not.toMatch(PHONE_WORDS);
      expect(t.tr).not.toMatch(PHONE_WORDS);
    }
  });

  it.each(SUPPORTED_LOCALES.filter((l) => l !== "en" && l !== "tr").map((l) => [l]))(
    "%s: content twin has the new showcase title, not the old key",
    async (locale) => {
      const c = (await import(`../messages/content-${locale}.json`)).default as Record<string, string>;
      expect(c[OLD_SHOWCASE_TITLE_EN], `${locale} old key`).toBeUndefined();
      const v = c[NEW_SHOWCASE_TITLE_EN];
      expect(v?.trim(), `${locale} new title`).toBeTruthy();
      expect(v, `${locale} still English`).not.toBe(NEW_SHOWCASE_TITLE_EN);
      expect(v, `${locale} phone wording`).not.toMatch(PHONE_WORDS);
    },
  );
});
