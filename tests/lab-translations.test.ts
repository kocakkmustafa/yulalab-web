import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

/**
 * WEB-P2-01d: the Lab's own key set, named, so the repo-wide fallback gate
 * (scripts/verify-translations.ts) cannot quietly stop covering it. In all
 * fourteen locales a Lab message equal to its English source is allowed only
 * when it is on the same-as-English allowlist (proper nouns, loanwords).
 */
const LAB_NAMESPACES = ["labDemos", "lifeosDemo", "ostinatoDemo", "braavolabsRunDemo", "braavolabsDemo"] as const;
const root = process.cwd();
const readJson = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const leaves = (value: unknown, prefix: string): Record<string, string> =>
  typeof value === "string"
    ? { [prefix]: value }
    : Object.assign({}, ...Object.entries(value as object).map(([k, v]) => leaves(v, `${prefix}.${k}`)));
const labKeys = (cat: Record<string, unknown>) =>
  Object.assign({}, ...LAB_NAMESPACES.map((ns) => leaves(cat[ns], ns))) as Record<string, string>;
const technical = (v: string) => !/[A-Za-z]/.test(v.replace(/\{[^{}]+\}/g, ""));
const allow = readJson("scripts/translation-same-as-en.json") as Record<string, { messages?: string[]; content?: string[] }>;
const secondary = SUPPORTED_LOCALES.filter((l) => l !== "tr" && l !== "en");

/**
 * English phrases the Lab page itself passes to `text(locale, tr, en)` (WEB-015).
 * Read from the syntax tree, not a regex: every `text(...)` call must resolve to a
 * literal (string, template without substitutions, or `CONST.en` of a top-level
 * object literal). A call that does not resolve is reported by line, so a new
 * call written in another shape can no longer drop out of the catalogue check
 * without anyone noticing.
 */
const pageFile = path.join(root, "src/app/[locale]/lab/page.tsx");
const pageAst = ts.createSourceFile(pageFile, fs.readFileSync(pageFile, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const literalOf = (node: ts.Node | undefined): string | null =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
/** Top-level `const NAME = { key: "literal", … }` objects (TITLE, LEDE), by name and key. */
const constObjects = new Map<string, Map<string, string>>();
for (const statement of pageAst.statements) {
  if (!ts.isVariableStatement(statement)) continue;
  for (const decl of statement.declarationList.declarations) {
    const init = decl.initializer && ts.isAsExpression(decl.initializer) ? decl.initializer.expression : decl.initializer;
    if (!ts.isIdentifier(decl.name) || !init || !ts.isObjectLiteralExpression(init)) continue;
    const fields = new Map<string, string>();
    for (const prop of init.properties) {
      const value = ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? literalOf(prop.initializer) : null;
      if (value !== null && ts.isPropertyAssignment(prop)) fields.set((prop.name as ts.Identifier | ts.StringLiteral).text, value);
    }
    constObjects.set(decl.name.text, fields);
  }
}
const collectedPhrases: string[] = [];
const unresolvedCalls: string[] = [];
const visit = (node: ts.Node): void => {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "text") {
    const arg = node.arguments[2];
    const phrase =
      literalOf(arg) ??
      (arg && ts.isPropertyAccessExpression(arg) && ts.isIdentifier(arg.expression) && arg.name.text === "en"
        ? (constObjects.get(arg.expression.text)?.get("en") ?? null)
        : null);
    if (phrase === null) unresolvedCalls.push(`line ${pageAst.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    else collectedPhrases.push(phrase);
  }
  ts.forEachChild(node, visit);
};
visit(pageAst);
const pagePhrases = [...new Set(collectedPhrases)];

describe("lab translations (14 locales)", () => {
  const en = labKeys(readJson("messages/en.json"));

  it("names a non-trivial Lab key set and covers every supported locale", () => {
    expect(Object.keys(en).length).toBeGreaterThan(100);
    expect(SUPPORTED_LOCALES).toHaveLength(14);
    expect(secondary).toHaveLength(12);
    expect(pagePhrases.length).toBeGreaterThanOrEqual(9);
  });

  it("reads every text() call on the Lab page (none is skipped silently)", () => {
    expect(unresolvedCalls).toEqual([]);
    expect(collectedPhrases.length).toBeGreaterThan(0);
  });

  it.each(secondary)("%s: no Lab message falls back to English unless allow-listed", (locale) => {
    const actual = labKeys(readJson(`messages/${locale}.json`));
    expect(Object.keys(actual).sort()).toEqual(Object.keys(en).sort());
    const allowed = new Set(allow[locale]?.messages ?? []);
    const fallbacks = Object.entries(en)
      .filter(([k, v]) => v.trim() && !technical(v) && actual[k] === v && !allowed.has(k))
      .map(([k]) => k);
    expect(fallbacks).toEqual([]);
    // an allow-listed Lab key must really be equal to English (no stale entries)
    for (const k of allowed) if (LAB_NAMESPACES.some((ns) => k.startsWith(`${ns}.`))) expect(actual[k], k).toBe(en[k]);
  });

  it.each(secondary)("%s: Lab page phrases are translated in the content catalogue", (locale) => {
    const content = readJson(`messages/content-${locale}.json`) as Record<string, string>;
    const allowed = new Set(allow[locale]?.content ?? []);
    const bad = pagePhrases.filter(
      (p) => !(typeof content[p] === "string" && content[p].trim()) || (content[p] === p && !technical(p) && !allowed.has(p)),
    );
    expect(bad).toEqual([]);
  });

  it("tr and en catalogues carry the same Lab keys", () => {
    expect(Object.keys(labKeys(readJson("messages/tr.json"))).sort()).toEqual(Object.keys(en).sort());
  });
});
