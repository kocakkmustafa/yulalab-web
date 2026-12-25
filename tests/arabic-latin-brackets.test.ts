import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * YL-104: Latin words in brackets inside an Arabic text, such as "(Choreia · Lissom)", stand between U+2066 and U+2069.
 * Without the pair a bracket moves to the wrong end when the line breaks inside the brackets. One word alone cannot break.
 * The words of the legal pages change only together with a version of their page, so they are not read here.
 */
const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const BRACKETS = /(.?)(\([^()؀-ۿ]*[A-Za-z][^()؀-ۿ]*\))(.?)/gs;
const loose = (text: string) =>
  /[؀-ۿ]/.test(text)
    ? [...text.matchAll(BRACKETS)]
        .filter(([, before, inside, after]) => /\s/.test(inside!) && !(before === "⁦" && after === "⁩"))
        .map(([, , inside]) => inside)
    : [];

const legal = readdirSync(path.join(root, "src/app/[locale]"), { recursive: true, encoding: "utf8" })
  .filter((file) => /^(privacy|terms)\b.*\.tsx$/.test(file))
  .map((file) => read(`src/app/[locale]/${file}`))
  .join("\n");
/** The whole English sentence, in quotes, in the source of a legal page. */
const isLegal = (english: string) => legal.includes(JSON.stringify(english));

type Tree = string | { [key: string]: Tree };
const entries = (tree: Tree, key = ""): [string, string][] =>
  typeof tree === "string" ? [[key, tree]] : Object.entries(tree).flatMap(([name, value]) => entries(value, name));

describe("Latin words in brackets in Arabic texts", () => {
  it("finds a loose pair and lets the others pass", () => {
    expect(loose("تطبيقات ‏(Choreia · Lissom)؟")).toEqual(["(Choreia · Lissom)"]);
    expect(loose("(Choreia · Lissom)؟ نعم")).toHaveLength(1);
    expect(loose("تطبيقات ⁦(Choreia · Lissom) نعم")).toHaveLength(1);
    expect(loose("تطبيقات ⁦(Choreia · Lissom)⁩؟")).toEqual([]);
    expect(loose("الترخيص (EULA) (شيفرة Git)")).toEqual([]);
  });

  it("messages/ar.json has no loose pair", () => {
    const all = entries(JSON.parse(read("messages/ar.json")));
    expect(all.length).toBeGreaterThan(100);
    expect(all.flatMap(([, text]) => loose(text))).toEqual([]);
  });

  it("messages/content-ar.json has no loose pair outside the legal pages", () => {
    const all = entries(JSON.parse(read("messages/content-ar.json")));
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter(([english]) => !isLegal(english)).flatMap(([, text]) => loose(text))).toEqual([]);
  });
});
