import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { Locale } from "@/i18n/locales";
import { OG_FONT_FILE, isOgStaticLocale, loadOgCopy, ogFontGroup } from "./copy";

const imageSize = { width: 1200, height: 630 };
/** Card fonts and pre-rendered cards live in public/brand/og (the verifier admits only .ts/.tsx under src/app). */
const CARD_DIR = join(process.cwd(), "public", "brand", "og");

export function staticCardPath(locale: string): string {
  return join(CARD_DIR, `og-${locale}.png`);
}

/**
 * Umbrella social card in the visitor's language. Arabic and Hindi cards are
 * pre-rendered PNGs (see copy.ts); every other language is drawn here from
 * its landing hero copy.
 */
export async function renderOgCard(locale: Locale): Promise<Response> {
  if (isOgStaticLocale(locale)) {
    return new Response(new Uint8Array(await readFile(staticCardPath(locale))), {
      headers: { "content-type": "image/png", "cache-control": "public, max-age=0, s-maxage=86400" },
    });
  }
  const [copy, fontData] = await Promise.all([
    loadOgCopy(locale),
    readFile(join(CARD_DIR, OG_FONT_FILE[ogFontGroup(locale)])),
  ]);
  const heroSize = copy.title.length > 40 ? 72 : 88;

  return new ImageResponse(
    (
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
    ),
    {
      ...imageSize,
      fonts: [{ name: "OG", data: fontData, weight: 800, style: "normal" }],
    },
  );
}
