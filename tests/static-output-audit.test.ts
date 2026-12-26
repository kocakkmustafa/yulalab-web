import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keepDates } from "@/lib/locale-format";

const script = path.resolve(import.meta.dirname, "../scripts/quality/static-output-audit.mjs");
let tmp: string;
let root: string;
let cleanRoot: string;
let registry: string;
let messages: string;

const STATEMENT_EN = "Nine primitives: A, B, C.";
const STATEMENT_TR = "Dokuz primitif: A, B, C.";
const STATEMENT_DE = "Neun Primitive: A, B, C.";
const SCOPE_EN = "The number of primitive types; not the size of the space.";

function put(base: string, rel: string, body: string) {
  const file = path.join(base, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
}

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "static-audit-"));
  root = path.join(tmp, "dirty");
  cleanRoot = path.join(tmp, "clean");
  registry = path.join(tmp, "registry.json");
  messages = path.join(tmp, "messages");
  writeFileSync(registry, JSON.stringify({
    asOf: "2026-12-04",
    products: [{
      slug: "p",
      claims: [{
        id: "p-count", statementTr: STATEMENT_TR, statementEn: STATEMENT_EN,
        scopeTr: "Kapsam metni sayisi.", scopeEn: SCOPE_EN,
        figures: ["9"], figureWords: { "9": { tr: "Dokuz", en: "Nine" } },
      }],
    }],
  }));
  put(tmp, "messages/content-de.json", JSON.stringify({ [STATEMENT_EN]: STATEMENT_DE }));

  put(root, "prerender-manifest.json", JSON.stringify({
    version: 4,
    routes: {
      "/en": { initialRevalidateSeconds: 3600, srcRoute: "/[locale]" },
      "/tr": { initialRevalidateSeconds: 3600, srcRoute: "/[locale]" },
      "/en/lab": { initialRevalidateSeconds: 900, srcRoute: "/[locale]/lab" },
      "/en/static": { initialRevalidateSeconds: false, srcRoute: "/[locale]/static" },
    },
    dynamicRoutes: {},
  }));
  // Uretilmis sayfalar: bir tanesi iddiayi (HTML kacisli) ve /_next/image tasir.
  put(root, "server/app/en.html", `<p>${STATEMENT_EN.replace(/'/g, "&#x27;")}</p><img src="/_next/image?u=1">`);
  put(root, "server/app/en.rsc", `1:"${STATEMENT_EN}"`);
  put(root, "server/app/de.html", `<p>${STATEMENT_DE}</p>`);
  put(root, "server/app/tr.html", `<p>sade</p>`);
  put(root, "server/app/en/lab.html", `<p>${SCOPE_EN}</p> Nine`);
  put(root, "server/app/portfolio-registry.json", STATEMENT_EN); // hariç
  put(root, "static/chunks/app.js", `"${STATEMENT_TR}"`);
  put(root, "server/app/opengraph-image/route.js", `__webpack_require__.X(0,[111],()=>1)`);
  put(root, "server/chunks/111.js", `module.exports=require("node:fs")`);
  put(root, "server/chunks/222.js", `module.exports=require("node:fs")`);

  put(cleanRoot, "prerender-manifest.json", JSON.stringify({ version: 4, routes: {}, dynamicRoutes: {} }));
  put(cleanRoot, "server/app/en.html", "<p>temiz</p>");
  put(cleanRoot, "static/chunks/a.js", "x");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const run = (r: string, ...args: string[]) =>
  spawnSync("node", [script, "--root", r, "--registry", registry, "--messages", messages, "--json", ...args], { encoding: "utf8" });

describe("static-output-audit", () => {
  it("finds an Arabic claim whose date stands between the two invisible signs", () => {
    const dir = path.join(tmp, "arabic");
    const [en, ar] = ["14 providers, as of 2026-11-14.", "14 مزوّدًا في 2026-11-14."];
    put(dir, "registry.json", JSON.stringify({ products: [{ slug: "p", claims: [{ id: "p-date", statementEn: en }] }] }));
    put(dir, "messages/content-ar.json", JSON.stringify({ [en]: ar }));
    const hits = (page: string) => {
      put(dir, "out/server/app/ar.html", page);
      put(dir, "out/prerender-manifest.json", JSON.stringify({ version: 4, routes: {}, dynamicRoutes: {} }));
      const seen = spawnSync("node", [script, "--root", path.join(dir, "out"), "--registry", path.join(dir, "registry.json"), "--messages", path.join(dir, "messages"), "--json"], { encoding: "utf8" });
      return seen.stdout.includes("p-date");
    };
    expect(hits("<p>clean</p>")).toBe(false);
    expect(hits(`<p>${ar}</p>`)).toBe(true);
    expect(keepDates(ar, "ar")).not.toBe(ar);
    expect(hits(`<p>${keepDates(ar, "ar")}</p>`)).toBe(true);
  });

  it("report mode: exits 0 and measures every section", () => {
    const res = run(root);
    expect(res.status).toBe(0);
    const j = JSON.parse(res.stdout);
    expect(j.mode).toBe("report");
    expect(j.revalidate.count).toBe(2);
    expect(j.revalidate.prerenderedPaths).toBe(3);
    expect(j.revalidate.sourceRoutes.map((s: { srcRoute: string }) => s.srcRoute)).toEqual(["/[locale]", "/[locale]/lab"]);
    // en.html, en.rsc, de.html (cumle) + static/chunks/app.js (tr cumle) + lab.html (kapsam)
    expect(j.claims.statementHits).toBe(4);
    expect(j.claims.scopeHits).toBe(1);
    expect(j.claims.claimHits).toBe(5);
    expect(j.claims.figureWordHits).toBeGreaterThan(0);
    expect(j.claims.hits.some((h: { file: string }) => h.file.endsWith("portfolio-registry.json"))).toBe(false);
    expect(j.claims.hits.some((h: { file: string; langs: string[] }) => h.file === "server/app/de.html" && h.langs.includes("de"))).toBe(true);
    expect(j.imageAndFs.imagePages).toEqual(["/en"]);
    expect(j.imageAndFs.fsRoutes.map((r: { route: string }) => r.route)).toEqual(["/opengraph-image"]);
    expect(j.imageAndFs.unattributedFsChunks).toEqual(["222.js"]);
    expect(j.sizes.clientJs.files).toBe(1);
    expect(j.sizes.clientJs.gzipBytes).toBeGreaterThan(0);
    expect(j.sizes.perLocaleHtmlRsc.en.rscBytes).toBeGreaterThan(0);
    expect(j.sizes.perLocaleHtmlRsc.en.htmlBytes).toBeGreaterThan(0);
    expect(j.sizes.serverDirBytes).toBeGreaterThan(0);
  });

  it("report mode stays green even with findings; summary is readable", () => {
    const res = spawnSync("node", [script, "--root", root, "--registry", registry, "--messages", messages], { encoding: "utf8" });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("1. ISR: 2 kaynak rota");
    expect(res.stdout).toContain("--- JSON ---");
  });

  it("--strict fails with exit 1 when ISR or claim hits are non-zero", () => {
    const res = run(root, "--strict");
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("ISR rota sayisi 2");
    expect(res.stderr).toContain("iddia cumle/kapsam isabeti 5");
  });

  it("--strict passes on a clean tree", () => {
    const res = run(cleanRoot, "--strict");
    expect(res.status).toBe(0);
    const j = JSON.parse(res.stdout);
    expect(j.revalidate.count).toBe(0);
    expect(j.claims.claimHits).toBe(0);
  });

  it("WEB-180-E: says there is no runtime sharp when the loader is custom and no app file requires it", () => {
    const ok = path.join(tmp, "custom-loader");
    put(ok, "required-server-files.json", JSON.stringify({ config: { images: { loader: "custom" } } }));
    put(ok, "server/app/en.html", "<p>x</p>");
    put(ok, "server/chunks/1.js", `require("sharp-like-name-is-not-sharp")`);
    const res = run(ok, "--strict");
    expect(res.status).toBe(0);
    const j = JSON.parse(res.stdout);
    expect(j.imageRuntime).toMatchObject({ found: true, loader: "custom", appSharpFiles: [], runtimeSharp: false });
    const text = spawnSync("node", [script, "--root", ok, "--registry", registry, "--messages", messages, "--summary"], { encoding: "utf8" });
    expect(text.stdout).toContain("5. Gorsel: yukleyici custom · calisma zamaninda sharp: yok");
  });

  it("WEB-180-E: --strict fails when the default loader is on or an app file requires sharp", () => {
    const def = path.join(tmp, "default-loader");
    put(def, "required-server-files.json", JSON.stringify({ config: { images: { loader: "default" } } }));
    put(def, "server/app/en.html", "<p>x</p>");
    const a = run(def, "--strict");
    expect(a.status).toBe(1);
    expect(a.stderr).toContain("gorsel yukleyici default");
    // W8 flag-on build keeps the default loader on purpose: reported, not a strict failure, and runtime sharp is "VAR".
    const w8 = path.join(tmp, "w8-default-loader");
    put(w8, "required-server-files.json", JSON.stringify({ config: { images: { loader: "default" }, env: { NEXT_PUBLIC_W8_EXPERIENCE: "1" } } }));
    put(w8, "server/app/en.html", "<p>x</p>");
    const c = run(w8, "--strict");
    expect(c.status).toBe(0);
    expect(JSON.parse(c.stdout).imageRuntime).toMatchObject({ loader: "default", w8Flag: true, runtimeSharp: true });
    const withSharp = path.join(tmp, "app-sharp");
    put(withSharp, "required-server-files.json", JSON.stringify({ config: { images: { loader: "custom" } } }));
    put(withSharp, "server/chunks/9.js", `const s=require("sharp");`);
    const b = run(withSharp, "--strict");
    expect(b.status).toBe(1);
    expect(b.stderr).toContain("sharp");
    expect(JSON.parse(b.stdout).imageRuntime.appSharpFiles).toEqual(["server/chunks/9.js"]);
  });

  it("exits 2 when the root is missing", () => {
    const res = run(path.join(tmp, "yok"));
    expect(res.status).toBe(2);
  });
});
