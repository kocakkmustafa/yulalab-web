/**
 * WEB-180-E: image variants are written at BUILD time, not by a runtime image server.
 * Output (git-ignored, served as plain static files):
 *   public/_img/<path-without-ext>-<w>w.webp   one per ladder width <= the master's width
 *   public/_img/manifest.json                  { "/<public path>": <master width> }
 * `src/lib/image-loader.ts` (images.loader "custom") points <Image> at these files; next.config.mjs
 * inlines the manifest at build. Masters are only read. `sharp` is resolved through Next's own
 * dependency tree and is used only here, never by a route or a function.
 * Skipped: `_img` itself, the card script's input and output (`brand/og`, `og`, `opengraph-image`),
 * committed `-<w>w.webp` twins (WEB-016), SVG, and masters narrower than the smallest width.
 * Run: `node scripts/build/image-variants.mjs [--public <dir>]` (part of `pnpm build`).
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Must equal LADDER in src/lib/image-loader.ts (tests/image-variants.test.ts keeps them in step). */
export const LADDER = [64, 128, 256, 384, 640, 828, 1080, 1200, 1920];
const SOURCE_EXT = /\.(png|jpe?g|webp)$/i;
const TWIN = /-\d+w\.webp$/i;
const SKIP_DIRS = new Set(["_img", "og", "opengraph-image", "brand/og"]);
const QUALITY = 80;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

/** Widths written for a master of `natural` px: the ladder up to it, plus the master's own width below the top rung. */
export function variantWidthsFor(natural) {
  const widths = LADDER.filter((w) => w <= natural);
  if (natural < LADDER[LADDER.length - 1] && !widths.includes(natural)) widths.push(natural);
  return widths;
}

const stripExt = (p) => p.replace(/\.[^./]+$/, "");

/** `/projects/x/icon.png` -> `/_img/projects/x/icon-640w.webp`. */
export function variantPath(src, width) {
  return `/_img${stripExt(src)}-${width}w.webp`;
}

function walk(dir, rel = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(relPath)) continue;
      out.push(...walk(path.join(dir, entry.name), relPath));
    } else if (entry.isFile() && SOURCE_EXT.test(entry.name) && !TWIN.test(entry.name)) {
      out.push(relPath);
    }
  }
  return out.sort();
}

export async function buildImageVariants({ publicDir }) {
  const requireRoot = createRequire(path.join(REPO_ROOT, "package.json"));
  const sharp = createRequire(requireRoot.resolve("next/package.json"))("sharp");
  const outDir = path.join(publicDir, "_img");
  const manifest = {};
  const owners = new Map();
  let written = 0;
  let kept = 0;
  let bytes = 0;

  for (const rel of walk(publicDir)) {
    const src = `/${rel}`;
    const file = path.join(publicDir, rel);
    const meta = await sharp(file).metadata();
    const natural = meta.width ?? 0;
    if (natural < LADDER[0]) continue;
    const stem = stripExt(src);
    if (owners.has(stem)) {
      throw new Error(`image-variants: ${owners.get(stem)} and ${src} would write the same variants (${stem}-<w>w.webp)`);
    }
    owners.set(stem, src);
    manifest[src] = natural;
    for (const w of variantWidthsFor(natural)) {
      const target = path.join(publicDir, variantPath(src, w));
      if (existsSync(target) && statSync(target).mtimeMs >= statSync(file).mtimeMs) {
        kept += 1;
        bytes += statSync(target).size;
        continue;
      }
      mkdirSync(path.dirname(target), { recursive: true });
      const info = await sharp(file).resize({ width: w, withoutEnlargement: true }).webp({ quality: QUALITY }).toFile(target);
      written += 1;
      bytes += info.size;
    }
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { sources: Object.keys(manifest).length, written, kept, bytes };
}

async function main(argv) {
  const i = argv.indexOf("--public");
  const publicDir = path.resolve(i > -1 ? argv[i + 1] : path.join(REPO_ROOT, "public"));
  try {
    const r = await buildImageVariants({ publicDir });
    console.log(`image-variants: ${r.sources} sources, ${r.written} written, ${r.kept} kept, ${(r.bytes / 1024 / 1024).toFixed(2)} MiB in public/_img`);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
