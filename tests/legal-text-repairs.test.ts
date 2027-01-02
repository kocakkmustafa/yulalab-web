import { describe, expect, it } from "vitest";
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
});
