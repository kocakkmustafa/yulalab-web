import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * WEB-180-F — no route may use ISR. The site is fully static: nothing time-derived
 * is printed into the HTML (WEB-180-B), so a `revalidate` export is a regression.
 *
 * `revalidate` is a static export that Next reads by parsing the module, so reading
 * the source the same way tests the real thing. The second test observes the actual
 * build output when one exists.
 */
const root = path.resolve(import.meta.dirname, "..");
const ROUTES = [
  "src/app/[locale]/page.tsx",
  "src/app/[locale]/transparency/page.tsx",
  "src/app/[locale]/operating-system/page.tsx",
  "src/app/[locale]/projects/[slug]/page.tsx",
  "src/app/[locale]/lab/page.tsx",
];
// Routes whose render must not read the clock at all (revalidate 0 / no
// regeneration means a clock read would freeze at build and mislead).
// The home page is excluded: its flag-on W8 path still reads `now` (separate W8 change).
const NO_CLOCK_ROUTES = ROUTES.filter((r) => !r.endsWith("[locale]/page.tsx"));

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const REVALIDATE = /export\s+const\s+revalidate\b/;
const FORCE_DYNAMIC = /export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/;

describe("route rendering mode: fully static", () => {
  for (const route of ROUTES) {
    it(`${route} declares no revalidate (revalidate 0 / SSG) and is not force-dynamic`, () => {
      const source = stripComments(readFileSync(path.resolve(root, route), "utf8"));
      expect(REVALIDATE.test(source), "ISR was removed (WEB-180-F)").toBe(false);
      expect(FORCE_DYNAMIC.test(source)).toBe(false);
    });
  }

  for (const route of NO_CLOCK_ROUTES) {
    it(`${route} does not read the clock at render`, () => {
      const source = stripComments(readFileSync(path.resolve(root, route), "utf8"));
      expect(/new Date\(\s*\)|Date\.now\s*\(/.test(source)).toBe(false);
    });
  }

  it("no page or route source under src/app exports revalidate", () => {
    // Walk via git-free fs listing to catch new routes too.
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name) && REVALIDATE.test(stripComments(readFileSync(full, "utf8")))) {
          hits.push(path.relative(root, full));
        }
      }
    };
    walk(path.resolve(root, "src/app"));
    expect(hits).toEqual([]);
  });

  it("is reflected in the build output when a build is present", () => {
    // Skipped rather than failed when there is no build; the source assertions
    // above always run, so this is an extra observation.
    const manifest = path.resolve(root, ".next/prerender-manifest.json");
    if (!existsSync(manifest)) return;
    const data = JSON.parse(readFileSync(manifest, "utf8")) as {
      routes?: Record<string, { initialRevalidateSeconds?: number | false }>;
    };
    for (const [route, cfg] of Object.entries(data.routes ?? {})) {
      expect(cfg.initialRevalidateSeconds, `${route} regenerates (ISR)`).toBe(false);
    }
  });
});

describe("the guard itself", () => {
  it("is not satisfied by a commented-out declaration", () => {
    const commented = stripComments(`
      // export const revalidate = 900;
      /* export const revalidate = 900; */
      export default function Page() { return null; }
    `);
    expect(REVALIDATE.test(commented)).toBe(false);
  });

  it("still sees a real declaration next to comments", () => {
    const real = stripComments(`
      // revalidate was removed; do not bring it back
      export const revalidate = 900;
    `);
    expect(REVALIDATE.test(real)).toBe(true);
  });
});
