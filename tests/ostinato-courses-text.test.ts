import { fillOstinatoCounts, OSTINATO_COUNTS } from "@/data/ostinato-counts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contentMayEqualEn } from "./helpers/same-as-en";
import { ostinato } from "@/data/projects/ostinato";

const LOCALES = ["ar", "de", "es-419", "fr", "hi", "id", "it", "ja", "ko", "pl", "pt-BR", "zh-Hans"];
const OLD_KEY = "Guitar from first sound to independent playing (60 lessons), and beginner foundations in piano and keyboard (25), ukulele (24), four-string bass (24) and voice (22).";
const courses = ostinato.features[0].description;
const description = ostinato.description;
const filled = (v: { tr: string; en: string }) => ({ tr: fillOstinatoCounts(v.tr), en: fillOstinatoCounts(v.en) });

describe("Ostinato Kurslar maddesi", () => {
  it("çürük sayıları ve uygulamada olmayan kursları içermez", () => {
    for (const t of [courses.tr, courses.en]) {
      expect(t).not.toMatch(/60 (ders|lessons)|\(60/i);
      expect(t).not.toMatch(/ukulele|bas\b|bass|\(24\)|\(22\)|\(25\)/i);
    }
  });

  it("description ile aynı sayıları söyler (dört ve iki seviye; sayılar kopyadan, ADR-002)", () => {
    expect(filled(description).tr).toContain(`dört seviyede ${OSTINATO_COUNTS.gtrLessons} dersle`);
    expect(filled(description).tr).toContain(`iki seviyede ${OSTINATO_COUNTS.earLessons} dersle`);
    expect(filled(courses).tr).toContain(`dört seviyede ${OSTINATO_COUNTS.gtrLessons} dersle`);
    expect(filled(courses).tr).toContain(`iki seviyede ${OSTINATO_COUNTS.earLessons} dersle`);
    expect(filled(description).en).toContain(`${OSTINATO_COUNTS.gtrLessons} lessons across four levels`);
    expect(filled(description).en).toContain(`${OSTINATO_COUNTS.earLessons} lessons across two levels`);
    expect(filled(courses).en).toContain(`${OSTINATO_COUNTS.gtrLessons} lessons across four levels`);
    expect(filled(courses).en).toContain(`${OSTINATO_COUNTS.earLessons} lessons across two levels`);
    for (const t of [filled(description).tr, filled(description).en, filled(courses).tr, filled(courses).en]) {
      expect(t).not.toMatch(/\b(690|676|240)\b/);
    }
  });

  it("description ve short ukulele/bas/piyano kursu açık demez, ücretsiz sayı 39+24 (bölüm testi hariç)", () => {
    for (const t of [ostinato.short.tr, ostinato.short.en, description.tr, description.en]) {
      expect(t).not.toMatch(/ukulele|\bbas\b|bass|\(24\)|\(22\)/i);
    }
    expect(ostinato.short.tr).toContain("39 ders");
    expect(ostinato.short.tr).toContain("24 ders");
    expect(ostinato.short.en).toContain("39 lessons");
    expect(ostinato.short.en).toContain("24 lessons");
  });

  it("satıştaki pakette olmayan şan ve piyanoyu ya da Google Play'i hiçbir yerde anmaz (WEB-011)", () => {
    for (const t of [courses.tr, courses.en, description.tr, description.en, ostinato.short.tr, ostinato.short.en]) {
      expect(t).not.toMatch(/şan|piyano|voice and piano|yakında|coming soon|google play/i);
    }
  });

  it.each(LOCALES)("%s içerik dosyasında eski anahtar yok, yeni anahtar var", (locale) => {
    const raw = readFileSync(join(process.cwd(), "messages", `content-${locale}.json`), "utf8");
    const json = JSON.parse(raw) as Record<string, string>;
    expect(OLD_KEY in json).toBe(false);
    expect(raw).not.toContain("beginner foundations in piano");
    expect(courses.en in json).toBe(true);
    const value = json[courses.en];
    expect(value.trim()).not.toBe("");
    if (!contentMayEqualEn(locale, courses.en)) expect(value).not.toBe(courses.en);
    expect(value).toMatch(/\{gtrLessons[},]/);
    expect(value).toMatch(/\{earLessons[},]/);
    expect(fillOstinatoCounts(value)).toContain(`${OSTINATO_COUNTS.gtrLessons}`);
    expect(fillOstinatoCounts(value)).toContain(`${OSTINATO_COUNTS.earLessons}`);
    expect(value).not.toMatch(/\b(690|676|240)\b/);
    expect(raw.split(JSON.stringify(courses.en) + ":").length - 1).toBe(1);
  });
});
