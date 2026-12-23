// @vitest-environment jsdom
// WEB-008 P4-a: framer-motion runs through LazyMotion (domAnimation, strict) with the
// minimal `m` components; the full `motion` bundle is no longer imported anywhere in src.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { domAnimation, domMax, m, motion } from "framer-motion";
import { MotionProvider } from "@/components/layout/MotionProvider";

afterEach(cleanup);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("framer-motion via LazyMotion", () => {
  it("no src file imports the full `motion` component or uses `motion.`", () => {
    const offenders = sourceFiles("src").filter((file) => {
      const text = readFileSync(file, "utf8");
      const importsMotion = /import\s*\{[^}]*\bmotion\b[^}]*\}\s*from\s*["']framer-motion["']/.test(text);
      return importsMotion || /<motion\./.test(text) || /\bmotion\.create\(/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("the provider keeps reducedMotion=user and strict domAnimation, not domMax", () => {
    const text = readFileSync("src/components/layout/MotionProvider.tsx", "utf8");
    expect(text).toContain('"use client"');
    expect(text).toContain('reducedMotion="user"');
    // WEB-008: the features load as their own chunk (async loader), not in the first-load JS.
    expect(text).toMatch(/<LazyMotion features=\{loadMotionFeatures\} strict>/);
    expect(text).toMatch(/const importMotionFeatures = \(\) => import\("@\/lib\/motion-features"\)\.then\(\(mod\) => mod\.default\);/);
    // YL-041b: and only once the first view is done; the behaviour is in tests/after-first-view.test.tsx.
    expect(text).toMatch(/afterFirstView\(\(\) => importMotionFeatures\(\)\.then\(resolve, reject\)\);/);
    expect(text.match(/importMotionFeatures\(\)/g)).toHaveLength(1);
    expect(text).not.toMatch(/import[^;]*\bdomAnimation\b[^;]*from\s*["']framer-motion["']/);
    expect(text).not.toMatch(/import[^;]*\bdomMax\b/);
    expect(text).not.toMatch(/features=\{domMax\}/);
  });

  it("the lazily loaded feature chunk is exactly domAnimation, not domMax", async () => {
    const features = (await import("@/lib/motion-features")).default;
    expect(features).toBe(domAnimation);
    expect(features).not.toBe(domMax);
  });

  it("the locale layout uses the provider and no longer imports framer-motion directly", () => {
    const text = readFileSync("src/app/[locale]/layout.tsx", "utf8");
    expect(text).toContain("<MotionProvider>");
    expect(text).not.toContain("framer-motion");
  });

  it("a minimal `m` component renders inside the provider", () => {
    render(
      <MotionProvider>
        <m.div data-testid="minimal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} />
      </MotionProvider>,
    );
    expect(screen.getByTestId("minimal")).toBeTruthy();
  });

  it("strict mode rejects a full `motion` component inside the provider", () => {
    expect(() =>
      render(
        <MotionProvider>
          <motion.div />
        </MotionProvider>,
      ),
    ).toThrow(/LazyMotion/);
  });
});
