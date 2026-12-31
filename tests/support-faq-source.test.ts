import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { helpAnchor, supportProductFaq } from "@/data/support-faq";

/**
 * YL-028: the Ostinato answers on /support agree with Ostinato's own FAQ source.
 *
 * tests/fixtures/ostinato-faq.source.md is an extract of docs/support/FAQ.md of the Ostinato app: the statements our
 * answers rest on, and a hash per section; its head names the commit. Renew it after that file changes, or before a new
 * Ostinato version goes to the store:
 *   node scripts/renew-ostinato-faq.mjs <path to a clone of the Ostinato app> <commit>
 * Then run this test. Every statement (split at . ; :) of an answer must stand in the source section it belongs to, in
 * Turkish and in English; there are no statements in our own words. The Ostinato answers describe version 2.0; see
 * docs/operations/help-questions.md.
 */
const copy = readFileSync(new URL("./fixtures/ostinato-faq.source.md", import.meta.url), "utf8");

type Lang = "en" | "tr";
const plain = (s: string) => s.replace(/[“”]/g, '"').replace(/[’]/g, "'").replace(/\s+/g, " ").toLowerCase().trim();
const sections = new Map(
  copy.split(/^## /m).slice(1).map((part) => {
    const kept = (tag: string) => [...part.matchAll(new RegExp(`^- ${tag}: (.*)$`, "gm"))].map((m) => plain(m[1])).join("\n");
    return [Number.parseInt(part, 10), { en: kept("EN"), tr: kept("TR") }] as const;
  }),
);

/** Our question id → number of the source section. */
const SECTION_OF: Record<string, number> = {
  courses: 1, download: 2, teaches: 3, membership: 4, restore: 5, cancel: 6, audio: 8, "not-heard": 9, camera: 10,
  languages: 11, "sign-in": 12, "delete-account": 13, progress: 15, tuner: 16, "crash-reports": 18,
};

/** Source sections that are not a question on the page: 0 is the line on opening Settings, 7 and 14 are not asked here, 17 is the page itself. */
const NOT_A_QUESTION = [0, 7, 14, 17];
/** Answers that begin with section 0, as the source asks where answers are shown one by one. */
const WITH_SETTINGS_LINE = [5, 9, 12, 13];

/** Whole words only: a short statement such as "no" must not be found inside "not". */
const holds = (source: string, statement: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${statement.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(source);
const statements = (answer: string) => plain(answer).split(/[.;:](?:\s|$)/).map((s) => s.trim()).filter(Boolean);
const ostinato = supportProductFaq().find((product) => product.slug === "ostinato")!;

describe("Ostinato answers against its own FAQ source", () => {
  it("accounts for every source section and every question on the page", () => {
    const used = [...Object.values(SECTION_OF), ...NOT_A_QUESTION].sort((a, b) => a - b);
    expect(used).toEqual([...sections.keys()]);
    expect(Object.keys(SECTION_OF).sort()).toEqual(ostinato.items.map((item) => item.id).sort());
  });

  describe.each(ostinato.items.map((item) => [helpAnchor("ostinato", item.id), item] as const))("%s", (_anchor, item) => {
    it.each(["en", "tr"] as const)("says nothing the source does not say (%s)", (lang) => {
      const section = SECTION_OF[item.id];
      const source = [...(WITH_SETTINGS_LINE.includes(section) ? [sections.get(0)![lang]] : []), sections.get(section)![lang]].join("\n");
      expect(statements(item.answer[lang]).filter((s) => !holds(source, s))).toEqual([]);
    });
  });
});

describe("the renewal script", () => {
  it("compares whole answers: a statement in a second paragraph is found, and a change there is named", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "faq-"));
    try {
      mkdirSync(path.join(dir, "site/scripts"), { recursive: true });
      mkdirSync(path.join(dir, "site/tests/fixtures"), { recursive: true });
      mkdirSync(path.join(dir, "app/docs/support"), { recursive: true });
      cpSync("scripts/renew-ostinato-faq.mjs", path.join(dir, "site/scripts/renew-ostinato-faq.mjs"));
      const extract = path.join(dir, "site/tests/fixtures/ostinato-faq.source.md");
      writeFileSync(extract, `at \`${"0".repeat(40)}\`\n\n## 1\nsha256: ${"0".repeat(64)}\n- EN: Second one.\n- TR: İkinci.\n`);
      const app = path.join(dir, "app");
      const git = (...args: string[]) => execFileSync("git", ["-C", app, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
      const commit = (last: string) => {
        writeFileSync(path.join(app, "docs/support/FAQ.md"), `# FAQ\n\n## 1. A question\n\n**EN.** First one.\n\nSecond one.${last}\n\n**TR.** Birinci.\n\nİkinci.\n\nSource: \`x\`\n`);
        git("add", ".");
        git("commit", "-qm", "faq");
      };
      const renew = () => execFileSync("node", [path.join(dir, "site/scripts/renew-ostinato-faq.mjs"), app, "HEAD"], { encoding: "utf8", stdio: "pipe" });
      git("init", "-q");
      commit("");
      renew();
      const first = readFileSync(extract, "utf8");
      commit(" Third one.");
      expect(renew()).toContain("text changed, read again: 1");
      expect(readFileSync(extract, "utf8")).not.toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
