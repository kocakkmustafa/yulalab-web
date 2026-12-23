// WEB-008 P4-a: the full `motion` bundle of framer-motion is imported nowhere in src.
// YL-041: and no page loads the library at all. All it did on a page was one fade (PageTransition), which is a CSS
// transition now; it cost script before the first view and 19 KB more after it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const named = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]!);

function resolve(from: string, name: string): string | undefined {
  const base = name.startsWith("@/") ? path.join("src", name.slice(2)) : name.startsWith(".") ? path.join(path.dirname(from), name) : undefined;
  if (!base) return undefined;
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find((f) => existsSync(f) && statSync(f).isFile());
}

/** Everything the pages import, directly or through other files, also on demand. */
function reachedFromPages() {
  const seen = new Set<string>();
  const next = sourceFiles("src/app");
  while (next.length) {
    const file = next.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    for (const name of named(file)) {
      const found = resolve(file, name);
      if (found) next.push(found);
    }
  }
  return [...seen];
}

describe("framer-motion", () => {
  it("no src file imports the full `motion` component or uses `motion.`", () => {
    const offenders = sourceFiles("src").filter((file) => {
      const text = readFileSync(file, "utf8");
      const importsMotion = /import\s*\{[^}]*\bmotion\b[^}]*\}\s*from\s*["']framer-motion["']/.test(text);
      return importsMotion || /<motion\./.test(text) || /\bmotion\.create\(/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("no page reaches the library, neither at once nor on demand", () => {
    const files = reachedFromPages();
    // The walk really goes through the site: parts of the layout, and one that is only imported on demand.
    for (const file of ["src/components/layout/PageTransition.tsx", "src/components/layout/SiteEffects.tsx", "src/components/experience/SceneHost.tsx"]) expect(files).toContain(file);
    expect(files.filter((file) => /\.tsx?$/.test(file) && named(file).some((name) => /^(framer-motion|motion)(\/|$)/.test(name)))).toEqual([]);
  });

  it("and the library is not installed", () => {
    const { dependencies, devDependencies } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(Object.keys({ ...dependencies, ...devDependencies }).filter((name) => /^(framer-motion|motion)$/.test(name))).toEqual([]);
    expect(readFileSync("pnpm-lock.yaml", "utf8")).not.toMatch(/framer-motion|motion-dom/);
  });
});
