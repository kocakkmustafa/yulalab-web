import { describe, expect, it } from "vitest";
import published from "../messages/content-id.json";
import source from "@/data/legal-text.json";

// Repairs made on the published page that a later rewrite of the same paragraph must not undo.
describe("repaired wording stays repaired", () => {
  it("says in Indonesian that a left-over recording is cleared on opening a lesson again, not the next one", () => {
    const variants = source.paragraphs["motion.recording"];
    expect(variants.length).toBeGreaterThan(0);
    for (const { text } of variants) {
      expect(text.id).toContain("membuka pelajaran lagi");
      expect(text.id).not.toContain("membuka pelajaran berikutnya");
    }
  });

  it("says the same in the paragraph the Motion privacy page shows today", () => {
    const shown = Object.entries(published as Record<string, string>).filter(([english]) => english.startsWith("Camera coaching is disabled in this release;") && english.includes("Listen to my own recording"));
    expect(shown.length).toBeGreaterThan(0);
    for (const [, indonesian] of shown) {
      expect(indonesian).toContain("membuka pelajaran lagi");
      expect(indonesian).not.toContain("membuka pelajaran berikutnya");
    }
  });
});

// Joined from two approved rewrites of one paragraph: each sentence stands once, and none says the opposite of another.
describe("joined paragraphs say each thing once", () => {
  it("does not repeat a sentence in any language", () => {
    for (const key of ["terms.trial", "motion.recording"] as const) {
      for (const { text } of source.paragraphs[key]) {
        for (const [locale, paragraph] of Object.entries(text)) {
          const sentences = paragraph.split(/(?<=[.!?。！？।؟])\s*/u).filter(Boolean);
          expect(sentences.filter((sentence, i) => sentences.indexOf(sentence) !== i), `${key} ${locale}`).toEqual([]);
        }
      }
    }
  });

  it("names which lessons are free once in Japanese", () => {
    for (const { text } of source.paragraphs["terms.trial"]) expect(text.ja.split("無料かはアプリに表示されます").length - 1).toBe(1);
  });

  it("does not say in German that the courses need no camera permission where it says the camera can be turned on", () => {
    const variants = source.paragraphs["motion.recording"];
    const camera = variants.filter((variant) => "when" in variant);
    expect(camera.length).toBe(1);
    expect(camera[0].text.de).not.toContain("keine Kameraberechtigung");
    for (const variant of variants.filter((other) => !camera.includes(other))) expect(variant.text.de).toContain("keine Kameraberechtigung");
  });
});
