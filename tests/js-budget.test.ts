import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../scripts/quality/js-budget.mjs");
let root: string;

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
  // Next 16 has no app-build-manifest.json: first-load JS is read from the prerendered HTML script tags.
  const page = (files: string[]) =>
    `<html><head>${files.map((f) => `<script src="/_next/${f}?dpl=x" async=""></script>`).join("")}<script src="/_next/static/chunks/legacy.js" noModule=""></script></head></html>`;
  mkdirSync(path.join(root, "server/app/en"), { recursive: true });
  writeFileSync(path.join(root, "server/app/en.html"), page(["static/chunks/shared.js", "static/chunks/app/[locale]/page.js"]));
  writeFileSync(path.join(root, "server/app/en/projects.html"), page(["static/chunks/shared.js", "static/chunks/app/[locale]/projects/page.js"]));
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
    expect(limits).toHaveLength(2);
    expect(limits[0]).toBeLessThanOrEqual(184_000);
    expect(limits[1]).toBeLessThanOrEqual(194_000);
    const heavy = mkdtempSync(path.join(tmpdir(), "js-budget-heavy-"));
    try {
      mkdirSync(path.join(heavy, "static/chunks"), { recursive: true });
      mkdirSync(path.join(heavy, "server/app/en"), { recursive: true });
      // 190 KB that do not compress: under the limit of /projects, over the limit of the home page.
      writeFileSync(path.join(heavy, "static/chunks/big.js"), randomBytes(190_000));
      const page = '<html><head><script src="/_next/static/chunks/big.js"></script></head></html>';
      writeFileSync(path.join(heavy, "server/app/en.html"), page);
      writeFileSync(path.join(heavy, "server/app/en/projects.html"), page);
      const result = spawnSync("node", [script, "--root", heavy], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/AŞILDI \/ ilk yük/);
      expect(result.stdout).toMatch(/ok\s+\/projects/);
    } finally {
      rmSync(heavy, { recursive: true, force: true });
    }
  });

  it("fails when the total chunks budget is cut", () => {
    const result = run("--max-total", "100");
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/AŞILDI static\/chunks toplamı/);
  });

  it("fails with exit 1 when there is no build output", () => {
    const result = spawnSync("node", [script, "--root", path.join(root, "missing")], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("prerender HTML yok");
  });
});
