/**
 * WEB-180-D: social cards are drawn at BUILD time, not by a runtime route.
 * Output (git-ignored, served as plain static files):
 *   public/opengraph-image/<locale>.png   one per language (14)
 *   public/og/projects/<slug>.png         one per project (7)
 * The card markup and copy are the former og-card.tsx / projects/[slug]/opengraph-image.tsx,
 * unchanged. It reads no clock; the files depend only on messages, fonts and project data.
 * Run: `node --import tsx scripts/build/og-cards.tsx` (part of `pnpm build`).
 */
import React from "react";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { getProjectBySlug, getProjectSlugs } from "../../src/data/projects";
import { SUPPORTED_LOCALES, type Locale } from "../../src/i18n/locales";
import { OG_FONT_FILE, isOgStaticLocale, loadOgCopy, ogFontGroup } from "../../src/app/opengraph-image/copy";

export const OG_CARD_SIZE = { width: 1200, height: 630 } as const;
const root = join(__dirname, "..", "..");
/** Card fonts and pre-rendered cards live in public/brand/og. */
const CARD_DIR = join(root, "public", "brand", "og");

export function localeCardFiles(): string[] {
  return SUPPORTED_LOCALES.map((locale) => `opengraph-image/${locale}.png`);
}
export function projectCardFiles(): string[] {
  return getProjectSlugs().map((slug) => `og/projects/${slug}.png`);
}

/**
 * Capitals with the text's own language rules. The renderer's CSS upper-casing knows no
 * language and turns Turkish "i" into "I" (Kişisel -> KIŞISEL); so labels are capitalised here, in
 * the language they are written in ("tr" for the Turkish card text, "en" for the ASCII address).
 */
export function upperCaseFor(text: string, language: "tr" | "en"): string {
  return text.toLocaleUpperCase(language);
}

async function toPng(element: React.ReactElement, options: ConstructorParameters<typeof ImageResponse>[1]): Promise<Buffer> {
  const response = new ImageResponse(element, { ...OG_CARD_SIZE, ...options });
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Umbrella social card in one language. Arabic and Hindi cards are pre-rendered
 * PNGs (see copy.ts); every other language is drawn from its landing hero copy.
 */
export async function renderLocaleCard(locale: Locale): Promise<Buffer> {
  if (isOgStaticLocale(locale)) return readFile(join(CARD_DIR, `og-${locale}.png`));
  const [copy, fontData] = await Promise.all([
    loadOgCopy(locale),
    readFile(join(CARD_DIR, OG_FONT_FILE[ogFontGroup(locale)])),
  ]);
  const heroSize = copy.title.length > 40 ? 72 : 88;

  return toPng(
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            background: "#0A0A0B",
            color: "#F4F4F5",
            padding: "72px",
            position: "relative",
            fontFamily: "OG",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: -260,
              left: -260,
              width: 820,
              height: 820,
              background: "radial-gradient(closest-side, rgba(195,244,0,0.30), transparent 70%)",
              filter: "blur(60px)",
              borderRadius: 9999,
              display: "flex",
            }}
          />
          <div
            style={{
              position: "absolute",
              bottom: -300,
              right: -260,
              width: 760,
              height: 760,
              background: "radial-gradient(closest-side, rgba(0,209,255,0.18), transparent 70%)",
              filter: "blur(80px)",
              borderRadius: 9999,
              display: "flex",
            }}
          />

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              zIndex: 2,
              fontSize: 30,
              fontWeight: 700,
              letterSpacing: "-0.02em",
            }}
          >
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: 12,
                background: "linear-gradient(135deg,#C3F400 0%,#E9B3FF 60%,#FFB3B5 100%)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#0A0A0B",
                fontSize: 20,
                fontWeight: 900,
              }}
            >
              YL
            </div>
            <span style={{ display: "flex" }}>Yula Lab</span>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
              flex: 1,
              zIndex: 2,
              paddingTop: 40,
            }}
          >
            <div
              style={{
                display: "flex",
                fontSize: 22,
                fontWeight: 500,
                letterSpacing: "0.04em",
                color: "#9A9AA3",
                marginBottom: 22,
              }}
            >
              {copy.eyebrow}
            </div>
            <div
              style={{
                display: "flex",
                fontSize: heroSize,
                fontWeight: 800,
                letterSpacing: "-0.03em",
                lineHeight: 1.1,
                color: "#F4F4F5",
                maxWidth: 1000,
              }}
            >
              {copy.title}
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              zIndex: 2,
              fontSize: 22,
              letterSpacing: "0.08em",
              color: "#9A9AA3",
              paddingTop: 36,
            }}
          >
            <span style={{ display: "flex" }}>yulalab.com</span>
            <span style={{ display: "flex", gap: 16 }}>
              <span style={{ display: "flex" }}>Braavolabs</span>
              <span style={{ display: "flex", color: "#3A3A42" }}>·</span>
              <span style={{ display: "flex" }}>LifeOS</span>
            </span>
          </div>
        </div>
    ,
    { fonts: [{ name: "OG", data: fontData, weight: 800, style: "normal" }] },
  );
}

/** Per-project card from each venture's own brand tokens (gradient, primary colour, monogram). */
export async function renderProjectCard(slug: string): Promise<Buffer> {
  const project = getProjectBySlug(slug);
  if (!project) throw new Error(`Unknown project slug: ${slug}`);

  const tagline = project.tagline.tr;
  const category = project.category.tr;
  // OG card sits on a dark background: use the dark-theme tint when the app colour is too dark.
  const accent = project.brand.primaryOnDark ?? project.brand.primary;
  const foreground = project.brand.foreground;
  const background = project.brand.background;
  const gradient = project.brand.gradient;
  // Social cards may remain cached after a publication check expires.
  // Link to the product without freezing a current-availability assertion.
  const destinationLabel = upperCaseFor("Ürün sayfası", "tr");

  return toPng(
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            background,
            color: foreground,
            padding: "64px",
            position: "relative",
            fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: -200,
              left: -200,
              width: 720,
              height: 720,
              background: gradient,
              opacity: 0.45,
              filter: "blur(120px)",
              borderRadius: 9999,
              display: "flex",
            }}
          />
          <div
            style={{
              position: "absolute",
              bottom: -240,
              right: -240,
              width: 640,
              height: 640,
              background: gradient,
              opacity: 0.22,
              filter: "blur(140px)",
              borderRadius: 9999,
              display: "flex",
            }}
          />

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              zIndex: 2,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                fontSize: 26,
                fontWeight: 600,
                letterSpacing: "-0.02em",
              }}
            >
              <div
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  background: gradient,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: background,
                  fontWeight: 800,
                  fontSize: 18,
                }}
              >
                YL
              </div>
              <span style={{ display: "flex" }}>Yula Lab</span>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 18,
                fontWeight: 500,
                padding: "10px 18px",
                borderRadius: 9999,
                border: `1px solid ${foreground}33`,
                background: `${foreground}10`,
                letterSpacing: "0.04em",
              }}
            >
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 9999,
                  background: accent,
                  display: "flex",
                }}
              />
              <span style={{ display: "flex" }}>{upperCaseFor(category, "tr")}</span>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
              flex: 1,
              zIndex: 2,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 36,
                marginBottom: 30,
              }}
            >
              <div
                style={{
                  fontSize: 220,
                  fontWeight: 900,
                  letterSpacing: "-0.06em",
                  lineHeight: 0.9,
                  color: foreground,
                  display: "flex",
                  opacity: 0.95,
                }}
              >
                {project.monogram}
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                  paddingBottom: 14,
                }}
              >
                <span
                  style={{
                    fontSize: 84,
                    fontWeight: 800,
                    letterSpacing: "-0.04em",
                    lineHeight: 1,
                    color: foreground,
                    display: "flex",
                  }}
                >
                  {project.name}
                </span>
                <span
                  style={{
                    fontSize: 28,
                    letterSpacing: "-0.01em",
                    color: `${foreground}cc`,
                    display: "flex",
                    maxWidth: 720,
                  }}
                >
                  {tagline}
                </span>
              </div>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              zIndex: 2,
              fontSize: 20,
              letterSpacing: "0.06em",
              color: `${foreground}aa`,
            }}
          >
            <span style={{ display: "flex" }}>{upperCaseFor(`yulalab.com/projects/${slug}`, "en")}</span>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                color: accent,
                fontWeight: 600,
              }}
            >
              <div
                style={{
                  display: "flex",
                  width: 10,
                  height: 10,
                  border: `2px solid ${accent}`,
                  borderRadius: 9999,
                  background: "transparent",
                }}
              />
              <span style={{ display: "flex" }}>{destinationLabel}</span>
            </div>
          </div>
        </div>
    ,
    {},
  );
}

export async function generateOgCards(outDir: string): Promise<string[]> {
  const written: string[] = [];
  await mkdir(join(outDir, "opengraph-image"), { recursive: true });
  await mkdir(join(outDir, "og", "projects"), { recursive: true });
  for (const locale of SUPPORTED_LOCALES) {
    const file = `opengraph-image/${locale}.png`;
    await writeFile(join(outDir, file), await renderLocaleCard(locale));
    written.push(file);
  }
  for (const slug of getProjectSlugs()) {
    const file = `og/projects/${slug}.png`;
    await writeFile(join(outDir, file), await renderProjectCard(slug));
    written.push(file);
  }
  return written;
}

if (require.main === module) {
  generateOgCards(join(root, "public")).then(
    (written) => console.log(`og-cards: wrote ${written.length} files`),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
