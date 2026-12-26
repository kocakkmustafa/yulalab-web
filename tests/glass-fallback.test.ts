import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// WEB-UX-05g, design G5. Playwright 1.62 cannot emulate
// `prefers-reduced-transparency` nor an engine without backdrop-filter, so the
// fallback is proven on the stylesheet itself: both guarded blocks exist, come
// after every glass definition (they must win the cascade), turn glass into a
// flat opaque token surface, and add no colour. No glass rule blurs (YL-088).
const css = readFileSync(join(__dirname, "..", "src", "app", "globals.css"), "utf8");

function blockAfter(header: string): string {
  const start = css.indexOf(header);
  expect(start, `${header} missing`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated ${header}`);
}

const HEADERS = [
  "@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))",
  "@media (prefers-reduced-transparency: reduce)",
];

describe("glass flat fallback (G5)", () => {
  for (const header of HEADERS) {
    describe(header, () => {
      const block = blockAfter(header);

      it("comes after every .glass / .glass-accent definition", () => {
        const lastGlass = Math.max(css.lastIndexOf("\n.glass {"), css.lastIndexOf("\n.glass-accent {"));
        expect(css.indexOf(header)).toBeGreaterThan(lastGlass);
      });

      it(".glass is a flat opaque token surface", () => {
        const rule = /\.glass\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
        expect(rule).toMatch(/background:\s*rgb\(var\(--yula-ink-850\)\)\s*;/);
      });

      it(".glass-accent keeps the accent trace on the same token", () => {
        const rule = /\.glass-accent\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
        expect(rule).toContain("var(--accent");
        expect(rule).toContain("rgb(var(--yula-ink-850))");
      });

      it("introduces no new colour value", () => {
        expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(block).not.toMatch(/\brgba?\(\s*\d/);
        expect(block).not.toMatch(/\bhsla?\(/);
      });
    });
  }

  it("no glass rule blurs, and no blur is written in Safari's spelling by hand (YL-088)", () => {
    const rules = [...css.matchAll(/^\s*\.glass(?:-accent)?\s*\{([^}]*)\}/gm)].map((m) => m[1]);
    expect(rules.length).toBeGreaterThanOrEqual(7);
    expect(rules.filter((rule) => rule.includes("backdrop-filter"))).toEqual([]);
    expect(css).not.toMatch(/-webkit-backdrop-filter:(?! blur\(1px\)\))/);
  });

  it("no box of the 3D opening blurs what lies behind it, in any browser (YL-085)", () => {
    const opening = readFileSync(join(__dirname, "..", "src", "components", "experience", "Experience.module.css"), "utf8");
    expect(opening).toContain(".soundPrompt");
    expect(opening).not.toContain("backdrop-filter");
  });
});
