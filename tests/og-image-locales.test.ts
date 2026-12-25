import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { OG_DRAWN_LOCALES, OG_FONT_FILE, OG_STATIC_LOCALES, isOgStaticLocale, loadOgCopy, ogFontGroup } from "@/app/opengraph-image/copy";
import config from "../next.config.mjs";
import { OG_CARD_SIZE, localeCardFiles, projectCardFiles, renderLocaleCard, renderProjectCard, upperCaseFor } from "../scripts/build/og-cards";
import { getProjectSlugs } from "@/data/projects";
import { ogImageParams, ogImagePath, ogLocaleFromParam } from "@/app/opengraph-image/paths";

// Records every element handed to the card renderer (the real renderer still runs).
const rendered = vi.hoisted(() => ({ elements: [] as unknown[] }));
vi.mock("next/og", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/og")>();
  class RecordingImageResponse extends actual.ImageResponse {
    constructor(element: ConstructorParameters<typeof actual.ImageResponse>[0], options?: ConstructorParameters<typeof actual.ImageResponse>[1]) {
      rendered.elements.push(element);
      super(element, options);
    }
  }
  return { ...actual, ImageResponse: RecordingImageResponse };
});
// The 404 page asks next-intl for the request language; the tests choose it.
const requestLocale = vi.hoisted(() => ({ value: "tr" as string }));
vi.mock("next-intl/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl/server")>();
  return { ...actual, getLocale: async () => requestLocale.value, getTranslations: async () => (key: string) => key };
});

type CardNode = { props?: { style?: Record<string, unknown>; children?: unknown } } | string | number | null | undefined | boolean | CardNode[];
/** Every style object and every text leaf of a rendered card element tree. */
function walkCard(node: CardNode, styles: Record<string, unknown>[] = [], texts: string[] = []) {
  if (Array.isArray(node)) node.forEach((child) => walkCard(child, styles, texts));
  else if (typeof node === "string" || typeof node === "number") texts.push(String(node));
  else if (node && typeof node === "object") {
    if (node.props?.style) styles.push(node.props.style);
    walkCard(node.props?.children as CardNode, styles, texts);
  }
  return { styles, texts };
}

const root = join(__dirname, "..");
const fontDir = join(root, "public/brand/og");
const drawnLocales = SUPPORTED_LOCALES.filter((locale) => !isOgStaticLocale(locale));

function messages(locale: string) {
  return JSON.parse(readFileSync(join(root, "messages", `${locale}.json`), "utf8")) as {
    landing: { heroTitle: string; heroEyebrow: string };
  };
}

/** Code points a TrueType font maps (cmap formats 4 and 12), enough to prove glyph coverage. */
function mappedCodePoints(file: string): Set<number> {
  const view = new DataView(readFileSync(join(fontDir, file)).buffer.slice(0));
  const tables = view.getUint16(4);
  let cmap = 0;
  for (let i = 0; i < tables; i += 1) {
    const entry = 12 + i * 16;
    if (view.getUint32(entry) === 0x636d6170) cmap = view.getUint32(entry + 8);
  }
  const found = new Set<number>();
  const subtables = view.getUint16(cmap + 2);
  for (let i = 0; i < subtables; i += 1) {
    const at = cmap + view.getUint32(cmap + 4 + i * 8 + 4);
    const format = view.getUint16(at);
    if (format === 12) {
      const groups = view.getUint32(at + 12);
      for (let g = 0; g < groups; g += 1) {
        const start = view.getUint32(at + 16 + g * 12);
        const end = view.getUint32(at + 20 + g * 12);
        for (let cp = start; cp <= end; cp += 1) found.add(cp);
      }
    } else if (format === 4) {
      const segments = view.getUint16(at + 6) / 2;
      const endCodes = at + 14;
      const startCodes = endCodes + segments * 2 + 2;
      for (let s = 0; s < segments; s += 1) {
        const end = view.getUint16(endCodes + s * 2);
        const start = view.getUint16(startCodes + s * 2);
        for (let cp = start; cp <= end && cp < 0xffff; cp += 1) found.add(cp);
      }
    }
  }
  return found;
}

describe("per-language social card text", () => {
  it("covers every approved locale (14): 12 drawn with a font, 2 pre-rendered", () => {
    expect(SUPPORTED_LOCALES).toHaveLength(14);
    expect(OG_STATIC_LOCALES).toEqual(["ar", "hi"]);
    expect([...OG_DRAWN_LOCALES, ...OG_STATIC_LOCALES].sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  it.each(OG_STATIC_LOCALES)("%s pre-rendered card is a 1200x630 PNG made from the current landing copy", (locale) => {
    const bytes = readFileSync(join(fontDir, `og-${locale}.png`));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(1200);
    expect(bytes.readUInt32BE(20)).toBe(630);
    const rendered = JSON.parse(readFileSync(join(root, "public/brand/og/og-static.json"), "utf8")) as Record<
      string,
      { title: string; eyebrow: string }
    >;
    // Fails when the hero copy changes: regenerate the PNG (render_static_cards.mjs) and the sidecar together.
    expect(rendered[locale]).toEqual({ title: messages(locale).landing.heroTitle, eyebrow: messages(locale).landing.heroEyebrow });
  });

  it.each(SUPPORTED_LOCALES)("%s card text is that language's own landing hero copy", async (locale) => {
    const copy = await loadOgCopy(locale);
    const source = messages(locale);
    expect(copy.title).toBe(source.landing.heroTitle);
    expect(copy.eyebrow).toBe(source.landing.heroEyebrow);
    expect(copy.rtl).toBe(locale === "ar");
    if (locale !== "en") expect(copy.title).not.toBe(messages("en").landing.heroTitle);
  });

  it("gives all 14 languages a different headline", async () => {
    const titles = await Promise.all(SUPPORTED_LOCALES.map(async (locale) => (await loadOgCopy(locale)).title));
    expect(new Set(titles).size).toBe(14);
  });

  it.each(drawnLocales)("%s font has a glyph for every character on the card", async (locale) => {
    const copy = await loadOgCopy(locale);
    const mapped = mappedCodePoints(OG_FONT_FILE[ogFontGroup(locale)]);
    const missing = [...new Set(`${copy.title}${copy.eyebrow}Yula Lab YL yulalab.com Braavolabs · LifeOS`)]
      .filter((char) => !mapped.has(char.codePointAt(0) ?? 0));
    expect(missing).toEqual([]);
  });

  // The full set (14 + 7) is drawn by `pnpm build:og-cards`; here one card of each kind is drawn.
  it.each(["tr", "ja", "ar"] as const)("%s card renders as a 1200x630 PNG", async (locale) => {
    const bytes = await renderLocaleCard(locale);
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(OG_CARD_SIZE.width);
    expect(bytes.readUInt32BE(20)).toBe(OG_CARD_SIZE.height);
  }, 120_000);

  it("a project card renders as a 1200x630 PNG", async () => {
    const bytes = await renderProjectCard(getProjectSlugs()[0]);
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(1200);
    expect(bytes.readUInt32BE(20)).toBe(630);
  }, 120_000);
});

describe("project card capitals (WEB-201)", () => {
  it("Turkish labels get a dotted capital I and dotless i becomes I", () => {
    expect(upperCaseFor("Kendi AI Şirketin", "tr")).toBe("KENDİ AI ŞİRKETİN");
    expect(upperCaseFor("Kişisel Yaşam İşletim Sistemi", "tr")).toBe("KİŞİSEL YAŞAM İŞLETİM SİSTEMİ");
    expect(upperCaseFor("ığ", "tr")).toBe("IĞ");
  });

  it("English text and the ASCII address keep a plain I", () => {
    expect(upperCaseFor("Your Own AI Company", "en")).toBe("YOUR OWN AI COMPANY");
    expect(upperCaseFor("yulalab.com/projects/lifeos", "en")).toBe("YULALAB.COM/PROJECTS/LIFEOS");
  });

  it("the project card draws its labels already capitalised and asks the renderer to change no case", async () => {
    rendered.elements.length = 0;
    await renderProjectCard(getProjectSlugs()[0]);
    expect(rendered.elements).toHaveLength(1);
    const { styles, texts } = walkCard(rendered.elements[0] as CardNode);
    expect(styles.length).toBeGreaterThan(0);
    expect(styles.filter((style) => "textTransform" in style)).toEqual([]);
    expect(texts).toContain("ÜRÜN SAYFASI");
    expect(texts).toContain(upperCaseFor(`yulalab.com/projects/${getProjectSlugs()[0]}`, "en"));
  }, 120_000);
});

describe("build-time card set (WEB-180-D)", () => {
  it("names 14 language cards and 7 project cards", () => {
    expect(localeCardFiles()).toHaveLength(14);
    expect(localeCardFiles()).toContain("opengraph-image/tr.png");
    expect(localeCardFiles()).toContain("opengraph-image/zh-Hans.png");
    expect(projectCardFiles()).toHaveLength(7);
    expect(projectCardFiles()).toContain("og/projects/lifeos.png");
  });

  it("the card script reads no clock and no runtime route draws cards", () => {
    const script = readFileSync(join(root, "scripts/build/og-cards.tsx"), "utf8");
    expect(script).not.toMatch(/Date\.now|new Date|performance\.now|Math\.random/);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("/public/opengraph-image/");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("/public/og/");
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.build).toContain("pnpm build:og-cards && pnpm build:images && next build");
  });

  it("the two former runtime addresses answer a permanent redirect to the static files", async () => {
    const redirects = await config.redirects!();
    expect(redirects).toContainEqual({ source: "/opengraph-image", destination: "/opengraph-image/en.png", permanent: true });
    // One static rule per project, kept equal to the project data.
    for (const slug of getProjectSlugs()) {
      expect(redirects).toContainEqual({ source: `/projects/${slug}/opengraph-image`, destination: `/og/projects/${slug}.png`, permanent: true });
    }
    expect(redirects.filter((r) => r.source.endsWith("/opengraph-image"))).toHaveLength(1 + getProjectSlugs().length);
  });

  it("the project page points og:image and twitter:image at the static card", async () => {
    const { generateMetadata } = await import("@/app/[locale]/projects/[slug]/page");
    for (const slug of getProjectSlugs()) {
      const metadata = await generateMetadata({ params: Promise.resolve({ locale: "de", slug }) });
      expect(metadata.openGraph?.images).toEqual([{ url: `/og/projects/${slug}.png`, width: 1200, height: 630 }]);
      expect(metadata.twitter?.images).toEqual([`/og/projects/${slug}.png`]);
    }
  });

  it.each(["tr", "en", "ja"] as const)("the global 404 page (%s request) points og:image and twitter:image straight at the static English card, not the 308 address (WEB-200, WEB-226)", async (locale) => {
    requestLocale.value = locale;
    const { generateMetadata } = await import("@/app/global-not-found");
    const metadata = await generateMetadata();
    const card = "https://yulalab.com/opengraph-image/en.png";
    expect(card).toBe(`https://yulalab.com${ogImagePath("en")}`);
    expect(metadata.openGraph?.images).toEqual([{ url: card, width: 1200, height: 630, alt: "Yula Lab" }]);
    expect(metadata.twitter?.images).toEqual([card]);
    expect(localeCardFiles()).toContain(ogImagePath("en").slice(1));
  });
});

describe("social card addresses", () => {
  it("gives every language (English included) its own dotted static path, and an unknown one the English card", () => {
    expect(ogImagePath("tr")).toBe("/opengraph-image/tr.png");
    expect(ogImagePath("en")).toBe("/opengraph-image/en.png");
    expect(ogImagePath("zh-Hans")).toBe("/opengraph-image/zh-Hans.png");
    expect(ogImagePath("es-419")).toBe("/opengraph-image/es-419.png");
    expect(ogImagePath("xx")).toBe("/opengraph-image/en.png");
  });

  it("wires each page's og:image and twitter:image to its own language, and the notes page to the feed", () => {
    const layout = readFileSync(join(root, "src/app/[locale]/layout.tsx"), "utf8");
    expect(layout).toContain("images: [{ url: ogImagePath(locale), width: 1200, height: 630 }]");
    expect(layout).toContain("images: [ogImagePath(locale)]");
    expect(layout).not.toMatch(/["']\/opengraph-image["']/);
    const notes = readFileSync(join(root, "src/app/[locale]/notes/page.tsx"), "utf8");
    expect(notes).toContain('"application/rss+xml": feedPath(');
  });

  it("names one static card per locale and rejects anything else", () => {
    expect(ogImageParams().map((entry) => entry.locale).sort()).toEqual(
      SUPPORTED_LOCALES.map((locale) => `${locale}.png`).sort(),
    );
    expect(ogLocaleFromParam("ja.png")).toBe("ja");
    expect(ogLocaleFromParam("ja")).toBeUndefined();
    expect(ogLocaleFromParam("xx.png")).toBeUndefined();
  });
});
