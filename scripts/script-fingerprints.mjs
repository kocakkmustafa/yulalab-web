// YL-102: fingerprints (hashes) of the inline scripts, written into the ready pages of a finished build.
// SWITCHED OFF: no build, workflow or package script calls this file. docs/operations/content-security.md.
//
// Why not a nonce: a nonce needs a page rendered per visit, and every page here is made at build time.
// Why a <meta> and not the header: the scripts differ per page, and `_headers` holds 100 rules of 2000 characters.
// The header stays as it is; a browser applies both, so a page can only get stricter, never looser.
//
//   node scripts/script-fingerprints.mjs <build folder>
//     .next       after `next build`: the pages `next start` and Netlify answer
//     .open-next  after `pnpm cf:build`: the copied pages and the page cache of the Worker
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SCRIPT = /<script\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/script\s*>/gi;
const MARK = /<meta http-equiv="Content-Security-Policy" content="script-src [^"]*"\/>/g;
const HEAD = /<head>(?:<meta charset="utf-8"\/>)?/i;
// Data blocks never run, so the browser does not check them.
const DATA_BLOCK = /(?:^|\s)type="application\/(?:ld\+)?json"/i;

/** The CSP source of every different inline script in the page, in page order. */
export function inlineScriptHashes(html) {
  const found = new Set();
  for (const [, attributes, text] of html.matchAll(SCRIPT)) {
    if (/(?:^|\s)src=/i.test(attributes.replace(/"[^"]*"|'[^']*'/g, "''")) || DATA_BLOCK.test(attributes)) continue;
    // The browser reads both differently from this expression; Next never writes them.
    if (/<!--|[\r\0]/.test(text)) throw new Error("an inline script holds `<!--`, a carriage return or a NUL");
    found.add(`'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`);
  }
  return [...found];
}

/** The page with its own script rule before its first script. A second run only renews the rule. */
export function withScriptFingerprints(html) {
  const plain = html.replace(MARK, "");
  const head = HEAD.exec(plain);
  if (!head) throw new Error("the page has no <head>");
  const at = head.index + head[0].length;
  if (/<script\b|<!--/i.test(plain.slice(0, at))) throw new Error("a script or a comment stands before the head");
  const rule = ["script-src 'self'", ...inlineScriptHashes(plain)].join(" ");
  return `${plain.slice(0, at)}<meta http-equiv="Content-Security-Policy" content="${rule}"/>${plain.slice(at)}`;
}

/** Folders with ready pages in a build folder; an unknown folder is refused, never guessed. */
function pageFolders(build) {
  const known = ["server/app", "assets", "cache"].map((d) => path.join(build, d)).filter((d) => existsSync(d));
  const next = known.length > 0 && known[0].endsWith(path.join("server", "app"));
  const folders = next ? known.slice(0, 1) : known;
  if (folders.length !== (next ? 1 : 2)) throw new Error(`no finished build in ${build}`);
  return folders;
}

/** Writes the rule into every ready page of the build; all pages are computed before the first is written. */
export function fingerprintBuild(build) {
  const changed = [];
  for (const folder of pageFolders(build)) {
    for (const name of readdirSync(folder, { recursive: true })) {
      const file = path.join(folder, name);
      if (/\.html$/.test(name)) {
        changed.push([file, withScriptFingerprints(readFileSync(file, "utf8"))]);
      } else if (/\.cache$/.test(name)) {
        const entry = JSON.parse(readFileSync(file, "utf8"));
        if (typeof entry.html !== "string") continue;
        changed.push([file, JSON.stringify({ ...entry, html: withScriptFingerprints(entry.html) })]);
      }
    }
  }
  if (!changed.length) throw new Error(`no ready page in ${build}`);
  for (const [file, text] of changed) writeFileSync(file, text);
  return changed.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) {
    console.error("usage: node scripts/script-fingerprints.mjs <.next | .open-next>");
    process.exit(2);
  }
  console.log(`script-fingerprints: ${fingerprintBuild(path.resolve(process.argv[2]))} ready pages`);
}
