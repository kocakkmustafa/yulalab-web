// YL-084: what lies in a finished output, file by file. Used by clean-builds.mjs and release-list.mjs. Node only.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Every file and link below `dir`, sorted, with `/` between the parts. A link is never followed. */
export function namesIn(dir) {
  const files = [];
  const links = [];
  const walk = (at) => {
    for (const name of readdirSync(path.join(dir, at))) {
      const rel = at ? `${at}/${name}` : name;
      const kind = lstatSync(path.join(dir, rel));
      if (kind.isDirectory()) walk(rel);
      else if (kind.isSymbolicLink()) links.push(rel);
      else if (kind.isFile()) files.push(rel);
      else throw new Error(`${rel}: neither a file, a folder nor a link`);
    }
  };
  walk("");
  return { files: files.sort(byName), links: links.sort(byName) };
}

/** `{ files: { name: { size, sha256 } }, links: { name: target } }`. A link that leaves the output is an error. */
export function listOutput(dir) {
  const { files, links } = namesIn(dir);
  return {
    files: Object.fromEntries(files.map((f) => {
      const bytes = readFileSync(path.join(dir, f));
      return [f, { size: bytes.length, sha256: sha256(bytes) }];
    })),
    links: Object.fromEntries(links.map((f) => {
      const target = readlinkSync(path.join(dir, f));
      const lands = path.relative(dir, path.resolve(path.dirname(path.join(dir, f)), target));
      if (path.isAbsolute(target) || lands.split(path.sep)[0] === "..") throw new Error(`${f}: a link that leaves the output`);
      return [f, target];
    })),
  };
}

/** Every difference between two lists: `[{ name, what }]`, what = "missing" (only in the first), "extra" or "changed". */
export function differences(wanted, found) {
  const out = [];
  for (const kind of ["files", "links"]) {
    const same = (a, b) => (kind === "links" ? a === b : a.size === b.size && a.sha256 === b.sha256);
    for (const [name, value] of Object.entries(wanted[kind])) {
      if (!Object.hasOwn(found[kind], name)) out.push({ name, what: "missing" });
      else if (!same(value, found[kind][name])) out.push({ name, what: "changed" });
    }
    for (const name of Object.keys(found[kind])) if (!Object.hasOwn(wanted[kind], name)) out.push({ name, what: "extra" });
  }
  return out.sort((a, b) => byName(a.name, b.name));
}
