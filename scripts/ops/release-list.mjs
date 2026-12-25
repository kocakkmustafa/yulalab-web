#!/usr/bin/env node
/**
 * YL-084: the file list of a finished production output, and the check that an output is exactly that list and that the
 * founder signed it. No network, no private key; it changes nothing. docs/operations/final-candidate.md
 *
 *   node scripts/ops/release-list.mjs make <new file> [--rehearsal]
 *   node scripts/ops/release-list.mjs check <list> --expect-sha <commit> --unsigned [--rehearsal]
 *   node scripts/ops/release-list.mjs check <list> --expect-sha <commit> --signature <list>.sig
 *
 * Exit 0 the same (and signed), 1 not, 2 wrong use. `--rehearsal`: also on a commit that is not on main yet; such a list
 * says so itself and is never accepted with a signature.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArtifact, checkBuildRecord, checkSource, NOT_ON_MAIN, PROFILES } from "../cloudflare-profile.mjs";
import { differences, listOutput, sha256 } from "./output-files.mjs";

const WHAT = "file list of yulalab-web";
const OUTPUT = ".open-next";
/** A function: cloudflare-profile.mjs imports this file too, and its names exist only when both are read. */
const profileFile = () => PROFILES.production.file;
const LOCKFILE = "pnpm-lock.yaml";
/** `opennextjs-cloudflare deploy` copies `cache/` to this place just before it uploads. */
const FILLED = "assets/cdn-cgi/_next_cache/";

/** The one public key that counts, reviewed like code. Without it every signature is refused. */
export const SIGNERS = "scripts/ops/release-signers.txt";
export const SIGNER = "yula-lab-release";
export const PURPOSE = "yulalab-release";

const render = ({ rehearsal, commit, build, profile, lockfile, files, links }) =>
  `${JSON.stringify({ what: WHAT, format: 1, rehearsal, commit, build, profile, lockfile, files, links }, null, 1)}\n`;
const hashOf = (root, file) => sha256(readFileSync(path.join(root, file)));
const sourceProblems = (root, rehearsal) => {
  const { problems, head } = checkSource(root);
  return { head, problems: rehearsal ? problems.filter((p) => p !== NOT_ON_MAIN) : problems };
};

/** `{ text, problems }`: the list of the output that lies in this checkout. Refused for anything build-production did not make here. */
export function makeList(root, { rehearsal = false } = {}) {
  const { problems, head } = sourceProblems(root, rehearsal);
  try { problems.push(...checkArtifact("production", root, head), ...checkBuildRecord(root, head)); } catch { problems.push("build: a file of the build could not be read"); }
  if (problems.length) return { text: null, problems };
  const { files, links } = listOutput(path.join(root, OUTPUT));
  if (Object.keys(files).some((f) => f.startsWith(FILLED))) return { text: null, problems: ["build: a deploy command has already changed this output; build again"] };
  const build = readFileSync(path.join(root, OUTPUT, "server-functions/default/.next/BUILD_ID"), "utf8").trim();
  return { text: render({ rehearsal, commit: head, build, profile: hashOf(root, profileFile()), lockfile: hashOf(root, LOCKFILE), files, links }), problems };
}

const isMap = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** The list as an object, or null. Only the exact text `make` writes counts: no doubled name, nothing beside the known parts. */
export function readList(text) {
  let list;
  try { list = JSON.parse(text); } catch { return null; }
  if (!isMap(list) || !isMap(list.files) || !isMap(list.links) || typeof list.rehearsal !== "boolean" || render(list) !== text) return null;
  const hash = (v) => /^[0-9a-f]{64}$/.test(v);
  if (!/^[0-9a-f]{40}$/.test(list.commit) || !hash(list.profile) || !hash(list.lockfile) || !Object.keys(list.files).length) return null;
  return Object.values(list.files).every((f) => isMap(f) && Number.isInteger(f.size) && hash(f.sha256)) ? list : null;
}

/** Every way in which this checkout and its output are not the list. */
export function checkList(root, text, { commit, rehearsal = false }) {
  const list = readList(text);
  if (!list) return ["list: not a list of this tool, or changed by hand"];
  const { problems, head } = sourceProblems(root, rehearsal);
  if (list.rehearsal && !rehearsal) problems.push("list: made as a rehearsal, not for the candidate");
  if (!list.rehearsal && rehearsal) problems.push("list: made for the candidate, not as a rehearsal");
  if (list.commit !== commit) problems.push("list: made for another commit than the one named with --expect-sha");
  if (head !== commit) problems.push("source: the checked-out commit is not the one named with --expect-sha");
  if (list.profile !== hashOf(root, profileFile())) problems.push(`list: ${profileFile()} is not the one it was made with`);
  if (list.lockfile !== hashOf(root, LOCKFILE)) problems.push(`list: ${LOCKFILE} is not the one it was made with`);
  if (!existsSync(path.join(root, OUTPUT))) return [...problems, "output: there is none in this checkout"];

  let found;
  try { found = listOutput(path.join(root, OUTPUT)); } catch (error) { return [...problems, `output: ${error.message}`]; }
  // After the deploy command the cache lies there twice. The second place must hold all of the first, unchanged, and nothing else.
  const wanted = { files: { ...list.files }, links: list.links };
  if (Object.keys(found.files).some((f) => f.startsWith(FILLED))) {
    for (const [f, value] of Object.entries(list.files)) if (f.startsWith("cache/")) wanted.files[FILLED + f.slice("cache/".length)] = value;
  }
  for (const { name, what } of differences(wanted, found)) problems.push(`${what}: ${name}`);
  return problems;
}

/** What is wrong with the file of the public key: it must hold exactly one line in the known form. Also read by last-reading.mjs. */
export function checkSigners(signers) {
  if (!existsSync(signers)) return [`signature: ${path.basename(signers)} is missing`];
  const lines = readFileSync(signers, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#"));
  if (!lines.length) return ["signature: no key is named yet, so nobody can have signed"];
  const form = new RegExp(`^${SIGNER} namespaces="${PURPOSE}" (?:ssh-ed25519|sk-ssh-ed25519@openssh\\.com) [A-Za-z0-9+/]+=*$`);
  if (lines.length !== 1 || !form.test(lines[0])) return ["signature: the file of the key must hold one line in the known form"];
  return [];
}

/** The system's own tool on macOS and Ubuntu, by its full path: a program of that name in PATH does not answer for it. */
const KEYGEN = "/usr/bin/ssh-keygen";

/** Is `text` signed with the one named key? */
export function checkSignature(text, signature, signers) {
  const problems = checkSigners(signers);
  if (problems.length) return problems;
  if (!existsSync(signature)) return ["signature: the file is missing"];
  const r = spawnSync(KEYGEN, ["-Y", "verify", "-f", signers, "-I", SIGNER, "-n", PURPOSE, "-s", signature], { input: text, encoding: "utf8", env: {} });
  if (r.error) return [`signature: ${KEYGEN} did not run`];
  return r.status === 0 ? [] : ["signature: not made with the named key over exactly this list"];
}

/** The whole question before a deploy: this checkout, its output and the signature. Asked by the command below and by the production guard. */
export function checkSigned(root, listFile, signature, commit) {
  let text;
  try { text = readFileSync(listFile, "utf8"); } catch { return ["list: the file could not be read"]; }
  return [...checkList(root, text, { commit }), ...checkSignature(text, signature, path.join(root, SIGNERS))];
}

function main(args) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const rehearsal = args.includes("--rehearsal");
  const [mode, file, ...rest] = args.filter((a) => a !== "--rehearsal");
  const say = (problems) => problems.forEach((p) => console.error(`  x ${p}`));
  if (mode === "make" && file && !file.startsWith("--") && !rest.length) {
    const target = path.resolve(file);
    const folder = path.dirname(target);
    if (!existsSync(folder) || existsSync(target) || path.relative(root, realpathSync(folder)).split(path.sep)[0] !== "..") {
      console.error("  x the list is a new file in a folder that exists, outside the checkout");
      return 1;
    }
    const { text, problems } = makeList(root, { rehearsal });
    say(problems);
    if (text === null) return console.log(`NO LIST (${problems.length})`), 1;
    writeFileSync(target, text, { flag: "wx" });
    const list = readList(text);
    console.log(`LIST WRITTEN${rehearsal ? " · REHEARSAL, not the candidate" : ""} · ${Object.keys(list.files).length} files, ${Object.keys(list.links).length} links · commit ${list.commit} · sha256 ${sha256(text)}`);
    return 0;
  }
  const commit = rest[0] === "--expect-sha" && /^[0-9a-f]{40}$/.test(rest[1] ?? "") ? rest[1] : null;
  const unsigned = rest.length === 3 && rest[2] === "--unsigned";
  const signature = rest.length === 4 && rest[2] === "--signature" && !rehearsal ? rest[3] : null;
  if (mode !== "check" || !commit || !(unsigned || signature) || !existsSync(file)) {
    console.error("usage: node scripts/ops/release-list.mjs make <new file> [--rehearsal] | check <list> --expect-sha <40 characters> (--unsigned [--rehearsal] | --signature <file>)");
    return 2;
  }
  const text = readFileSync(file, "utf8");
  const problems = signature ? checkSigned(root, file, signature, commit) : checkList(root, text, { commit, rehearsal });
  say(problems);
  const about = `commit ${commit} · list sha256 ${sha256(text)}`;
  if (problems.length) console.log(`RED (${problems.length}) · ${about}`);
  else if (signature) console.log(`SAME AND SIGNED · ${about}`);
  else console.log(`SAME, NOT SIGNED${rehearsal ? " · REHEARSAL, not the candidate" : ""}: this is no go · ${about}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
