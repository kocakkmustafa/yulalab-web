import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { OG_DRAWN_LOCALES, OG_FONT_FILE, OG_STATIC_LOCALES, isOgStaticLocale, loadOgCopy, ogFontGroup } from "@/app/opengraph-image/copy";
import { renderOgCard, staticCardPath } from "@/app/opengraph-image/og-card";
import { ogImageParams, ogImagePath, ogLocaleFromParam } from "@/app/opengraph-image/paths";

const root = join(__dirname, "..");
const fontDir = join(root, "src/app/opengraph-image/fonts");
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
    const bytes = readFileSync(staticCardPath(locale));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(1200);
    expect(bytes.readUInt32BE(20)).toBe(630);
    const rendered = JSON.parse(readFileSync(join(root, "src/app/opengraph-image/static/og-static.json"), "utf8")) as Record<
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

  it.each(SUPPORTED_LOCALES)("%s card renders as a 1200x630 PNG", async (locale) => {
    const response = await renderOgCard(locale);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/png");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(1200);
    expect(bytes.readUInt32BE(20)).toBe(630);
  }, 30_000);
});

describe("social card addresses", () => {
  it("keeps Turkish at the original address and puts the rest under a dotted path", () => {
    expect(ogImagePath("tr")).toBe("/opengraph-image");
    expect(ogImagePath("zh-Hans")).toBe("/opengraph-image/zh-Hans.png");
    expect(ogImagePath("es-419")).toBe("/opengraph-image/es-419.png");
    expect(ogImagePath("xx")).toBe("/opengraph-image");
  });

  it("wires each page's og:image and twitter:image to its own language, and the notes page to the feed", () => {
    const layout = readFileSync(join(root, "src/app/[locale]/layout.tsx"), "utf8");
    expect(layout).toContain("images: [{ url: ogImagePath(locale), width: 1200, height: 630 }]");
    expect(layout).toContain("images: [ogImagePath(locale)]");
    expect(layout).not.toMatch(/["']\/opengraph-image["']/);
    const notes = readFileSync(join(root, "src/app/[locale]/notes/page.tsx"), "utf8");
    expect(notes).toContain('"application/rss+xml": feedPath(');
  });

  it("generates one static card per locale and rejects anything else", () => {
    expect(ogImageParams().map((entry) => entry.locale).sort()).toEqual(
      SUPPORTED_LOCALES.map((locale) => `${locale}.png`).sort(),
    );
    expect(ogLocaleFromParam("ja.png")).toBe("ja");
    expect(ogLocaleFromParam("ja")).toBeUndefined();
    expect(ogLocaleFromParam("xx.png")).toBeUndefined();
  });
});
