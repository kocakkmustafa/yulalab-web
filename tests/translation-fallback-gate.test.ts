import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 }); // each case spawns tsx + parses the whole src tree

// WEB-10c-AI: verify-translations must reject a secondary-locale value that is still the English source
// (unless technical or allowlisted) and must reject stale allowlist entries. The script reads catalogues from
// process.cwd(), so we run it against a throwaway copy of messages/ + src/ + the allowlist.
const repo = path.resolve(import.meta.dirname, "..");
let sandbox = "";

function run(cwd: string) {
  return spawnSync(process.execPath, ["--import", "tsx", path.join(repo, "scripts/verify-translations.ts")], { cwd, encoding: "utf8", timeout: 60_000 });
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

beforeAll(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "verify-translations-"));
  fs.cpSync(path.join(repo, "messages"), path.join(sandbox, "messages"), { recursive: true });
  fs.cpSync(path.join(repo, "src"), path.join(sandbox, "src"), { recursive: true });
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(sandbox, "node_modules"), "dir"); // `--import tsx` resolves from cwd
  fs.mkdirSync(path.join(sandbox, "scripts"));
  fs.copyFileSync(path.join(repo, "scripts/translation-same-as-en.json"), path.join(sandbox, "scripts/translation-same-as-en.json"));
});
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

// YL-110: on the day of the move the address goes into this file, in all 14 languages, and must not stop the build.
describe("the address of the release", () => {
  const file = "src/data/legal-places.ts";
  const filled = (texts: Record<string, string>) => {
    const original = fs.readFileSync(path.join(sandbox, file), "utf8");
    // Empty until the day of the move, then the real one: both are written over here.
    const place = /= \{ line1: (?:null|\{[^{}]*\}) \};/;
    expect(original).toMatch(place);
    fs.writeFileSync(path.join(sandbox, file), original.replace(place, () => `= { line1: ${JSON.stringify(texts)} };`));
    const result = run(sandbox);
    fs.writeFileSync(path.join(sandbox, file), original);
    return { status: result.status, issues: JSON.parse(result.stdout).issues as string[] };
  };
  const all = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, "Made-up Street 1"]));

  it("is complete in its own file: no second translation is asked for", () => {
    expect(filled(all)).toEqual({ status: 0, issues: [] });
  });
  it("stops with one language empty, and with an open mark", () => {
    expect(filled({ ...all, pl: " " })).toMatchObject({ status: 1, issues: expect.arrayContaining([expect.stringContaining(`"Made-up Street 1" in ${file}`)]) });
    expect(filled({ ...all, pl: "[address]" })).toMatchObject({ status: 1, issues: [expect.stringContaining(`${file}: open mark in`)] });
  });
});

describe("open marks in legal text (YL-073)", () => {
  // Made-up sentences: the build must stop while anything in a legal text is still to be written.
  it.each([
    ["privacy/motion", "src/app/[locale]/privacy/motion/page.tsx"],
    ["account deletion", "src/app/[locale]/delete-account/motion/page.tsx"],
    ["terms", "src/app/[locale]/terms/page.tsx"],
    ["consent page", "src/data/motion-consent-copy.ts"],
  ])("stops for one in the source: %s", (_name, relative) => {
    const file = path.join(sandbox, relative);
    const original = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, `${original}\nexport const madeUp = "A made-up sentence. [Open point.]";\n`);
    const result = run(sandbox);
    fs.writeFileSync(file, original);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${relative}: open mark in`);
  });

  // A bracket glued to a word looks like a style class; in shown text it still counts. One run for all of them.
  it("stops for one glued to other text, in every kind of shown text", () => {
    const terms = "src/app/[locale]/terms/page.tsx";
    const madeUp = [
      [terms, 'export const a = (locale: string) => text(locale, "Dayanak:[avukat]", "Basis:[one]");', "Basis:[one]"],
      [terms, "export const B = () => <p>Basis:[two]</p>;", "Basis:[two]"],
      [terms, "export const c = (name: string) => `${name} [point three]`;", "[point three]"],
      ["src/data/company.ts", 'export const d = "Basis:[four]";', "Basis:[four]"],
      ["src/data/motion-store-names.ts", 'export const e = "{[point five]}";', "{[point five]}"],
    ];
    const originals = new Map(madeUp.map(([relative]) => [relative, fs.readFileSync(path.join(sandbox, relative), "utf8")]));
    for (const [relative, line] of madeUp) fs.appendFileSync(path.join(sandbox, relative), `\n${line}\n`);
    const result = run(sandbox);
    for (const [relative, original] of originals) fs.writeFileSync(path.join(sandbox, relative), original);
    expect(result.status).toBe(1);
    const { issues } = JSON.parse(result.stdout) as { issues: string[] };
    for (const [relative, , words] of madeUp) expect(issues).toContain(`${relative}: open mark in ${JSON.stringify(words)}`);
  });

  it("stops for one in a translation only", () => {
    const file = path.join(sandbox, "messages/content-ja.json");
    const original = fs.readFileSync(file, "utf8");
    const content = JSON.parse(original);
    const key = "Request deletion without the app";
    expect(content[key]).toBeTypeOf("string");
    content[key] += "【未定】";
    writeJson(file, content);
    const result = run(sandbox);
    fs.writeFileSync(file, original);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ja: open mark in the translation of");
  });
});

describe("EN-fallback gate in verify-translations", () => {
  it("passes on the committed catalogues and allowlist", () => {
    const result = run(sandbox);
    expect(result.stderr + result.stdout).toContain('"issues": []');
    expect(result.status).toBe(0);
  });

  it("flags a message that regressed to its English source", () => {
    const en = readJson(path.join(sandbox, "messages/en.json"));
    const ja = readJson(path.join(sandbox, "messages/ja.json"));
    const original = ja.contact.title;
    expect(original).not.toBe(en.contact.title);
    ja.contact.title = en.contact.title;
    writeJson(path.join(sandbox, "messages/ja.json"), ja);
    const result = run(sandbox);
    ja.contact.title = original;
    writeJson(path.join(sandbox, "messages/ja.json"), ja);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ja: contact.title is an untranslated English fallback");
  });

  it("flags a content phrase that regressed to its English key", () => {
    const file = path.join(sandbox, "messages/content-de.json");
    const content = readJson(file);
    const key = Object.keys(content).find((k) => /[A-Za-z]{4,} [A-Za-z]{4,} [A-Za-z]{4,}/.test(k) && content[k] !== k)!;
    const original = content[key];
    content[key] = key;
    writeJson(file, content);
    const result = run(sandbox);
    content[key] = original;
    writeJson(file, content);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("de: content");
    expect(result.stdout).toContain("is an untranslated English fallback");
  });

  it("flags an allowlist entry for a key that does not exist (typo) and a source locale", () => {
    const file = path.join(sandbox, "scripts/translation-same-as-en.json");
    const allow = readJson(file);
    const original = JSON.parse(JSON.stringify(allow));
    allow.de.messages.push("no.such.key");
    allow.tr = { messages: ["contact.title"], content: [] };
    writeJson(file, allow);
    const result = run(sandbox);
    writeJson(file, original);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("de: stale same-as-English allowlist entry no.such.key");
    expect(result.stdout).toContain("tr: allowlist names an unsupported or source locale");
  });

  it("flags a stale allowlist entry whose value is no longer English", () => {
    const file = path.join(sandbox, "scripts/translation-same-as-en.json");
    const allow = readJson(file);
    const original = JSON.parse(JSON.stringify(allow));
    allow.ja.messages.push("contact.title");
    writeJson(file, allow);
    const result = run(sandbox);
    writeJson(file, original);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ja: stale same-as-English allowlist entry contact.title");
  });
});
