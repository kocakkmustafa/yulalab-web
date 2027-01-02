import { describe, expect, it } from "vitest";
import published from "../messages/content-id.json";

// A repair made on the published page that a later rewrite of the same paragraph must not undo.
describe("the Indonesian recording paragraph the Motion privacy page shows", () => {
  it("says a left-over recording is cleared on opening a lesson again, not the next one", () => {
    const shown = Object.entries(published as Record<string, string>).filter(([english]) => english.startsWith("Camera coaching is disabled in this release;") && english.includes("Listen to my own recording"));
    expect(shown.length).toBeGreaterThan(0);
    for (const [, indonesian] of shown) {
      expect(indonesian).toContain("membuka pelajaran lagi");
      expect(indonesian).not.toContain("membuka pelajaran berikutnya");
    }
  });
});
