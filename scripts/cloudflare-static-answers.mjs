// YL-039: public answers that are no pages and are fixed when the site is built: robots.txt, the sitemap, the feeds and
// /version.json (its commit and build time are read once, while building). `pnpm cf:build` and build-production copy
// Next's own finished answer into the asset folder, so Cloudflare sends it without calling the Worker. Nothing is written
// a second time: bytes, type and cache time are those of the build. Netlify keeps answering them from the same build.
// docs/cloudflare-preview.md, "Response classes".
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Every such address. The build stops when one of them is missing, or when Next made one that is not named here. */
export const STATIC_ANSWERS = Object.freeze(["/robots.txt", "/rss.xml", "/rss/en.xml", "/sitemap.xml", "/version.json"]);

// What Cloudflare gives a file by itself, and what the Worker gave these answers (cloudflare-answer-rules.mjs).
const FILE_CACHE = "public, max-age=0, must-revalidate";
const KNOWN = ["content-type", "cache-control", "x-next-cache-tags"];

/**
 * [{ url, body, headers }] from Next's `.next/server/app`; `body` is the finished file, `headers` what a visitor gets with it.
 * @param {string} appDir
 */
export function listStaticAnswers(appDir) {
  const built = readdirSync(appDir, { recursive: true }).filter((f) => f.endsWith(".body")).map((f) => `/${f.slice(0, -".body".length)}`);
  const problems = built.filter((u) => !STATIC_ANSWERS.includes(u)).map((u) => `${u}: a finished answer that STATIC_ANSWERS does not name`);
  const answers = [];
  for (const url of STATIC_ANSWERS) {
    const [body, meta] = [".body", ".meta"].map((end) => path.join(appDir, `${url}${end}`));
    if (!built.includes(url) || !existsSync(meta)) {
      problems.push(`${url}: the build has no finished answer, so the Worker would have to make it`);
      continue;
    }
    const { status, headers = {} } = JSON.parse(readFileSync(meta, "utf8"));
    const extra = Object.keys(headers).filter((k) => !KNOWN.includes(k));
    if (status !== 200 || !headers["content-type"] || extra.length) {
      problems.push(`${url}: not a plain 200 answer with a type (${[status, ...extra].join(", ")})`);
      continue;
    }
    answers.push({ url, body, headers: { "Content-Type": headers["content-type"], "Cache-Control": headers["cache-control"] ?? FILE_CACHE } });
  }
  if (problems.length) throw new Error(`ready answers refused:\n  ${problems.join("\n  ")}`);
  return answers;
}

/** Rules for `_headers`: a file gets its type from its name, which is not always the type of the answer. */
export const staticAnswerRules = (answers) =>
  answers.map(({ url, headers }) => `${url}\n${Object.entries(headers).map(([k, v]) => `  ${k}: ${v}\n`).join("")}`).join("");

/** Copies the answers to their own addresses; never overwrites an existing asset. */
export function copyStaticAnswers(answers, out) {
  const taken = answers.filter(({ url }) => existsSync(path.join(out, url)));
  if (taken.length) throw new Error(`ready answer would overwrite an existing asset: ${taken.map((a) => a.url).join(", ")}`);
  for (const { url, body } of answers) {
    mkdirSync(path.dirname(path.join(out, url)), { recursive: true });
    copyFileSync(body, path.join(out, url));
  }
}
