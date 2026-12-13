import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { CLIENT_MESSAGE_PATHS, pickMessages } from "@/i18n/client-namespaces";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const catalogue = (locale: string) => JSON.parse(readFileSync(path.join(ROOT, `messages/${locale}.json`), "utf8"));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

/** Files reachable from any "use client" file through static imports. */
function clientReachable(): Set<string> {
  const files = walk(SRC);
  const seen = new Set<string>();
  const queue = files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const target = resolveImport(file, m[1]);
      if (target) queue.push(target);
    }
  }
  return seen;
}

// "home" is only a broad handle in the byte-pinned Header (guarded by the Header test below).
const covered = (ns: string) => CLIENT_MESSAGE_PATHS.some((p) => ns === p || ns.startsWith(`${p}.`) || (ns === "home" && p === "home.doors"));

describe("client message subset", () => {
  it("covers every useTranslations namespace reachable from a client file", () => {
    const missing: string[] = [];
    for (const file of clientReachable()) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/useTranslations\(\s*(?:["']([^"']+)["'])?\s*\)/g)) {
        if (!m[1] || !covered(m[1])) missing.push(`${path.relative(ROOT, file)}: ${m[1] ?? "(no namespace)"}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("Header (byte-pinned) reads only home.doors.* through its broad `home` handle", () => {
    const text = readFileSync(path.join(SRC, "components/layout/Header.tsx"), "utf8");
    const uses = [...text.matchAll(/tHome\(([^)]*)\)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.every((u) => u.startsWith("`doors."))).toBe(true);
  });

  it("keeps the experience namespace needed by the W8 loader", () => {
    expect(CLIENT_MESSAGE_PATHS).toContain("experience");
  });

  it.each(SUPPORTED_LOCALES)("%s: subset has every required path and nothing else", (locale) => {
    const full = catalogue(locale);
    const subset = pickMessages(full);
    for (const p of CLIENT_MESSAGE_PATHS) {
      const [top, ...rest] = p.split(".");
      expect(Object.keys(subset)).toContain(top);
      let a: any = full[top];
      let b: any = subset[top];
      for (const part of rest) { a = a[part]; b = b[part]; }
      expect(b).toEqual(a);
    }
    const allowedTop = new Set(CLIENT_MESSAGE_PATHS.map((p) => p.split(".")[0]));
    expect(Object.keys(subset).every((k) => allowedTop.has(k))).toBe(true);
    // partial paths keep only their subtree
    expect(Object.keys(subset.home as object)).toEqual(["doors"]);
    expect(Object.keys(subset.studio as object)).toEqual(["form"]);
    expect(JSON.stringify(subset).length).toBeLessThan(JSON.stringify(full).length / 2);
  });
});
