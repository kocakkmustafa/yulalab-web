import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getProjectBySlug } from "@/data/projects";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

const project = getProjectBySlug("ostinato");
if (!project) throw new Error("ostinato project missing");

const freeFeature = project.features.find((f) => f.title.en === "Free part");
const STALE = /1[–-]12|ilk 8|first 8|first eight/i;
const FREE_PART = {
  tr: "İlk seviyeler ücretsiz, hesap ve kamera gerekmez. İlerledikçe bazı dersleri mikrofonla geçmen gerekir.",
  en: "The first levels are free, with no account or camera. As you go on, you need the microphone to pass some lessons.",
};

describe("Ostinato free-lesson copy matches app (guitar L1 = 39, ear L1 = 24; lesson counts exclude the section test)", () => {
  it("has a Free part feature", () => {
    expect(freeFeature).toBeDefined();
  });

  for (const lang of ["tr", "en"] as const) {
    it(`short (${lang}) states 39 + 24 and no stale ranges`, () => {
      const text = project.short[lang];
      expect(text).toContain("39");
      expect(text).toContain("24");
      expect(text).not.toMatch(STALE);
    });

    it(`description (${lang}) states 39 + 24 and no stale ranges`, () => {
      const text = project.description[lang];
      expect(text).toContain("39");
      expect(text).toContain("24");
      expect(text).not.toMatch(STALE);
    });

    it(`Free part feature (${lang}) is the agreed text, with no hand-typed count`, () => {
      expect(freeFeature!.description[lang]).toBe(FREE_PART[lang]);
    });
  }

  it("every content locale catalogue translates the Free part text and drops the stale key", () => {
    const en = freeFeature!.description.en;
    for (const locale of SUPPORTED_LOCALES) {
      if (locale === "tr" || locale === "en") continue;
      const file = path.join(process.cwd(), "messages", `content-${locale}.json`);
      const cat = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>;
      expect(cat[en], locale).toBeTruthy();
      expect(cat[en], `${locale} still English`).not.toBe(en);
      expect(cat[en], locale).not.toMatch(/\d/);
      for (const key of Object.keys(cat)) expect(key, locale).not.toMatch(STALE);
    }
  });
});
