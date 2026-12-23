// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { DesignPreviewSection } from "@/components/projects/DesignPreviewSection";
import { DevelopmentPreviewSection } from "@/components/projects/DevelopmentPreviewSection";
import { ProductPage } from "@/components/projects/ProductPage";
import { designPreviews, developmentPreviews } from "@/data/product-presentations";
import { productShowcase } from "@/data/product-showcase";
import { projects } from "@/data/projects";
import { LOCALES } from "@/lib/analytics/events";

/** YL-090, points 22, 26 and 28: what a visitor reads or hears on the product pages and on /support. */
vi.mock("@/components/common/Reveal", () => ({
  Reveal: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));

beforeAll(() => {
  // jsdom has no matchMedia; ResponsiveDetails asks for the desktop query.
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const messagesOf = (locale: string) => JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as Record<string, unknown>;

describe("28: nothing is read out twice", () => {
  const sections = [
    ...Object.keys(designPreviews).map((slug) => ["design", slug, DesignPreviewSection] as const),
    ...Object.keys(developmentPreviews).map((slug) => ["development", slug, DevelopmentPreviewSection] as const),
  ];
  it.each(sections)("%s pictures of %s are described by their caption alone", (_kind, slug, Section) => {
    const { container } = render(createElement(Section, { slug, locale: "en" }));
    const figures = [...container.querySelectorAll("figure")];
    expect(figures.length).toBeGreaterThan(0);
    for (const figure of figures) {
      expect(figure.querySelector("img")?.getAttribute("alt")).toBe("");
      expect(figure.querySelector("figcaption")?.textContent?.trim().length ?? 0).toBeGreaterThan(20);
    }
  });

  it.each(LOCALES)("%s: every navigation of a product page has a name of its own", (locale) => {
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={messagesOf(locale) as never}>
        <ProductPage project={projects.find((p) => p.slug === "lifeos")!} />
      </NextIntlClientProvider>,
    );
    const names = [...container.querySelectorAll("nav")].map((nav) => nav.getAttribute("aria-label")?.trim());
    expect(names.length).toBeGreaterThanOrEqual(2);
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("22: the Braavolabs page answers only what the published version shows", () => {
  it("does not answer for the agents of Company or for how a failed step is kept", () => {
    const faq = productShowcase.braavolabs.faq.map((item) => `${item.question.en} ${item.answer.en}`);
    expect(faq.length).toBeGreaterThanOrEqual(3);
    expect(faq.join("\n")).not.toMatch(/Which agents|never swallowed|first set has/);
  });
});

/**
 * The form the rest of the site uses is the one that stays; the pattern finds the other one. Only words that are
 * certain: a machine read these texts, no native speaker did.
 */
const OTHER_FORM: Readonly<Record<string, RegExp>> = {
  tr: /\p{L}+(?:abilirsiniz|ebilirsiniz)(?!\p{L})|(?<!\p{L})(?:siz|sizin|size|yazın|açın|dokunun|seçin|girin|gönderin)(?!\p{L})/iu,
  de: /(?<!\p{L})(?:du|dich|dir|dein\p{L}*)(?!\p{L})/iu,
  fr: /(?<!\p{L})(?:tu|toi|ton|tes)(?!\p{L})/iu,
  "es-419": /(?<!\p{L})(?:usted|ustedes)(?!\p{L})/iu,
  "pt-BR": /(?<!\p{L})(?:tu|teu|tua|o senhor|a senhora)(?!\p{L})/iu,
  it: /(?<!\p{L})(?:Lei|Suo|Sua|Suoi|Sue)(?!\p{L})/u,
  pl: /(?<!\p{L})(?:Pan|Pani|Pana|Państw\p{L}+)(?!\p{L})/u,
  id: /(?<!\p{L})(?:kamu|kau)(?!\p{L})/iu,
  hi: /तुम/u,
  ar: /(?:يمكنكم|حسابكم|بياناتكم|لديكم)/u,
  "zh-Hans": /你/u,
};

describe("26: /support speaks to the visitor in one form per language", () => {
  const sources = ["src/app/[locale]/support/page.tsx", "src/data/support-faq.ts"].map((file) => readFileSync(file, "utf8")).join("\n");
  const literal = String.raw`"(?:[^"\\]|\\.)*"`;
  const pairs = [
    ...sources.matchAll(new RegExp(String.raw`text\(\s*locale,\s*(${literal}),\s*(${literal})`, "g")),
    ...sources.matchAll(new RegExp(String.raw`tr: (${literal}),\s*en: (${literal})`, "g")),
  ].map(([, tr, en]) => ({ tr: JSON.parse(tr) as string, en: JSON.parse(en) as string }));

  it.each(Object.keys(OTHER_FORM))("%s", (locale) => {
    expect(pairs.length).toBeGreaterThan(60);
    const content = locale === "tr" ? null : (JSON.parse(readFileSync(`messages/content-${locale}.json`, "utf8")) as Record<string, string>);
    const texts = pairs.map(({ tr, en }) => (content ? content[en] : tr));
    expect(texts.filter((text) => !text)).toEqual([]);
    expect(texts.filter((text) => OTHER_FORM[locale].test(text))).toEqual([]);
  });
});
