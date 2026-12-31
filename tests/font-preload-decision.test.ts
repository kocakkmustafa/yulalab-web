import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FontPreload } from "@/components/layout/FontPreload";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { preloadedFonts } from "@/lib/font-preload";
import { buildHeadersFile, loadConfig } from "../scripts/cloudflare-static-config.mjs";
import { cloudflareHeaders } from "./helpers/cloudflare-headers-model";

// WEB-008: IBM Plex Mono is not preloaded (six files delayed the mobile LCP); its late swap
// must not shift layout, so the stack carries a metric-matched local fallback face, and code
// points Plex Mono lacks (Arabic) keep the Arial face they always had.
const root = path.resolve(__dirname, "..");
const layout = readFileSync(path.join(root, "src/app/[locale]/layout.tsx"), "utf8");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");

// Expected unicode-range of "Yula Mono Fallback": the code points that the twelve emitted
// IBM Plex Mono woff2 subset files really contain (cmap tables, restricted to each file's own
// unicode-range), 836 in total. It must be recomputed whenever the font package / its subsets
// change (read the built CSS and the woff2 files in .next/static/media).
const PLEX_MONO_CODE_POINTS = 836;
const PLEX_MONO_RANGE =
  "U+0000, U+000D, U+0020-007E, U+00A0-017F, U+018F, U+0192, U+01A0-01A1, U+01AF-01B0, U+01CD-01DC, U+01FA-01FF, U+0218-021B, U+0237, U+0259, U+02BB-02BC, U+02C6-02C7, U+02DA, U+02DC-02DD, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0400-045F, U+0472-0473, U+0490-049D, U+04A0-04A5, U+04AA-04AB, U+04AE-04B3, U+04B6-04BB, U+04C0-04C2, U+04CF-04D9, U+04DC-04DF, U+04E2-04E9, U+04EE-04F5, U+04F8-04F9, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+2013-2014, U+2018-201A, U+201C-201E, U+2020, U+2022, U+2026, U+2032-2033, U+2039-203A, U+2044, U+20A1, U+20A4, U+20A6, U+20A8-20AE, U+20B1-20B2, U+20B4-20B5, U+20B8-20BA, U+20BD, U+20BF, U+2113, U+2116, U+2122, U+2191, U+2193, U+2212, U+2215, U+2500-259F";
const ARABIC_BLOCKS: Array<[number, number]> = [
  [0x0590, 0x08ff],
  [0xfb1d, 0xfdff],
  [0xfe70, 0xfefe],
];

const parseRange = (text: string) => {
  const set = new Set<number>();
  for (const part of text.split(",")) {
    const m = part.trim().match(/^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/);
    expect(m, `bad unicode-range token "${part.trim()}"`).not.toBeNull();
    const lo = parseInt(m![1], 16);
    const hi = m![2] ? parseInt(m![2], 16) : lo;
    for (let c = lo; c <= hi; c++) set.add(c);
  }
  return set;
};
const formatRange = (set: Set<number>) => {
  const runs: Array<[number, number]> = [];
  for (const c of [...set].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && last[1] === c - 1) last[1] = c;
    else runs.push([c, c]);
  }
  const hex = (n: number) => `U+${n.toString(16).toUpperCase().padStart(4, "0")}`;
  return runs.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b).slice(2)}`)).join(", ");
};

// Comments are removed first so that a comment can never satisfy an assertion.
const stripJs = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const stripCss = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");

const block = (name: string) => {
  const start = layout.indexOf(`const ${name} = `);
  expect(start).toBeGreaterThan(-1);
  return stripJs(layout.slice(start, layout.indexOf("});", start)));
};

// The body of one @font-face, cut at its own closing brace.
const face = (family: string) => {
  const stripped = stripCss(css);
  const start = stripped.indexOf(`font-family: "${family}"`);
  expect(start).toBeGreaterThan(-1);
  const open = stripped.lastIndexOf("@font-face", start);
  expect(open).toBeGreaterThan(-1);
  expect(stripped.slice(open, start)).toMatch(/^@font-face\s*\{\s*$/);
  return stripped.slice(start, stripped.indexOf("}", start));
};

describe("font preload decision (WEB-008)", () => {
  it("IBM Plex Mono does not preload", () => {
    expect(block("plexMono")).toMatch(/^\s*preload:\s*false,\s*$/m);
    expect(block("plexMono")).not.toMatch(/preload:\s*true/);
  });

  it("the mono stack is exactly the two Yula faces, then the generic fonts, with the generated fallback off", () => {
    const plex = block("plexMono");
    expect(plex).toMatch(/^\s*adjustFontFallback:\s*false,\s*$/m);
    expect(plex).toMatch(
      /^\s*fallback:\s*\[\s*"Yula Mono Fallback",\s*"Yula Mono Glyph Fallback",\s*"ui-monospace",\s*"monospace"\s*\],\s*$/m,
    );
  });

  it("Yula Mono Fallback is a Courier-based face matched to Plex Mono and limited to Plex Mono's code points", () => {
    const f = face("Yula Mono Fallback");
    expect(f).toMatch(/src:\s*local\("Courier New"\)/);
    expect(f).not.toContain('local("Arial")');
    expect(f).toMatch(/size-adjust:\s*99\.98%;/);
    expect(f).toMatch(/ascent-override:\s*102\.52%;/);
    expect(f).toMatch(/descent-override:\s*27\.51%;/);
    expect(f).toMatch(/line-gap-override:\s*0%;/);
    const range = f.match(/unicode-range:\s*([^;]+);/);
    expect(range).not.toBeNull();
    const points = parseRange(range![1]);
    // Arabic (and its presentation forms) and the arrow U+2192 must stay outside, or they land in
    // Courier New for good.
    for (const [lo, hi] of ARABIC_BLOCKS) {
      const hit = [...points].filter((c) => c >= lo && c <= hi);
      expect(hit, `unicode-range intersects U+${lo.toString(16)}-${hi.toString(16)}`).toEqual([]);
    }
    expect(points.has(0x2192)).toBe(false);
    // The exact list: restoring a rare code point (Plex Mono has no glyph, Courier New does) is red.
    expect(points.size).toBe(PLEX_MONO_CODE_POINTS);
    expect(formatRange(points)).toBe(PLEX_MONO_RANGE);
  });

  it("Yula Mono Glyph Fallback is the Arial face Next used to generate", () => {
    const f = face("Yula Mono Glyph Fallback");
    expect(f).toMatch(/src:\s*local\("Arial"\);/);
    expect(f).toMatch(/size-adjust:\s*134\.59%;/);
    expect(f).toMatch(/ascent-override:\s*76\.16%;/);
    expect(f).toMatch(/descent-override:\s*20\.43%;/);
    expect(f).toMatch(/line-gap-override:\s*0%;/);
    expect(f).not.toContain("unicode-range");
  });
});

/** The characters a WOFF2 file has glyphs for: its `cmap` table, format 4 (the only one with these letters). */
function codePoints(file: string) {
  const data = readFileSync(file);
  let at = 48;
  const varint = () => {
    let value = 0;
    for (let byte = 128; byte & 128;) value = value * 128 + ((byte = data[at++]) & 127);
    return value;
  };
  let offset = 0;
  let cmap = -1;
  for (let i = data.readUInt16BE(12); i > 0; i--) {
    const flags = data[at++];
    const tag = flags & 63;
    if (tag === 63) at += 4;
    let length = varint();
    // glyf (10) and loca (11) are stored in another form unless their version is 3.
    if (tag === 10 || tag === 11 ? flags >> 6 !== 3 : flags >> 6 !== 0) length = varint();
    if (tag === 0) cmap = offset;
    offset += length;
  }
  const tables = brotliDecompressSync(data.subarray(at, at + data.readUInt32BE(20)));
  const found = new Set<number>();
  for (let i = 0; i < tables.readUInt16BE(cmap + 2); i++) {
    const t = cmap + tables.readUInt32BE(cmap + 8 + 8 * i);
    if (tables.readUInt16BE(t) !== 4) continue;
    const size = tables.readUInt16BE(t + 6);
    for (let k = 0; k < size; k += 2) {
      const end = tables.readUInt16BE(t + 14 + k);
      const start = tables.readUInt16BE(t + 16 + size + k);
      for (let c = start; c <= end && c !== 0xffff; c++) found.add(c);
    }
  }
  return found;
}

describe("Hanken Grotesk: each language asks early only for the files it is set in (YL-041b)", () => {
  const fontDir = path.join(root, "public/brand/fonts");
  const files = readdirSync(fontDir).filter((name) => name.endsWith(".woff2"));
  const faces = [...stripCss(css).matchAll(/@font-face\s*\{([^}]*)\}/g)]
    .map((m) => m[1])
    .filter((body) => /font-family:\s*"Hanken Grotesk"/.test(body))
    .map((body) => ({
      body,
      file: body.match(/url\("\/brand\/fonts\/([^"]+)"\) format\("woff2"\)/)![1],
      range: parseRange(body.match(/unicode-range:\s*([^;]+);/)![1]),
    }));
  const faceOf = (subset: string) => faces.find((f) => new RegExp(`^hanken-grotesk-${subset}-[0-9a-f]{12}\\.woff2$`).test(f.file))!;

  /** Letters that a file has (and the basic Latin one has not) in the interface texts of a language. */
  const letters = (locale: string, subset: string) => {
    const texts = JSON.stringify(JSON.parse(readFileSync(path.join(root, `messages/${locale}.json`), "utf8")));
    const basic = faceOf("latin").range;
    const extended = faceOf(subset).range;
    return [...texts].filter((c) => extended.has(c.codePointAt(0)!) && !basic.has(c.codePointAt(0)!)).length;
  };
  /** Languages whose own rule in globals.css sets the text in a system font. */
  const systemFont = new Set(
    [...stripCss(css).matchAll(/html\[lang="([^"]+)"\]\s*\{([^}]*)\}/g)]
      .filter((m) => /--font-sans:/.test(m[2]) && !/Hanken/.test(m[2]))
      .map((m) => m[1]),
  );

  it.each([...SUPPORTED_LOCALES])("%s", (locale) => {
    const wanted = systemFont.has(locale)
      ? []
      : [faceOf("latin").file, ...(letters(locale, "latin-tr-pl") > 0 ? [faceOf("latin-tr-pl").file] : [])];
    // YL-041: the whole extended file (20 KB) belongs to no language of its own.
    expect(systemFont.has(locale) ? 0 : letters(locale, "latin-ext")).toBe(0);
    expect(preloadedFonts(locale)).toEqual(wanted.map((file) => `/brand/fonts/${file}`));

    const html = renderToStaticMarkup(createElement("html", null, createElement("head", null, createElement(FontPreload, { locale })), createElement("body")));
    const links = [...html.matchAll(/<link[^>]*>/g)].map((m) => m[0]);
    expect(links).toHaveLength(wanted.length);
    for (const [i, link] of links.entries()) {
      expect(link).toContain('rel="preload"');
      expect(link).toContain(`href="/brand/fonts/${wanted[i]}"`);
      expect(link).toContain('as="font"');
      expect(link).toContain('type="font/woff2"');
      expect(link).toMatch(/crossorigin=""/i); // without it the browser fetches the file twice
    }
  });

  it("the split is real: two languages need letters outside the Latin file, five use system fonts", () => {
    expect(SUPPORTED_LOCALES.filter((l) => preloadedFonts(l).length === 2)).toEqual(["tr", "pl"]);
    expect([...systemFont].sort()).toEqual(["ar", "hi", "ja", "ko", "zh-Hans"]);
  });

  it("only the class font-hanken names Hanken: a language with system fonts never comes to it, and so never fetches it late", async () => {
    // At the end of such a list the browser asks for the file when the system fonts lack one character, after the first
    // layout: the text above grows or shrinks and the page moves.
    const lists = [...stripCss(css).replace(/@font-face\s*\{[^}]*\}/g, "").matchAll(/([^{};]+)\{([^{}]*Hanken Grotesk[^{}]*)\}/g)].map((m) => m[1].trim());
    expect(lists).toEqual([".font-hanken"]);
    const { default: tailwind } = await import("../tailwind.config");
    const families = (tailwind.theme!.extend as { fontFamily: Record<string, string[]> }).fontFamily;
    for (const name of ["sans", "display", "grotesk"]) expect(families[name], name).toEqual([`var(--font-${name})`, "system-ui", "sans-serif"]);
    expect(JSON.stringify(families)).not.toContain("Hanken");
  });

  it("the last heading of the 3D opening asks for no Latin file in the five languages with system fonts (YL-090)", () => {
    const opening = stripCss(readFileSync(path.join(root, "src/components/experience/Experience.module.css"), "utf8"));
    const heading = opening.match(/\.stellaTitle\s*\{[^{}]*font-family:([^;]+);/)![1];
    const ours = new Set([...stripCss(css).matchAll(/@font-face\s*\{[^}]*font-family:\s*("[^"]+")/g)].map((m) => m[1]));
    expect([...ours]).toContain('"Hanken Grotesk"');
    /** The heading's list with --font-grotesk and --font-sans as this language sets them. */
    const listIn = (locale: string) => {
      const own = [...stripCss(css).matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === `html[lang="${locale}"]`).map((m) => m[2]).join(";");
      const value = (name: string) => [...own.matchAll(new RegExp(`--font-${name}:\\s*([^;]+)`, "g"))].at(-1)?.[1];
      const sans = value("sans") ?? '"Hanken Grotesk", "Hanken Grotesk Fallback"';
      return heading.replace("var(--font-grotesk)", value("grotesk") ?? "var(--font-sans)").replace("var(--font-sans)", sans);
    };
    for (const locale of SUPPORTED_LOCALES) {
      const named = [...ours].filter((name) => listIn(locale).includes(name));
      if (systemFont.has(locale)) expect(named, locale).toEqual([]);
      else expect(named, locale).toContain('"Hanken Grotesk"');
    }
  });

  it("the small file has every letter it is declared for, and no other file is declared for them (YL-041)", () => {
    const { file, range } = faceOf("latin-tr-pl");
    expect([...range].sort((a, b) => a - b).filter((c) => !codePoints(path.join(fontDir, file)).has(c))).toEqual([]);
    expect([..."ğĞşŞİąĄćĆęĘłŁńŃśŚźŹżŻ"].filter((c) => !range.has(c.codePointAt(0)!))).toEqual([]);
    for (const other of faces.filter((f) => f.file !== file)) expect([...range].filter((c) => other.range.has(c)), other.file).toEqual([]);
    expect(statSync(path.join(fontDir, file)).size).toBeLessThan(6_000);
  });

  it("every file is declared once, and its name carries its own content hash", () => {
    expect(faces.map((f) => f.file).sort()).toEqual([...files].sort());
    for (const file of files) {
      const hash = createHash("sha256").update(readFileSync(path.join(fontDir, file))).digest("hex");
      expect(file).toContain(`-${hash.slice(0, 12)}.woff2`);
    }
  });

  it("a browser may keep the files for good, by Next and by the file of the host", async () => {
    const rule = "public, max-age=31536000, immutable";
    // Cloudflare serves public/ without Next's own headers: the built _headers file has to carry the rule too.
    const { headers } = await loadConfig();
    for (const file of files) expect(cloudflareHeaders(buildHeadersFile(headers), `/brand/fonts/${file}`)["cache-control"], file).toBe(rule);
    const { default: config } = (await import("../next.config.mjs")) as unknown as { default: { headers: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>> } };
    const entry = (await config.headers()).filter((e) => e.source === "/brand/fonts/:path*");
    expect(entry.map((e) => e.headers)).toEqual([[{ key: "Cache-Control", value: rule }]]);
  });

  it("the faces look as next/font made them: order, weight range, swap and the Arial fallback", () => {
    expect(faces.map((f) => f.file.replace(/^hanken-grotesk-(.*)-[0-9a-f]{12}\.woff2$/, "$1"))).toEqual(["cyrillic-ext", "vietnamese", "latin-ext", "latin-tr-pl", "latin"]);
    for (const { body } of faces) {
      expect(body).toMatch(/font-style:\s*normal;/);
      expect(body).toMatch(/font-weight:\s*100 900;/);
      expect(body).toMatch(/font-display:\s*swap;/);
    }
    const f = face("Hanken Grotesk Fallback");
    expect(f).toMatch(/src:\s*local\("Arial"\);/);
    expect(f).toMatch(/ascent-override:\s*99\.07%;/);
    expect(f).toMatch(/descent-override:\s*30\.02%;/);
    expect(f).toMatch(/line-gap-override:\s*0%;/);
    expect(f).toMatch(/size-adjust:\s*100\.94%;/);
    expect(stripCss(css)).toContain('.font-hanken { --font-sans: "Hanken Grotesk", "Hanken Grotesk Fallback"; }');
    expect(layout).toContain("className={`font-hanken ${plexMono.variable}`}");
  });
});
