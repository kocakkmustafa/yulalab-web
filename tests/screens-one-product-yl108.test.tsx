// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductScreens, readyScreens } from "@/components/projects/ProductScreens";
import { PressView } from "@/components/press/PressView";
import { company } from "@/data/company";
import { pressPageEnabled } from "@/data/press";
import { PRESS_TEXTS } from "@/data/press-texts";
import { SCREEN_SLOTS } from "@/data/product-screens";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { pressScreens } from "@/lib/press";

// Only LifeOS is in: three stand-in records with their marks, no file. They live in this test only; the committed records file stays as it is.
vi.mock("@/data/product-screens-records.json", () => {
  const record = (id: string) => ({
    path: `/projects/lifeos/screens/${id}.png`, sha256: "0".repeat(64), bytes: 900_000, width: 1206, height: 2622, origin: "ios-simulator",
    tool: "Xcode Simulator, iPhone 17 Pro, iOS 27.0", build: "lifeos@0123456", capturedAt: "2026-12-26", data: "made-up", rightHolder: "Yula Lab",
    rightBasis: "own app, own capture", usageConfirmedAt: "2026-12-26", usageConfirmedBy: "a looking session",
  });
  return { default: { "/projects/lifeos/screens/today.png": record("today"), "/projects/lifeos/screens/focus.png": record("focus"), "/projects/lifeos/screens/health-score.png": record("health-score") } };
});
vi.mock("@/data/product-screens-released.json", () => {
  const mark = { sha256: "0".repeat(64), version: "1.0.0", source: "lifeos@0123456", checkedAt: "2026-12-26" };
  return { default: { "/projects/lifeos/screens/today.png": mark, "/projects/lifeos/screens/focus.png": mark, "/projects/lifeos/screens/health-score.png": mark } };
});
afterEach(cleanup);

const ROOT = path.resolve(import.meta.dirname, "..");
const messages = (locale: string) => JSON.parse(readFileSync(path.join(ROOT, "messages", `${locale}.json`), "utf8")) as { productScreens: Record<string, string> };
const view = (slug: string, locale: string) =>
  render(
    <NextIntlClientProvider locale={locale} messages={messages(locale)}>
      <ProductScreens slug={slug} />
    </NextIntlClientProvider>,
  ).container;

describe("a visitor with only one product's screens in (YL-108, one product at a time)", () => {
  it("LifeOS shows its three screens, Braavolabs shows nothing at all, in 14 languages", () => {
    expect(readyScreens("lifeos").map((s) => s.id)).toEqual(["today", "focus", "health-score"]);
    expect(readyScreens("braavolabs")).toEqual([]);
    for (const locale of SUPPORTED_LOCALES) {
      const m = messages(locale).productScreens;
      const lifeos = view("lifeos", locale);
      const imgs = [...lifeos.querySelectorAll("img")];
      expect(imgs, locale).toHaveLength(3);
      expect(imgs.map((i) => i.getAttribute("alt")), locale).toEqual([m.lifeosToday, m.lifeosFocus, m.lifeosHealth]);
      expect(lifeos.textContent, locale).toContain(m.caption);
      // the box is reserved by the picture's own size, so nothing jumps; phone two columns, desktop three
      for (const img of imgs) {
        expect(img.getAttribute("width"), locale).toBe("1206");
        expect(img.getAttribute("height"), locale).toBe("2622");
        expect(img.getAttribute("style"), locale).toContain("aspect-ratio");
        expect(img.className, locale).toMatch(/h-auto w-full/);
      }
      expect(lifeos.querySelector("ul")!.className, locale).toMatch(/grid-cols-2 .*sm:grid-cols-3/);
      cleanup();
      // no frame, no heading, no "coming soon": the whole section is simply not there
      expect(view("braavolabs", locale).innerHTML, locale).toBe("");
      cleanup();
    }
  });

  it("no text in the screens component or its 14 languages promises screens that are not there", () => {
    const source = readFileSync(path.join(ROOT, "src/components/projects/ProductScreens.tsx"), "utf8");
    expect(source).not.toMatch(/soon|coming|placeholder|yakında/i);
    for (const locale of SUPPORTED_LOCALES) expect(Object.keys(messages(locale).productScreens).sort(), locale).toEqual([...SCREEN_SLOTS.map((s) => s.altKey), "caption"].sort());
  });

  it("the press page shows LifeOS cards only, with the screen sentence, and stays off", () => {
    expect(pressPageEnabled()).toBe(false);
    expect(pressScreens().map((s) => s.slug)).toEqual(["lifeos", "lifeos", "lifeos"]);
    for (const locale of SUPPORTED_LOCALES) {
      const m = messages(locale).productScreens;
      const out = renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: true, screenAlts: { lifeosToday: m.lifeosToday, lifeosFocus: m.lifeosFocus, lifeosHealth: m.lifeosHealth } })).replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
      expect(out.match(/\/projects\/lifeos\/screens\/[a-z-]+\.png" download/g), locale).toHaveLength(3);
      expect(out, locale).not.toContain("/projects/braavolabs/screens/");
      expect(out, locale).toContain(PRESS_TEXTS[locale].screenNote);
    }
  });
});
