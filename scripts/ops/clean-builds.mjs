#!/usr/bin/env node
/**
 * YL-084: is the output repeatable? The same commit is built twice from nothing and compared file by file. No network of
 * ours, no secret, no deploy. docs/operations/final-candidate.md, .github/workflows/clean-builds.yml
 *
 *   node scripts/ops/clean-builds.mjs build             the production output, as a copy that is only compared
 *   node scripts/ops/clean-builds.mjs strip <folder>    the same output with the values of NAMED taken out, for the comparison
 *   node scripts/ops/clean-builds.mjs compare <a> <b>   two such folders: SAME or DIFFERENT, every file named
 *   node scripts/ops/clean-builds.mjs prove <a> <b>     puts faults into <b>, one after the other: each must be found
 *
 * Exit 0 same, 1 different or refused, 2 wrong use. NAMED is the closed list of what may differ, each with its cause. Anything
 * else is red. A new line there is a reviewed change: first ask whether the difference can be made repeatable.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { differences, listOutput, namesIn, sha256 } from "./output-files.mjs";

const NEXT = "server-functions/default/.next";
const preview = (key) => (text) => JSON.parse(text).preview?.[key];

/**
 * `file` + `read`: where the build writes the value; it is then taken out wherever it stands. `form`: what it must look like, so
 * that a short or empty value can never blank out something else. `only`: a time, taken out only in these files and once in each.
 */
export const NAMED = Object.freeze([
  { id: "build id", cause: "Next draws a new name for every build; it stands in folder names and in every page", file: `${NEXT}/BUILD_ID`, read: (t) => t.trim(), form: /^[\w-]{21}$/ },
  { id: "preview id", cause: "Next draws a new key for its preview mode, which the site does not use", file: `${NEXT}/prerender-manifest.json`, read: preview("previewModeId"), form: /^[0-9a-f]{32}$/ },
  { id: "preview signing key", cause: "the same", file: `${NEXT}/prerender-manifest.json`, read: preview("previewModeSigningKey"), form: /^[0-9a-f]{64}$/ },
  { id: "preview encryption key", cause: "the same", file: `${NEXT}/prerender-manifest.json`, read: preview("previewModeEncryptionKey"), form: /^[0-9a-f]{64}$/ },
  { id: "action key", cause: "Next draws a new key for server actions, of which the site has none", file: `${NEXT}/server/server-reference-manifest.json`, read: (t) => JSON.parse(t).encryptionKey, form: /^[A-Za-z0-9+/]{43}=$/ },
  { id: "build time of the Worker", cause: "OpenNext writes the time of the build", only: /^cloudflare\/init\.js$/, time: /(__BUILD_TIMESTAMP_MS__: ?)(\d{13})(?!\d)/g },
  { id: "build time in /version.json", cause: "`builtAt`, our own statement of when the build was made", only: /^(?:cache\/<build id>\/route-cache\/APP_ROUTE\/[0-9a-f]{64}\/\$\/version\.json\.cache|assets\/version\.json)$/, time: /(\\?"builtAt\\?":\\?")(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)(?=\\?")/g },
]);

const mark = (id) => `<${id}>`;

/** The values this build drew. Throws when one is missing or has another form: then the list is out of date. */
export function drawnValues(output) {
  return NAMED.filter((n) => n.file).map(({ id, file, read, form }) => {
    let value;
    try { value = read(readFileSync(path.join(output, file), "utf8")); } catch { throw new Error(`${id}: ${file} could not be read`); }
    if (typeof value !== "string" || !form.test(value)) throw new Error(`${id}: ${file} does not hold it in the known form`);
    return { id, value };
  });
}

/**
 * Copies `output` to `out/tree` without the NAMED values, and `out/facts.json` beside it: how many files held each, never a value.
 * The copy cannot be deployed: its build has no id. The keys never leave the machine that drew them.
 */
export function strip(output, out, facts) {
  if (existsSync(out)) throw new Error("the folder for the copy exists already");
  const values = drawnValues(output);
  const held = Object.fromEntries(NAMED.map((n) => [n.id, 0]));
  const plain = (name) => values.reduce((s, { id, value }) => s.replaceAll(value, mark(id)), name);
  const place = (name) => {
    const to = path.join(out, "tree", plain(name));
    if (existsSync(to)) throw new Error(`${plain(name)}: two files of one name`);
    mkdirSync(path.dirname(to), { recursive: true });
    return to;
  };
  const { links } = listOutput(output);
  const { files } = namesIn(output);
  for (const name of files) {
    const from = path.join(output, name);
    const bytes = readFileSync(from);
    const here = values.filter(({ value }) => bytes.includes(value));
    const times = NAMED.filter((n) => n.only?.test(plain(name)));
    const to = place(name);
    if (!here.length && !times.length) { copyFileSync(from, to); continue; }
    let text = bytes.toString("latin1"); // one character per byte: nothing else changes
    for (const { id, value } of here) { text = text.replaceAll(value, mark(id)); held[id] += 1; }
    for (const { id, time } of times) {
      if ([...text.matchAll(time)].length !== 1) throw new Error(`${id}: not found once in ${plain(name)}`);
      text = text.replace(time, (_all, before) => `${before}${mark(id)}`);
      held[id] += 1;
    }
    writeFileSync(to, Buffer.from(text, "latin1"));
  }
  for (const [name, target] of Object.entries(links)) symlinkSync(plain(target), place(name));
  for (const [id, count] of Object.entries(held)) if (!count) throw new Error(`${id}: found in no file; the list is out of date`);
  const drawn = sha256(values.map((v) => v.value).join("\n")); // tells two builds apart without showing a key
  writeFileSync(path.join(out, "facts.json"), `${JSON.stringify({ ...facts, drawn, held }, null, 1)}\n`);
  return held;
}

/** The first place where two files part, with a little of both sides. The values of NAMED are out already. */
function firstPlace(a, b) {
  const [x, y] = [readFileSync(a), readFileSync(b)];
  let i = 0;
  while (i < Math.min(x.length, y.length) && x[i] === y[i]) i += 1;
  const show = (bytes) => JSON.stringify(bytes.subarray(Math.max(0, i - 40), i + 60).toString("latin1").replace(/[^\x20-\x7e]/g, "."));
  return `size ${x.length} and ${y.length}, first at byte ${i}: ${show(x)} | ${show(y)}`;
}

/** `{ problems, files, facts }`: empty problems = the same. */
export function compare(a, b) {
  const problems = [];
  const facts = [a, b].map((dir) => JSON.parse(readFileSync(path.join(dir, "facts.json"), "utf8")));
  for (const key of ["commit", "profile", "lockfile", "node", "machine"]) {
    if (!facts[0][key] || facts[0][key] !== facts[1][key]) problems.push(`not comparable: ${key} is not the same on both sides, or not known`);
  }
  if (!facts[0].drawn || facts[0].drawn === facts[1].drawn) problems.push("not comparable: this is one build given twice");
  const lists = [a, b].map((dir) => listOutput(path.join(dir, "tree")));
  const files = Object.keys(lists[0].files).length;
  if (!files) problems.push("not comparable: the first output is empty");
  for (const { name, what } of differences(...lists)) {
    const both = what === "changed" && Object.hasOwn(lists[0].files, name);
    problems.push(`${{ missing: "only in the first", extra: "only in the second", changed: "different" }[what]}: ${name}${both ? ` (${firstPlace(path.join(a, "tree", name), path.join(b, "tree", name))})` : ""}`);
  }
  return { problems, files, links: Object.keys(lists[0].links).length, facts: facts[0] };
}

/**
 * Deliberate faults in `b`, each taken back. Returns what was NOT found. A pair that already differs is no hindrance: each fault goes
 * into a file that is the same on both sides, and must be reported in addition to what was reported before it, nothing more or less.
 */
export function prove(a, b) {
  const tree = path.join(b, "tree");
  const { files } = namesIn(tree);
  const missed = [];
  const known = compare(a, b).problems;
  const lists = [a, b].map((dir) => listOutput(path.join(dir, "tree")));
  const apart = new Set(differences(...lists).map((d) => d.name));
  const same = files.filter((f) => !apart.has(f));
  const page = same.find((f) => /^assets\/.*\.html$/.test(f));
  // YL-093: the server itself lies in late/; handler.mjs only names it.
  const server = same.find((f) => f === "server-functions/default/late/server.mjs") ?? same.find((f) => f === "server-functions/default/handler.mjs") ?? same.find((f) => /^server-functions\/.*\.m?js$/.test(f));
  if (!page || !server) return ["no page or no server file that is the same on both sides, to put a fault into"];
  const expectOnly = (fault, wanted) => {
    const { problems } = compare(a, b);
    const more = problems.filter((p) => !known.includes(p));
    const gone = known.filter((p) => !problems.includes(p));
    if (more.length !== 1 || !more[0].startsWith(wanted) || gone.length) missed.push(`${fault}: expected only "${wanted}", got ${more[0] ?? "nothing new"}${gone.length ? `, and no longer "${gone[0]}"` : ""}`);
  };
  const at = (f) => path.join(tree, f);
  const before = readFileSync(at(server));
  const changed = Buffer.from(before);
  changed[changed.length >> 1] ^= 1;
  writeFileSync(at(server), changed);
  expectOnly("one bit changed", `different: ${server}`);
  writeFileSync(at(server), before);
  renameSync(at(page), path.join(b, "away"));
  expectOnly("one page missing", `only in the first: ${page}`);
  renameSync(path.join(b, "away"), at(page));
  writeFileSync(at("assets/extra.txt"), "x");
  expectOnly("one file more", "only in the second: assets/extra.txt");
  rmSync(at("assets/extra.txt"));
  if (compare(a, b).problems.join("\n") !== known.join("\n")) missed.push("after the faults were taken back the outputs are not as they were before");
  return missed;
}

async function main([mode, ...rest]) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const output = path.join(root, ".open-next");
  if (mode === "build" && !rest.length) {
    const { buildProduction } = await import("../cloudflare-profile.mjs");
    const refused = buildProduction(root, { copy: true });
    if (refused.length) rmSync(output, { recursive: true, force: true });
    for (const p of refused) console.error(`  x ${p}`);
    console.log(refused.length ? `REFUSED (${refused.length})` : "BUILT · a copy to compare, not a candidate");
    return refused.length ? 1 : 0;
  }
  if (mode === "strip" && rest.length === 1) {
    const hash = (f) => sha256(readFileSync(path.join(root, f)));
    const { commit } = JSON.parse(readFileSync(path.join(output, "build-record.json"), "utf8"));
    const held = strip(output, path.resolve(rest[0]), {
      commit, profile: hash("wrangler.production.jsonc"), lockfile: hash("pnpm-lock.yaml"), node: process.version,
      machine: `${process.platform} ${process.arch} ${process.env.ImageOS ?? ""} ${process.env.ImageVersion ?? ""}`.trim(),
    });
    for (const [id, count] of Object.entries(held)) console.log(`${String(count).padStart(5)} files held: ${id}`);
    return 0;
  }
  if (mode === "compare" && rest.length === 2) {
    const { problems, files, links, facts } = compare(...rest);
    const lines = [
      "## Two clean outputs", "", `Commit \`${facts.commit}\`, ${files} files and ${links} links.`, "",
      problems.length ? `**DIFFERENT: ${problems.length}**` : "**SAME**, without the values below.", "",
      ...problems.map((p) => `- ${p.replaceAll("`", "'")}`), ...(problems.length ? [""] : []),
      "| May differ | Cause | Files |", "|---|---|---|", ...NAMED.map((n) => `| ${n.id} | ${n.cause} | ${facts.held[n.id]} |`), "",
    ];
    console.log(lines.join("\n"));
    // The page of the run holds 1 MiB; the log above holds all.
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.length > 300 ? `${lines.slice(0, 300).join("\n")}\n\nThe rest: the log.\n` : lines.join("\n"));
    return problems.length ? 1 : 0;
  }
  if (mode === "prove" && rest.length === 2) {
    const missed = prove(...rest);
    for (const m of missed) console.error(`  x ${m}`);
    console.log(missed.length ? "NOT PROVEN" : "PROVEN · one bit changed, one page missing, one file more: each found, nothing else reported");
    return missed.length ? 1 : 0;
  }
  console.error("usage: node scripts/ops/clean-builds.mjs build | strip <folder> | compare <a> <b> | prove <a> <b>");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
