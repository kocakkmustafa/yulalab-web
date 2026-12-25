import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * YL-029: an arrow that says "back" or "on" points the other way in Arabic. A letter arrow does not turn by itself: in a
 * component it stands in a span that is mirrored right to left, in an Arabic text it is written the other way round.
 */
const root = path.resolve(import.meta.dirname, "..");
const files = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx") && !file.includes("prototype"));

/** An arrow at the start of a line of page text, or right after a tag that does not mirror it. */
const bare = (source: string) =>
  source.split("\n").filter((line) => /^\s*[←→]\s/.test(line) || (/<(?:span|\w*Link|a)\b[^>]*>\s*[←→]/.test(line) && !line.includes("rtl:-scale-x-100")));

const texts = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(texts) : [];

describe("arrows follow the reading direction", () => {
  it("finds a bare arrow and lets a mirrored one pass", () => {
    expect(bare('  ← {text(locale, "Gizlilik", "Privacy")}')).toHaveLength(1);
    expect(bare("<span aria-hidden>→</span>")).toHaveLength(1);
    expect(bare('<span aria-hidden className="inline-block rtl:-scale-x-100">←</span> {t("back")}')).toEqual([]);
  });

  it("no component writes a bare arrow", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.flatMap((file) => bare(readFileSync(path.join(root, "src", file), "utf8")).map((line) => `${file}: ${line.trim().slice(0, 80)}`))).toEqual([]);
  });

  it.each(["ar", "content-ar"])("messages/%s.json has no arrow to the right", (name) => {
    expect(texts(JSON.parse(readFileSync(path.join(root, `messages/${name}.json`), "utf8"))).filter((text) => text.includes("→"))).toEqual([]);
  });
});
