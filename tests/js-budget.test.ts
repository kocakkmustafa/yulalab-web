import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOME_HTML_LIMIT, homeLanguages, packedSizes } from "../scripts/quality/home-html.mjs";
import { MEANT, oneEngineOnly } from "../scripts/quality/css-engines.mjs";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../scripts/quality/js-budget.mjs");
let root: string;
/** Every home page of a build; the English one is written by the test itself. */
const homes = (folder: string, html = "<html></html>") => {
  for (const language of SUPPORTED_LOCALES) if (language !== "en") writeFileSync(path.join(folder, `server/app/${language}.html`), html);
};

function chunk(name: string, size: number) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  // Pseudo-random bytes so gzip cannot collapse them.
  const buffer = Buffer.alloc(size);
  let seed = 7;
  for (let i = 0; i < size; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; buffer[i] = seed >> 16; }
  writeFileSync(file, buffer);
  return gzipSync(buffer, { level: 9 }).length;
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "js-budget-"));
  chunk("static/chunks/shared.js", 4000);
  chunk("static/chunks/app/[locale]/page.js", 2000);
  chunk("static/chunks/app/[locale]/projects/page.js", 1500);
  chunk("static/chunks/app/[locale]/lab/page.js", 1000);
  writeFileSync(path.join(root, "static/chunks/site.css"), ".a{-webkit-backdrop-filter:blur(1px);backdrop-filter:blur(1px)}");
  // Next 16 has no app-build-manifest.json: first-load JS is read from the prerendered HTML script tags.
  const page = (files: string[]) =>
    `<html><head>${files.map((f) => `<script src="/_next/${f}?dpl=x" async=""></script>`).join("")}<script src="/_next/static/chunks/legacy.js" noModule=""></script></head></html>`;
  mkdirSync(path.join(root, "server/app/en"), { recursive: true });
  homes(root);
  writeFileSync(path.join(root, "server/app/en.html"), page(["static/chunks/shared.js", "static/chunks/app/[locale]/page.js"]));
  writeFileSync(path.join(root, "server/app/en/projects.html"), page(["static/chunks/shared.js", "static/chunks/app/[locale]/projects/page.js"]));
  writeFileSync(path.join(root, "server/app/en/lab.html"), page(["static/chunks/shared.js", "static/chunks/app/[locale]/lab/page.js"]));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync("node", [script, "--root", root, ...args], { encoding: "utf8" });

describe("js-budget script", () => {
  it("passes with the default budget on a small fixture", () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("js-budget: geçti");
  });

  it("fails with exit 1 and names the exceeded route when the budget is cut", () => {
    const result = run("--max-home", "100", "--max-projects", "100000", "--max-total", "100000");
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/AŞILDI \/ ilk yük/);
    expect(result.stdout).toMatch(/ok\s+\/projects/);
    expect(result.stderr).toContain("bütçesi aşıldı");
  });

  it("stops the first load of either page at its own limit, which is never above the first one (YL-041)", () => {
    const limits = [...run().stdout.matchAll(/ilk yük JS .*? \/ (\d+) B/g)].map((m) => Number(m[1]));
    expect(limits).toHaveLength(3);
    expect(limits[0]).toBeLessThanOrEqual(167_000);
    expect(limits[1]).toBeLessThanOrEqual(177_000);
    expect(limits[2]).toBeLessThanOrEqual(170_000);
    const heavy = mkdtempSync(path.join(tmpdir(), "js-budget-heavy-"));
    try {
      mkdirSync(path.join(heavy, "static/chunks"), { recursive: true });
      mkdirSync(path.join(heavy, "server/app/en"), { recursive: true });
      // 172 KB that do not compress: under the limit of /projects, over the limits of the home page and the lab.
      writeFileSync(path.join(heavy, "static/chunks/big.js"), randomBytes(172_000));
      homes(heavy);
      const page = '<html><head><script src="/_next/static/chunks/big.js"></script></head></html>';
      writeFileSync(path.join(heavy, "server/app/en.html"), page);
      writeFileSync(path.join(heavy, "server/app/en/projects.html"), page);
      writeFileSync(path.join(heavy, "server/app/en/lab.html"), page);
      const result = spawnSync("node", [script, "--root", heavy], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/AŞILDI \/ ilk yük/);
      expect(result.stdout).toMatch(/AŞILDI \/lab ilk yük/);
      expect(result.stdout).toMatch(/ok\s+\/projects/);
    } finally {
      rmSync(heavy, { recursive: true, force: true });
    }
  });

  it("stops a first load split into too many files, whatever they weigh (YL-041)", () => {
    const limits = [...run().stdout.matchAll(/ilk yük dosya sayısı: \d+ \/ (\d+)/g)].map((m) => Number(m[1]));
    expect(limits).toHaveLength(3);
    for (const limit of limits) expect(limit).toBeLessThanOrEqual(9);
    const result = run("--max-files", "1");
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/AŞILDI \/lab ilk yük dosya sayısı: 2 \/ 1/);
    expect(result.stdout).toMatch(/ok\s+\/lab ilk yük JS/);
    expect(run("--max-files", "2").status).toBe(0);
  });

  it("keeps the limit for all files together at or below 600000 B (YL-041)", () => {
    expect(Number(/static\/chunks toplamı .*? \/ (\d+) B/.exec(run().stdout)![1])).toBeLessThanOrEqual(600_000);
  });

  it("stops a home page whose HTML is over 40 KB as the visitor gets it, in any language (YL-041)", () => {
    expect(homeLanguages()).toEqual([...SUPPORTED_LOCALES].sort());
    expect(HOME_HTML_LIMIT).toBeLessThanOrEqual(40_000);
    const file = path.join(root, "server/app/hi.html");
    try {
      // 20,500 random bytes in hex: about 41 KB raw, over 20 KB packed, so two different ones are over the limit and one is not.
      writeFileSync(file, randomBytes(20_500).toString("hex"));
      expect(run().status).toBe(0);
      writeFileSync(file, randomBytes(41_000).toString("hex"));
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/AŞILDI ana sayfa HTML hi \(zstd 4\d{4}, brotli 4\d{4}; yalnız bilgi: gzip \d+\): 4\d{4} \/ 40000 B/);
      expect(result.stdout.match(/ok +ana sayfa HTML/g)).toHaveLength(13);
      rmSync(file);
      expect(run().stderr).toContain("prerender HTML yok");
    } finally {
      writeFileSync(file, "<html></html>");
    }
  });

  it("measures what gzip cannot see: a repetition more than 32 KB away", () => {
    const text = randomBytes(17_000).toString("hex");
    const { zstd, brotli, gzip } = packedSizes(Buffer.from(text + randomBytes(200).toString("hex") + text));
    expect(Math.max(zstd, brotli)).toBeLessThan(20_000);
    expect(gzip).toBeGreaterThan(30_000);
  });

  it("fails when the total chunks budget is cut", () => {
    const result = run("--max-total", "100");
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/AŞILDI static\/chunks toplamı/);
  });

  it("stops a stylesheet that gives something to one engine only (YL-088)", () => {
    const file = path.join(root, "static/chunks/one.css");
    try {
      writeFileSync(file, "@media (width>1px){.glass{color:red;-webkit-backdrop-filter:blur(10px)}}");
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("chunks/one.css .glass: -webkit-backdrop-filter");
    } finally {
      rmSync(file, { force: true });
    }
    expect(run().stdout).toContain("ok     CSS for every engine (1 files)");
  });

  it("reads rules inside rules, keeps values and comments out, and lets the short list of meant ones pass (YL-088)", () => {
    expect(oneEngineOnly(".a{-moz-hyphens:auto;&:hover{-webkit-mask:none;mask:none}}")).toEqual([".a: -moz-hyphens"]);
    expect(oneEngineOnly(".a{transition:-webkit-transform 1s;--x:1}/* .b{-webkit-mask:none} */")).toEqual([]);
    expect(oneEngineOnly([...MEANT].map((name) => `.a{${name}:none}`).join(""))).toEqual([]);
    expect(MEANT.size).toBeLessThanOrEqual(8);
  });

  it("fails with exit 1 when there is no build output", () => {
    const result = spawnSync("node", [script, "--root", path.join(root, "missing")], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("prerender HTML yok");
  });
});
