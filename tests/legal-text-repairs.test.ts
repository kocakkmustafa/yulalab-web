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
