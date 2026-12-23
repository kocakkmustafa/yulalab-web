// YL-102: the two <style> elements of the 3D opening, as the server writes them, against the fingerprints in
// next.config.mjs. That the real build gives the same class names: e2e/experience-content-security.spec.ts.
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { YulaExperience } from "@/components/experience/YulaExperience";
import { OPENING_STYLE_HASHES } from "../next.config.mjs";

// The build names a class <fingerprint of the style file's path>_<name>: the same in every folder and on every
// computer, until the style file is moved or renamed or the bundler changes its scheme.
vi.mock("@/components/experience/Experience.module.css", () => ({
  default: new Proxy({}, { get: (_target, name) => `_8IKkYa_${String(name)}` }),
}));
vi.mock("@/components/theme/ThemeProvider", () => ({ useTheme: () => ({ resolvedTheme: "dark", ready: false }) }));
vi.mock("@/components/experience/SceneHost", () => ({ useSceneHostAvailable: () => true, useSceneJourney: () => {} }));
vi.mock("@/components/experience/StaticExperience", () => ({ StaticExperience: () => null }));
vi.mock("@/components/experience/ExperienceOverlay", () => ({ ExperienceOverlay: () => null }));
vi.mock("@/components/experience/ExperienceLoader", () => ({ ExperienceLoader: () => null }));

it("a change of either text needs its new fingerprint in OPENING_STYLE_HASHES", () => {
  const copy = { locale: "en", ui: {}, navigation: {}, hero: {}, instruments: { works: "", wallService: "" }, loader: [] };
  const html = renderToStaticMarkup(createElement(YulaExperience, { products: [], copy: copy as never }));
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  expect(styles).toHaveLength(2);
  expect(styles[1]).toContain("._8IKkYa_loaderLine");
  expect(styles.map((css) => `'sha256-${createHash("sha256").update(css).digest("base64")}'`)).toEqual(OPENING_STYLE_HASHES);
});
