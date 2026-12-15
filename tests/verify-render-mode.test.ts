import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WEB-180-F — scripts/verify-render-mode.mjs is reversed: the site is fully static,
 * so ANY route with a revalidate window fails the check and a manifest where every
 * route is `initialRevalidateSeconds: false` passes. Runs the real script against a
 * fabricated prerender manifest.
 */
const SCRIPT = path.resolve(__dirname, "../scripts/verify-render-mode.mjs");

function run(routes: Record<string, number | false> | null) {
  const cwd = mkdtempSync(path.join(tmpdir(), "render-mode-"));
  mkdirSync(path.join(cwd, ".next"));
  const manifest = {
    routes: Object.fromEntries(
      Object.entries(routes ?? {}).map(([r, s]) => [r, { initialRevalidateSeconds: s }]),
    ),
  };
  writeFileSync(path.join(cwd, ".next/prerender-manifest.json"), JSON.stringify(manifest));
  const res = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8" });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

describe("verify-render-mode: no ISR", () => {
  it("passes when every route is fully static", () => {
    const r = run({ "/tr": false, "/en": false, "/tr/transparency": false, "/en/projects/lifeos": false });
    expect(r.code).toBe(0);
    expect(r.out).toContain("4 prerendered routes, 0 revalidate");
  });

  it("fails when the home page revalidates", () => {
    const r = run({ "/tr": 3600, "/tr/transparency": false });
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ /tr →");
  });

  it("fails when any other route revalidates, however long the window", () => {
    const r = run({ "/tr": false, "/en/projects/lifeos": 900, "/en/lab": 86400 });
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ /en/projects/lifeos");
    expect(r.out).toContain("✗ /en/lab");
  });

  it("fails rather than passing vacuously on an empty manifest", () => {
    const r = run(null);
    expect(r.code).toBe(1);
  });

  function runWithFile(rel: string, text: string) {
    const cwd = mkdtempSync(path.join(tmpdir(), "render-mode-"));
    mkdirSync(path.join(cwd, ".next/server/app"), { recursive: true });
    mkdirSync(path.join(cwd, ".next/static/chunks"), { recursive: true });
    writeFileSync(path.join(cwd, ".next/prerender-manifest.json"), JSON.stringify({ routes: { "/en": { initialRevalidateSeconds: false } } }));
    writeFileSync(path.join(cwd, ".next", rel), text);
    const res = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8" });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  }
  const registry = JSON.parse(readFileSync(path.resolve(__dirname, "../public/portfolio-registry.json"), "utf8"));
  const claims = registry.products.flatMap((p: { claims: { id: string; statementEn: string }[] }) => p.claims).filter((c: { statementEn: string }) => c.statementEn);
  const known = claims.find((c: { id: string }) => c.id === "braavolabs-primitive-count");

  it("fails when a page carries a time-limited claim sentence (flag-off build, auditor hit > 0)", () => {
    const r = runWithFile("server/app/en.html", `<p>${known.statementEn}</p>`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("time-limited claim text found");
    expect(r.out).toContain("server/app/en.html");
  });

  it("fails on a single claim hit in a client chunk (no exceptions)", () => {
    const r = runWithFile("static/chunks/1-abc.js", `x="${known.statementEn}"`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("static/chunks/1-abc.js");
  });

  it("fails on a claim hit in RSC output", () => {
    const r = runWithFile("server/app/en.rsc", `1:"${known.statementEn}"`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("server/app/en.rsc");
  });

  it("passes on clean output with no claim text", () => {
    const r = runWithFile("static/chunks/1-abc.js", `x="nothing time-limited here"`);
    expect(r.code).toBe(0);
    expect(r.out).toContain("0 claim hits");
  });

  it("fails when there is no manifest", () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "render-mode-"));
    const res = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8" });
    expect(res.status).toBe(1);
  });
});
