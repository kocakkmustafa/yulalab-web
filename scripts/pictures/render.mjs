/**
 * Draws our own pictures again, from code only: no picture generator, no stock picture, no downloaded texture.
 *   node scripts/pictures/render.mjs [--out <dir>] [banner|sky|ribbon|boards ...]
 * Default target is `public/`. Needs the installed packages and Playwright's Chromium (`pnpm exec playwright install chromium`).
 * Only font: scripts/fonts/HankenGrotesk-latin-var.woff2 (OFL-1.1, see NOTICE). The app icons on the ribbon and the
 * small mark on the boards are the committed icon files of our own products.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as banner from "./banner.mjs";
import * as boards from "./boards.mjs";
import { toBytes } from "./pixels.mjs";
import * as ribbon from "./ribbon.mjs";
import * as sky from "./sky.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const requireRoot = createRequire(path.join(ROOT, "package.json"));
const sharp = createRequire(requireRoot.resolve("next/package.json"))("sharp");
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(path.join(ROOT, file)).toString("base64")}`;
const fontUrl = dataUrl("scripts/fonts/HankenGrotesk-latin-var.woff2", "font/woff2");
/** Same widths as DESIGN_PREVIEW_WIDTHS.braavolabs in src/lib/preview-webp.ts. */
const BOARD_WIDTHS = [828, 1200, 1500];

async function shoot(browser, html, { width, height, scale = 1 }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot();
  await page.close();
  return png;
}

const NAMES = ["banner", "sky", "ribbon", "boards"];

export async function render({ out, only }) {
  const unknown = only.filter((name) => !NAMES.includes(name));
  if (unknown.length > 0) throw new Error(`unknown picture: ${unknown.join(", ")} (known: ${NAMES.join(", ")})`);
  const wanted = (name) => only.length === 0 || only.includes(name);
  const target = (file) => {
    const full = path.join(out, file);
    mkdirSync(path.dirname(full), { recursive: true });
    return full;
  };
  if (wanted("sky")) {
    const { width, height } = sky;
    await sharp(toBytes(await sky.draw(), width, height), { raw: { width, height, channels: 3 } }).webp({ quality: 84, effort: 6 }).toFile(target("experience/stella-dawn.webp"));
  }
  if (!["banner", "ribbon", "boards"].some(wanted)) return;
  const { chromium } = requireRoot("@playwright/test");
  const browser = await chromium.launch();
  try {
    if (wanted("ribbon")) {
      const { width, height } = ribbon;
      const base = await sharp(toBytes(ribbon.draw(), width, height), { raw: { width, height, channels: 3 } }).png().toBuffer();
      const icons = {};
      for (const { product, size } of ribbon.TILES) {
        icons[product] = (await sharp(path.join(ROOT, `public/projects/${product}/icon.png`)).resize(size * 2).png().toBuffer()).toString("base64");
      }
      const html = `<!doctype html><style>body{margin:0;background:url(data:image/png;base64,${base.toString("base64")})}svg{display:block}</style>${ribbon.tileOverlay(icons)}`;
      const band = await sharp(await shoot(browser, html, { width, height })).webp({ quality: 84, effort: 6 }).toBuffer();
      // The name carries the content. After a change: the address in ValuesScreen.tsx, next.config.mjs and netlify.toml.
      writeFileSync(target(`experience/values-band-${createHash("sha256").update(band).digest("hex").slice(0, 12)}.webp`), band);
    }
    if (wanted("banner")) {
      await sharp(await shoot(browser, banner.html(fontUrl), banner)).png({ compressionLevel: 9 }).toFile(target("brand/yulalab-banner.png"));
    }
    if (wanted("boards")) {
      const logoUrl = dataUrl("public/projects/braavolabs/icon-512.webp", "image/webp");
      for (const [name, draw] of boards.BOARDS) {
        const png = await shoot(browser, draw({ fontUrl, logoUrl }), boards.layout);
        await sharp(png).png({ compressionLevel: 9 }).toFile(target(`projects/braavolabs/${name}.png`));
        for (const width of BOARD_WIDTHS) {
          await sharp(png).resize({ width, kernel: "lanczos3" }).webp({ quality: 64, effort: 6, smartSubsample: true }).toFile(target(`projects/braavolabs/${name}-${width}w.webp`));
        }
      }
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = path.resolve(at > -1 ? args.splice(at, 2)[1] : path.join(ROOT, "public"));
  await render({ out, only: args });
}
