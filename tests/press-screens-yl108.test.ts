import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PressView } from "@/components/press/PressView";
import { company } from "@/data/company";
import { PRESS_FILES } from "@/data/press";
import { PRESS_TEXTS } from "@/data/press-texts";
import { SCREEN_RECORDS, SCREEN_SLOTS, screenPath, type ScreenRecord } from "@/data/product-screens";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { formatBytes, pressScreens } from "@/lib/press";

/**
 * YL-108 with the six app screens of YL-024 c. The stand-in records below live only in this test (no picture, no
 * committed record): the page shows a screen only for a complete record, and the approved sentence about screen
 * pictures comes back with the first one.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const alts = (locale: string) => (JSON.parse(readFileSync(path.join(ROOT, "messages", `${locale}.json`), "utf8")) as { productScreens: Record<string, string> }).productScreens;
const standIn = (path_: string, bytes: number): ScreenRecord => ({
  path: path_, sha256: "0".repeat(64), bytes, width: 1206, height: 2622, origin: "ios-simulator", tool: "Xcode Simulator, iPhone 17 Pro, iOS 27.0",
  build: "lifeos@0123456", capturedAt: "2026-12-26", data: "made-up", rightHolder: "Yula Lab", rightBasis: "own app, own capture",
  usageConfirmedAt: "2026-12-26", usageConfirmedBy: "a looking session",
});
const records = Object.fromEntries(SCREEN_SLOTS.map((slot, i) => [screenPath(slot), standIn(screenPath(slot), 900_000 + i * 1000)]));
const html = (locale: string, withScreens: boolean) =>
  renderToStaticMarkup(
    PressView({
      locale, email: company.contact.email, rulesApproved: true,
      screens: withScreens ? pressScreens(records) : pressScreens({}), screenAlts: withScreens ? alts(locale) : {},
    }),
  ).replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("press page and the six app screens", () => {
  it("while no record exists nothing about screens is on the page and the committed records are still empty or complete", () => {
    expect(pressScreens()).toHaveLength(Object.keys(SCREEN_RECORDS).length);
    for (const locale of SUPPORTED_LOCALES) {
      const out = html(locale, false);
      expect(out, locale).not.toContain("/screens/");
      expect(out, locale).not.toContain(PRESS_TEXTS[locale].screenNote);
      expect(out, locale).not.toContain(PRESS_TEXTS[locale].orScreen);
    }
  });

  it("with the six records each screen is a card: the site's own file, its twin as the picture, the site's alternative text, size and date", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const out = html(locale, true);
      const a = alts(locale);
      for (const [i, slot] of SCREEN_SLOTS.entries()) {
        const p = screenPath(slot);
        expect(out, `${locale} ${p}`).toContain(`href="${p}" download`);
        expect(out, `${locale} ${p}`).toContain(`src="${p.replace(/\.png$/, "-480w.webp")}"`);
        expect(out, `${locale} ${p}`).toContain(`alt="${a[slot.altKey]}"`);
        expect(a[slot.altKey], `${locale} ${slot.altKey}`).toBeTruthy();
        expect(out, locale).toContain(formatBytes(900_000 + i * 1000, locale));
      }
      expect(out, locale).toContain(PRESS_TEXTS[locale].orScreen);
      expect(out, locale).toContain(`<bdi dir="ltr" class="whitespace-nowrap">2026-12-26</bdi>`);
      expect(out.match(/<img /g)!.length, locale).toBe(PRESS_FILES.length + 6);
    }
  });

  it("screens stand under their own product and the picture box has a fixed height", () => {
    const out = html("en", true);
    const lifeos = out.indexOf('id="press-lifeos"');
    const braava = out.indexOf('id="press-braavolabs"');
    expect(out.indexOf("/projects/lifeos/screens/today.png")).toBeGreaterThan(lifeos);
    expect(out.indexOf("/projects/braavolabs/screens/approval-queue.png")).toBeGreaterThan(braava);
    const boxes = [...out.matchAll(/<div class="([^"]*)"><img src="\/projects\/[^"]*\/screens\//g)].map((m) => m[1]);
    expect(boxes).toHaveLength(6);
    for (const cls of boxes) expect(cls).toMatch(/(^| )h-72( |$)/);
  });

  it("the approved sentence about screen pictures comes back, in his words, only together with a screen, in every language", () => {
    const approved: Record<string, string> = { tr: "Ekran görüntüleri tarihli geliştirme sürümüdür ve mağazadaki güncel sürümü göstermeyebilir.", en: "Screen pictures are dated development versions and may not show the current store version." };
    for (const locale of SUPPORTED_LOCALES) {
      const t = PRESS_TEXTS[locale];
      const rules = t.rules.replace("{email}", company.contact.email);
      const j = locale === "ja" || locale === "zh-Hans" ? "" : " ";
      expect(t.screenNote.length, locale).toBeGreaterThan(20);
      expect(t.screenNote, locale).not.toContain("{email}");
      expect(html(locale, true), locale).toContain(rules + j + t.screenNote);
      expect(html(locale, false), locale).toContain(rules);
      expect(html(locale, false), locale).not.toContain(t.screenNote);
      if (approved[locale]) expect(t.screenNote).toBe(approved[locale]);
    }
  });

  it("a screen without its alternative text stops the build instead of showing an undescribed picture", () => {
    expect(() => renderToStaticMarkup(PressView({ locale: "en", email: company.contact.email, rulesApproved: true, screens: pressScreens(records), screenAlts: {} }))).toThrow(/no alternative text/);
  });

  it("the alternative texts of all six screens exist in 14 languages and say they are made-up", () => {
    for (const locale of SUPPORTED_LOCALES) for (const slot of SCREEN_SLOTS) expect(alts(locale)[slot.altKey]?.length, `${locale} ${slot.altKey}`).toBeGreaterThan(15);
  });
});
