// YL-024 c / YL-108: the one command for the six real app screens (LifeOS and Braavolabs, iPhone simulator, made-up data).
//
//   node scripts/screens/intake.mjs [--from <folder>] [--facts <facts.json>] [--out <report folder>] [--site <checkout>]
//        [--check-only] [--status-bar-looked-at] [--product lifeos|braavolabs]
//
// Folder in: six raw PNG named `<product>-<id>.png` (lifeos-today, lifeos-focus, lifeos-health-score, braavolabs-approval-queue,
// braavolabs-activity-audit, braavolabs-settings-budget) and `facts.json`. Defaults: the folder `private/yl-024-screens` of the
// workspace, `facts.json` inside it, the report next to them in `intake-out/`, the checkout this script lives in.
// With `--product <word>` the command takes ONE product (its three places) and leaves the other product exactly as it is: its files,
// its records, its facts. A missing or wrong picture of the chosen product still stops everything. Taking the second product later gives
// the same files and the same records file, byte for byte, as taking both together. The command ends by naming the places that still
// have no picture, so nobody takes the set for complete.
// Files out (all of the asked places or none): public/projects/<product>/screens/<id>.png, its three WebP twins, and the records in
// src/data/product-screens-records.json. Then the report: what was checked by the machine, and the short list of what a person
// still has to look at (contact sheet in the report folder). Docs: docs/screens-intake.md.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SLOTS = [
  { slug: "lifeos", id: "today", what: "Today, three or four entries" },
  { slug: "lifeos", id: "focus", what: "Focus, a session running or just finished" },
  { slug: "lifeos", id: "health-score", what: "health score with values" },
  { slug: "braavolabs", id: "approval-queue", what: "approval queue, at least two requests" },
  { slug: "braavolabs", id: "activity-audit", what: "activity and audit list" },
  { slug: "braavolabs", id: "settings-budget", what: "budget settings with limits" },
];
export const PRODUCTS = ["lifeos", "braavolabs"];
export const SIZE = { width: 1206, height: 2622 };
export const MAX_PNG_BYTES = 1_800_000;
export const TWIN_WIDTHS = [480, 828, 1206];
/** The site's rule for a served twin (tests/image-weight-yl024.test.ts): at most this share of its PNG. */
export const TWIN_MAX_SHARE = 0.4;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The desks write a plain day or a full time stamp ("2026-12-24T23:34:21+03:00"); a record keeps the day. */
const day = (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) ? value.slice(0, 10) : "");
const STATUS_BAR_ROWS = 180; // the strip of an iPhone 16 Pro / 17 / 17 Pro capture that holds the clock, the island and the icons

function loadSharp(site) {
  const need = createRequire(path.resolve(site, "package.json"));
  try { return need("sharp"); } catch { return need(path.resolve(site, "node_modules/.pnpm/node_modules/sharp")); }
}

/**
 * One WebP twin. A plain app screen is already a small PNG, so the usual quality can miss the share above at full width.
 * Then the exact (lossless) twin is taken where it fits, else the best quality that fits; null when not even quality 60 does.
 */
export async function twinOf(sharp, png, width) {
  const make = (options) => sharp(png).resize({ width }).webp({ effort: 6, ...options }).toBuffer();
  const fits = (twin) => twin.length <= png.length * TWIN_MAX_SHARE;
  const usual = await make({ quality: 84 });
  if (fits(usual)) return usual;
  const exact = await make({ lossless: true });
  if (fits(exact)) return exact;
  for (let quality = 82; quality >= 60; quality -= 2) {
    const twin = await make({ quality });
    if (fits(twin)) return twin;
  }
  return null;
}

/** The facts the records need; returns the problems (empty = fine). */
export function factsProblems(facts, products = PRODUCTS) {
  const faults = [];
  for (const slug of products) {
    const f = facts?.[slug] ?? {};
    for (const key of ["tool", "build", "usageConfirmedBy"]) if (!(typeof f[key] === "string" && f[key].trim().length >= 3)) faults.push(`facts ${slug}: ${key} missing`);
    // A day or a full time stamp; `files.<name>.capturedAt` may give its own day per picture.
    const looked = day(f.usageConfirmedAt);
    if (!DAY.test(looked)) faults.push(`facts ${slug}: usageConfirmedAt is no day (YYYY-MM-DD)`);
    const taken = [["capturedAt", day(f.capturedAt)], ...Object.entries(f.files ?? {}).map(([n, v]) => [`${n} capturedAt`, day(v?.capturedAt ?? f.capturedAt)])];
    for (const [key, d] of taken) {
      if (!DAY.test(d)) { faults.push(`facts ${slug}: ${key} is no day (YYYY-MM-DD)`); continue; }
      if (DAY.test(looked) && looked < d) faults.push(`facts ${slug}: looked at before it was taken (${key})`);
      if (d > new Date().toISOString().slice(0, 10)) faults.push(`facts ${slug}: ${key} is in the future`);
    }
    if (typeof f.build === "string" && !new RegExp(`^(${slug}|${slug}-mobile)@[0-9a-f]{7,40}$`).test(f.build.trim())) faults.push(`facts ${slug}: build must read ${slug}@<commit> (hex)`);
    if (typeof f.usageConfirmedBy === "string" && /(founder|kurucu|mustafa|kaan)[^.]{0,20}(confirm|approv|look|onayla|baktı)/i.test(f.usageConfirmedBy) && !/permission|izin/i.test(f.usageConfirmedBy))
      faults.push(`facts ${slug}: usageConfirmedBy must name the session that looked, never say the founder confirmed (he has not seen the pictures)`);
  }
  return faults;
}

/** Luma of the status bar strip as a flat list, and a mask of the pixels that differ from its own background. */
async function statusBarMask(sharp, buf) {
  const { data, info } = await sharp(buf).extract({ left: 0, top: 0, width: SIZE.width, height: STATUS_BAR_ROWS }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const sorted = Uint8Array.from(data).sort();
  const bg = sorted[Math.floor(sorted.length / 2)];
  const mask = new Uint8Array(info.width * info.height);
  for (let i = 0; i < mask.length; i++) mask[i] = Math.abs(data[i] - bg) > 70 ? 1 : 0;
  return mask;
}

function maskDifference(a, b) {
  let diff = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) { if (a[i] || b[i]) union++; if (a[i] !== b[i]) diff++; }
  return union === 0 ? 0 : diff / union;
}

/**
 * Checks everything a machine can check, then (unless checkOnly) writes the files. Returns
 * { faults, warnings, written, lookAt, records }. Either every picture passes or nothing is written.
 */
/** @param {{ site: string, from: string, facts: unknown, out?: string, product?: string | null, checkOnly?: boolean, statusBarLookedAt?: boolean, now?: string }} options */
export async function intake({ site, from, facts, out, product = null, checkOnly = false, statusBarLookedAt = false, now = new Date().toISOString().slice(0, 10) }) {
  if (product !== null && product !== undefined && !PRODUCTS.includes(product)) return { faults: [`unknown product "${product}", use one of ${PRODUCTS.join(", ")}`], warnings: [], written: [], lookAt: [], records: {}, missing: [] };
  const sharp = loadSharp(site);
  // One product: only its places are asked for, only its facts are read. The other product is not touched.
  const slots = product ? SLOTS.filter((slot) => slot.slug === product) : SLOTS;
  const faults = factsProblems(facts, product ? [product] : PRODUCTS);
  const warnings = [];
  const ready = [];
  const seen = new Map();
  const recordsFile = path.join(site, "src/data/product-screens-records.json");
  let existing = {};
  try { existing = existsSync(recordsFile) ? JSON.parse(readFileSync(recordsFile, "utf8")) : {}; } catch { faults.push("src/data/product-screens-records.json cannot be read as JSON (repair it first, nothing is written)"); }
  // The other product's pictures that are already in: the same picture must not come again, and its status bar counts in the
  // comparison below, so that taking the products one after the other gives the same verdict as taking them together.
  const others = [];
  for (const slot of SLOTS.filter((s) => !slots.includes(s))) {
    const rel = `/projects/${slot.slug}/screens/${slot.id}.png`;
    const file = path.join(site, "public", rel);
    if (!existing[rel] || !existsSync(file)) continue;
    try {
      const png = readFileSync(file);
      seen.set(createHash("sha256").update(await sharp(png).raw().toBuffer()).digest("hex"), rel.slice(1));
      others.push({ name: rel.slice(1), mask: await statusBarMask(sharp, png) });
    } catch { faults.push(`${rel.slice(1)}: the picture already in cannot be read (repair it first, nothing is written)`); }
  }
  for (const slot of slots) {
    const name = `${slot.slug}-${slot.id}.png`;
    const file = path.join(from, name);
    if (!existsSync(file)) { faults.push(`missing: ${name}`); continue; }
    const raw = readFileSync(file);
    if (raw.length < 8 || raw.readUInt32BE(0) !== 0x89504e47) { faults.push(`${name}: not a PNG file`); continue; }
    let meta;
    try { meta = await sharp(raw).metadata(); } catch { faults.push(`${name}: cannot be read as a picture`); continue; }
    if (meta.width !== SIZE.width || meta.height !== SIZE.height) { faults.push(`${name}: ${meta.width}x${meta.height}, must be ${SIZE.width}x${SIZE.height} (iPhone 16 Pro, 17 or 17 Pro, not cropped, not scaled)`); continue; }
    const stats = await sharp(raw).stats();
    if (!stats.isOpaque) faults.push(`${name}: has transparent pixels (a capture is opaque)`);
    const spread = Math.max(...stats.channels.slice(0, 3).map((c) => c.stdev));
    if (spread < 6) faults.push(`${name}: almost one flat colour (blank screen?)`);
    // Written anew without anything the simulator or an editor added (notes, colour tags, places); the pixels stay the same.
    const png = await sharp(raw).removeAlpha().png({ compressionLevel: 9 }).toBuffer();
    if (png.length > MAX_PNG_BYTES) faults.push(`${name}: ${png.length} bytes after rewriting, limit ${MAX_PNG_BYTES} (take it again, plain, no editing)`);
    const pixels = createHash("sha256").update(await sharp(png).raw().toBuffer()).digest("hex");
    const twins = [];
    if (png.length <= MAX_PNG_BYTES) for (const width of TWIN_WIDTHS) {
      const twin = await twinOf(sharp, png, width);
      if (twin) twins.push([width, twin]);
      else faults.push(`${name}: no light twin at ${width} px (over ${TWIN_MAX_SHARE * 100} % of the PNG even at quality 60)`);
    }
    if (seen.has(pixels)) faults.push(`${name}: the same picture as ${seen.get(pixels)}`);
    seen.set(pixels, name);
    const hadMetadata = Boolean(meta.exif || meta.icc || meta.xmp || meta.iptc || (meta.comments && meta.comments.length));
    ready.push({ slot, name, png, twins, mask: await statusBarMask(sharp, png), hadMetadata, f: facts?.[slot.slug] ?? {} });
  }

  // The clock, the island and the icons must be the same in all the pictures that make the set (status_bar override 9:41, full battery,
  // same bars): every pair of the pictures taken now and those of the other product already in is compared, so the verdict is the same
  // whether the products come together or one after the other. A carrier name, another time or a notification dot makes a pair differ.
  if (ready.length === slots.length) {
    const set = [...others, ...ready];
    const pairs = [];
    for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) if (j >= others.length && maskDifference(set[i].mask, set[j].mask) > 0.06) pairs.push(`${set[i].name} / ${set[j].name}`);
    if (pairs.length) {
      const text = `status bar differs: ${pairs.join(", ")} (override with xcrun simctl status_bar ... --time 9:41 ... and take them again)`;
      if (statusBarLookedAt) warnings.push(`${text} - accepted after a person looked`); else faults.push(text);
    }
  }
  if (faults.length) return { faults, warnings, written: [], lookAt: [], records: {}, missing: [], missingText: "" };

  const records = {};
  const written = [];
  for (const { slot, name, png, twins, f } of ready) {
    const rel = `/projects/${slot.slug}/screens/${slot.id}.png`;
    records[rel] = {
      path: rel,
      sha256: createHash("sha256").update(png).digest("hex"),
      bytes: png.length,
      width: SIZE.width,
      height: SIZE.height,
      origin: "ios-simulator",
      tool: f.tool.trim(),
      build: f.build.trim(),
      capturedAt: day(f.files?.[name]?.capturedAt ?? f.capturedAt),
      data: "made-up",
      rightHolder: "Yula Lab",
      rightBasis: "own app, own capture",
      usageConfirmedAt: day(f.usageConfirmedAt),
      usageConfirmedBy: f.usageConfirmedBy.trim(),
    };
    if (checkOnly) continue;
    const dir = path.join(site, "public/projects", slot.slug, "screens");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${slot.id}.png`), png);
    written.push(`public/projects/${slot.slug}/screens/${slot.id}.png`);
    for (const [w, twin] of twins) {
      writeFileSync(path.join(dir, `${slot.id}-${w}w.webp`), twin);
      written.push(`public/projects/${slot.slug}/screens/${slot.id}-${w}w.webp`);
    }
  }
  // The records file in the order of the places, whatever the order of the runs: the new records of this run, and every other
  // record exactly as it stands.
  const all = {};
  for (const slot of SLOTS) {
    const rel = `/projects/${slot.slug}/screens/${slot.id}.png`;
    const record = records[rel] ?? existing[rel];
    if (record) all[rel] = record;
  }
  if (!checkOnly) {
    mkdirSync(path.dirname(recordsFile), { recursive: true });
    writeFileSync(recordsFile, `${JSON.stringify(all, null, 2)}\n`);
    written.push("src/data/product-screens-records.json");
  }
  const missing = SLOTS.filter((slot) => !all[`/projects/${slot.slug}/screens/${slot.id}.png`]).map((slot) => `${slot.slug}-${slot.id}`);
  const missingText = missingPlaces(missing);

  // What a machine cannot tell: a contact sheet (all six, and the six status bars enlarged one above the other) and a list.
  const lookAt = [
    `Open every one of the ${ready.length} at FULL size (not the sheet) and read it, once, against these, by somebody who did not take it if possible:`,
    "no name of a real person, company, address, bank or illness anywhere (entries, requests, audit lines, limits)",
    "no account, e-mail, avatar, no notification banner, no debug ribbon, no red error, no keyboard",
    "all words English (app language), nothing in another language, nothing misspelt",
    "NOTHING CUT OFF: no line, number or dot row clipped at the top under the header or at the bottom above the tab bar (the old three failed here)",
    "status bar: 9:41, full battery, no carrier name (open status-bars.png: the strips stand one above the other)",
    "the words are true for the alternative texts: made-up sample entries, session, values, requests, events, limits",
    "the released version: a product page draws a picture only with its mark in src/data/product-screens-released.json (docs/screens-intake.md)",
  ];
  const tag = product ? `-${product}` : "";
  if (out) {
    mkdirSync(out, { recursive: true });
    const cell = 300;
    const cellH = Math.round((cell * SIZE.height) / SIZE.width);
    const sheet = await sharp({ create: { width: cell * ready.length + (ready.length + 1) * 10, height: cellH + 20, channels: 3, background: "#888888" } })
      .composite(await Promise.all(ready.map(async (r, i) => ({ input: await sharp(r.png).resize({ width: cell }).png().toBuffer(), left: 10 + i * (cell + 10), top: 10 })))).png().toBuffer();
    writeFileSync(path.join(out, `contact-sheet${tag}.png`), sheet);
    const stripW = 1206;
    const strips = await sharp({ create: { width: stripW, height: ready.length * (STATUS_BAR_ROWS + 6), channels: 3, background: "#ff00ff" } })
      .composite(await Promise.all(ready.map(async (r, i) => ({ input: await sharp(r.png).extract({ left: 0, top: 0, width: stripW, height: STATUS_BAR_ROWS }).png().toBuffer(), left: 0, top: i * (STATUS_BAR_ROWS + 6) })))).png().toBuffer();
    writeFileSync(path.join(out, `status-bars${tag}.png`), strips);
    const report = [
      `# Screens intake ${now}`, "",
      `## Checked by the command (all ${ready.length} passed${product ? `, product ${product} only` : ""})`,
      ...ready.map((r) => `- ${r.name}: PNG ${SIZE.width}x${SIZE.height}, opaque, not blank, not a duplicate, ${records[`/projects/${r.slot.slug}/screens/${r.slot.id}.png`].bytes} bytes (limit ${MAX_PNG_BYTES}), simulator notes removed${r.hadMetadata ? " (it had some)" : ""}`),
      "- facts: dates, build commit, the session that looked, no claim that the founder confirmed",
      `- status bar equal in all ${ready.length} (clock, island, icons)`,
      ...warnings.map((w) => `- WARNING: ${w}`), "",
      "## A person still has to look at",
      ...lookAt.map((l, i) => (i === 0 ? l : `- [ ] ${l}`)), "",
      ...(missingText ? ["## NOT COMPLETE", missingText, ""] : []),
      `Files: contact-sheet${tag}.png (overview only), status-bars${tag}.png.`, "",
    ].join("\n");
    writeFileSync(path.join(out, `report${tag}.md`), report);
  }
  return { faults, warnings, written, lookAt, records, missing, missingText };
}

/** What stays without a picture, named by product and place, so that nobody takes the set for complete. */
export function missingPlaces(missing) {
  if (!missing.length) return "";
  const by = {};
  for (const m of missing) (by[m.split("-")[0]] ??= []).push(m.slice(m.indexOf("-") + 1));
  const parts = Object.entries(by).map(([slug, ids]) => `${slug}: ${ids.length === 1 ? "1 app place" : `${ids.length} app places`} without a picture (${ids.join(", ")}) - its product page shows no app screens at all, nothing empty and no "coming soon"`);
  return `NOT COMPLETE: the set of six is not complete. ${parts.join("; ")}. Taking pictures does not switch the press page on.`;
}

function arg(name, fallback) {
  const joined = process.argv.find((a) => a.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const site = path.resolve(arg("--site", path.join(path.dirname(fileURLToPath(import.meta.url)), "../..")));
  const from = path.resolve(arg("--from", path.join(site, "../../../private/yl-024-screens")));
  const factsFile = path.resolve(arg("--facts", path.join(from, "facts.json")));
  const out = path.resolve(arg("--out", path.join(from, "intake-out")));
  if (!existsSync(factsFile)) { console.error(`no facts file: ${factsFile}`); process.exit(2); }
  const product = arg("--product", null);
  // A flag with no word after it must never fall back to "both products".
  if ((process.argv.includes("--product") || process.argv.some((a) => a.startsWith("--product="))) && (typeof product !== "string" || product === "" || product.startsWith("--"))) {
    console.error(`--product needs one word: ${PRODUCTS.join(" or ")}`);
    process.exit(2);
  }
  const result = await intake({
    site, from, out, product, facts: JSON.parse(readFileSync(factsFile, "utf8")),
    checkOnly: process.argv.includes("--check-only"), statusBarLookedAt: process.argv.includes("--status-bar-looked-at"),
  });
  if (result.faults.length) {
    console.error(`REFUSED, nothing written (${result.faults.length}):\n- ${result.faults.join("\n- ")}`);
    process.exit(1);
  }
  const count = product ? "three" : "six";
  console.log(`OK: ${count} pictures${product ? ` of ${product}` : ""} passed the machine checks${process.argv.includes("--check-only") ? " (check only, nothing written)" : `, ${result.written.length} files written`}.`);
  for (const w of result.warnings) console.log(`WARNING: ${w}`);
  console.log(`\nStill to look at (report and sheets in ${out}):\n${result.lookAt.map((l, i) => (i === 0 ? l : `  - ${l}`)).join("\n")}`);
  if (result.missingText) console.log(`\n${result.missingText}`);
}
