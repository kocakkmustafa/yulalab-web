// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { ProductScreens, readyScreens } from "@/components/projects/ProductScreens";
import { SCREEN_RECORDS, SCREEN_SLOTS, SCREENS_IN_RELEASE, inReleasedVersion, screenPath, type ScreenRelease } from "@/data/product-screens";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { pressProducts, pressScreens } from "@/lib/press";

/** A product page draws a picture only with the mark "in the released version"; the press page needs the record only. */
afterEach(cleanup);
const ROOT = path.resolve(import.meta.dirname, "..");
const messages = (locale: string) => JSON.parse(readFileSync(path.join(ROOT, "messages", `${locale}.json`), "utf8")) as { productScreens: Record<string, string> };
const drawn = (slug: string, locale = "en") => {
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={messages(locale)}>
      <ProductScreens slug={slug} />
    </NextIntlClientProvider>,
  );
  const found = [...container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
  const html = container.innerHTML;
  cleanup();
  return { found, html };
};
const marks = SCREENS_IN_RELEASE as Record<string, ScreenRelease>;

describe("the mark: in the released version", () => {
  it("every mark belongs to a recorded picture, to the same bytes, and says version, source and day", () => {
    expect(Object.keys(marks).length).toBeGreaterThan(0);
    for (const [file, mark] of Object.entries(marks)) {
      expect(SCREEN_RECORDS[file]?.sha256, file).toBe(mark.sha256);
      // the version the registry read in the store: after a release the pictures are compared anew
      expect(mark.version, file).toBe(pressProducts().find((p) => p.slug === file.split("/")[2])?.version?.value);
      expect(mark.source, file).toMatch(new RegExp(`^${file.split("/")[2]}(-mobile)?@[0-9a-f]{7,40}$`));
      expect(mark.checkedAt, file).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(mark.checkedAt >= SCREEN_RECORDS[file].capturedAt, file).toBe(true);
    }
  });

  it("the product pages draw exactly the marked pictures, in 14 languages, and no trace of another", () => {
    for (const slug of ["lifeos", "braavolabs"]) {
      const slots = SCREEN_SLOTS.filter((s) => s.slug === slug);
      const wanted = slots.map(screenPath).filter((p) => marks[p]);
      for (const locale of SUPPORTED_LOCALES) {
        const { found, html } = drawn(slug, locale);
        expect(found, `${slug} ${locale}`).toEqual(wanted);
        for (const slot of slots.filter((s) => !marks[screenPath(s)])) {
          expect(html, `${locale} ${slot.id}`).not.toContain(`/screens/${slot.id}`);
          expect(html, `${locale} ${slot.id}`).not.toContain(messages(locale).productScreens[slot.altKey]);
        }
      }
    }
  });

  it("a recorded picture leaves the product page with its mark, or when the mark is for other bytes; the press page keeps it", () => {
    const file = Object.keys(marks)[0];
    const slug = file.split("/")[2];
    const before = readyScreens(slug).map(screenPath);
    const kept = marks[file];
    expect(before).toContain(file);
    try {
      delete marks[file];
      expect(inReleasedVersion(file)).toBe(false);
      expect(drawn(slug).found).toEqual(before.filter((p) => p !== file));
      marks[file] = { ...kept, sha256: "0".repeat(64) };
      expect(drawn(slug).found).toEqual(before.filter((p) => p !== file));
      expect(pressScreens().map((s) => s.path)).toContain(file);
    } finally {
      marks[file] = kept;
    }
    expect(readyScreens(slug)).toHaveLength(before.length);
  });

  it("a mark without a record draws nothing", () => {
    const slot = SCREEN_SLOTS.find((s) => SCREEN_RECORDS[screenPath(s)] === undefined);
    if (!slot) return; // every place has its picture
    const file = screenPath(slot);
    try {
      marks[file] = { sha256: "0".repeat(64), version: "1.0.0", source: "lifeos@0123456", checkedAt: "2026-12-27" };
      expect(inReleasedVersion(file)).toBe(false);
      expect(drawn(slot.slug).found).not.toContain(file);
    } finally {
      delete marks[file];
    }
  });
});
