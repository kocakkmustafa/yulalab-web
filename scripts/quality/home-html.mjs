/**
 * YL-041: "the first HTML is under 40 KB, compressed" (roadmap 6.1) for the home page in every language.
 *
 * A visitor of the coming host (Cloudflare) gets Zstandard, or Brotli where the browser has no Zstandard. Both are
 * measured here at the levels of such a host (3 and 4), not at the best level a build could reach, and both have to
 * stay under the limit. Gzip is only reported: its window is 32 KB, so it cannot see that the page data at the end of
 * the HTML repeats the texts from the start. Sources and figures: docs/operations/speed-comparison.md.
 *
 * Used by js-budget.mjs (3D opening off) and e2e/experience-first-view.spec.ts (on). The limit is only ever lowered.
 */
import { readdirSync } from "node:fs";
import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from "node:zlib";

export const HOME_HTML_LIMIT = 40_000;

/** The languages of the site, one catalogue each (content-*.json are second files); both callers run in the root of the repository. */
export const homeLanguages = () =>
  readdirSync("messages").filter((name) => /^(?!content-).*\.json$/.test(name)).map((name) => name.slice(0, -5)).sort();

/** @param {Buffer} html */
export const packedSizes = (html) => ({
  zstd: zstdCompressSync(html, { params: { [constants.ZSTD_c_compressionLevel]: 3 } }).length,
  brotli: brotliCompressSync(html, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length,
  gzip: gzipSync(html, { level: 9 }).length,
});
