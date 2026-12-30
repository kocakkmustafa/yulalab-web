// Compares tests/fixtures/ostinato-faq.source.md with Ostinato's own FAQ source and renews it (YL-028).
//
//   node scripts/renew-ostinato-faq.mjs <path to a clone of the Ostinato app> <commit>
//
// The file holds an extract, not the whole source: per numbered section a hash of its Turkish and English answer and the
// statements our answers on /support rest on. The source is written for the app's main branch and may be ahead of the
// store, so the rest stays in its own repository. This script only reads that clone.
//
// It names every section whose text changed, every new or missing section, and every kept statement the source no longer
// holds. With such a statement nothing is written: read the section, correct the answer in src/data/support-faq.ts and the
// statement in the extract, and run this again. Otherwise the new commit and hashes are written.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [repo, commit] = process.argv.slice(2);
if (!repo || !commit) {
  console.error("usage: node scripts/renew-ostinato-faq.mjs <path to a clone of the Ostinato app> <commit>");
  process.exit(2);
}
const file = new URL("../tests/fixtures/ostinato-faq.source.md", import.meta.url);
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const sha = git("rev-parse", "--verify", `${commit}^{commit}`).trim();

const source = new Map();
for (const part of git("show", `${sha}:docs/support/FAQ.md`).split(/^## /m).slice(1)) {
  // The line above the questions on how to open Settings is kept as section 0.
  const number = /^(\d+)\. /.exec(part)?.[1] ?? (part.startsWith("How to open Settings") ? "0" : null);
  if (number === null) continue;
  // An answer may have several paragraphs and lists: it runs to the next answer or to the maintainers' `Source:` line.
  const answer = (tag) => {
    const found = new RegExp(`^\\*\\*${tag}\\.\\*\\* ([\\s\\S]*?)(?=^\\*\\*[A-Z]{2}\\.\\*\\* |^Source:|(?![\\s\\S]))`, "m").exec(part);
    if (!found) throw new Error(`section ${number} has no ${tag} answer`);
    return found[1].trim();
  };
  const [EN, TR] = [answer("EN"), answer("TR")];
  source.set(number, { EN, TR, hash: createHash("sha256").update(`${EN}\n${TR}`).digest("hex") });
}
if (source.size === 0) throw new Error("no numbered sections found: did the source file change its form?");

const old = readFileSync(file, "utf8");
const stamp = /at `[0-9a-f]{40}`/;
if (!stamp.test(old)) throw new Error("the head of the extract names no commit: write it as at `<40 characters>`");
const lost = [];
const changed = [];
const seen = new Set();
const next = old
  .replace(stamp, `at \`${sha}\``)
  .replace(/(?<=^|\n)## (\d+)\nsha256: ([0-9a-f]{64})\n((?:- (?:EN|TR): .*(?:\n|$))*)/g, (block, number, hash, kept) => {
    seen.add(number);
    const now = source.get(number);
    if (!now) {
      lost.push(`section ${number} is gone`);
      return block;
    }
    for (const [, tag, statement] of kept.matchAll(/^- (EN|TR): (.*)$/gm)) {
      if (!now[tag].includes(statement)) lost.push(`section ${number} ${tag}: ${statement}`);
    }
    if (now.hash !== hash) changed.push(number);
    return `## ${number}\nsha256: ${now.hash}\n${kept}`;
  });
const added = [...source.keys()].filter((number) => !seen.has(number));

if (changed.length) console.log(`text changed, read again: ${changed.join(", ")}`);
if (added.length) console.log(`new sections, add them to the extract and to tests/support-faq-source.test.ts: ${added.join(", ")}`);
if (lost.length || added.length) {
  for (const line of lost) console.error(`no longer in the source: ${line}`);
  console.error("nothing written");
  process.exit(1);
}
writeFileSync(file, next);
console.log(`the extract holds at ${sha}`);
