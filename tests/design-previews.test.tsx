// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DesignPreviewSection } from "@/components/projects/DesignPreviewSection";
import { IMAGE_DIMENSIONS } from "@/data/image-dimensions";
import { designPreviews, developmentPreviews } from "@/data/product-presentations";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";

afterEach(cleanup);

const SHA: Record<string, string> = {
  "/projects/lifeos/design-preview-01-onboarding.png": "92018a7139b6409e17ef016c5945c7c8bb67244ca8f237463a47c53b1aba33b5",
  "/projects/lifeos/design-preview-02-today.png": "819439bac7363cc0d04ec3763ef87f2dffa48d368463d13933894ad735857c01",
  "/projects/lifeos/design-preview-03-finance.png": "e14798cb8d3cb21b1b44fef5accb5799d4b4fcb2d4aa0771a0ef1e7ac47aabe0",
  "/projects/lifeos/design-preview-04-focus.png": "8437522646fc909739d92689f75c156c1b56eb9e00f51ccc69b1dbea83c0004b",
  "/projects/lifeos/design-preview-05-health-score.png": "c1172cf5a9eff85a242004d900f42bffa2d222e07259488e9724316d0d8c341d",
  "/projects/lifeos/design-preview-06-habits.png": "761b51cf533f3cbd1e552b597652148e20dab0e3f67c93cf6862553b9fae1ec6",
  "/projects/braavolabs/design-board-01-approvals.png": "9b68431294a255e281a27300aaa410e95cdc76786c91e78e8d13f505fc643b4d",
  "/projects/braavolabs/design-board-02-runs.png": "1fcc89f9636c4867133ad32513905fbf3bb6b6a5bb11f8b53f87eaf84abedb76",
  "/projects/braavolabs/design-board-03-run-audit.png": "01bb087c4be1ffbf98126b326e32c3cc8a9e8aebbd0d8198066374369838a501",
  "/projects/braavolabs/design-board-04-risk-monitor.png": "b758c0c6db71083cb4f47cdbda201154aa64aeb3280af79b6ad0a9028667537b",
  "/projects/braavolabs/design-board-05-agent-autonomy.png": "2f42d9b00187204fb3a82ef4f007510da25cc17c8cec4cc9d7143a3abd8f0bb8",
};

/** Where each product's boards come from: LifeOS from exported design files, Braavolabs drawn by our own script (YL-082). */
const ORIGIN: Record<string, { designedAt: string; boardFile: RegExp; en: string; tr: string }> = {
  lifeos: { designedAt: "2026-11-18", boardFile: /\.dc\.html$/, en: "Silver Plum", tr: "Gümüş Erik" },
  braavolabs: { designedAt: "2026-12-22", boardFile: /^scripts\/pictures\/boards\.mjs$/, en: "Forge", tr: "Forge" },
};

function pngSize(path: string) {
  const bytes = readFileSync(`public${path}`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const all = Object.entries(designPreviews).flatMap(([slug, list]) => list.map((p) => [slug, p] as const));

describe("design previews are honest design images, not screenshots", () => {
  it("has 6 LifeOS and 5 Braavolabs previews and exactly the pinned files", () => {
    expect(designPreviews.lifeos).toHaveLength(6);
    expect(designPreviews.braavolabs).toHaveLength(5);
    expect(all.map(([, p]) => p.path).sort()).toEqual(Object.keys(SHA).sort());
  });

  it.each(all)("%s %#", (slug, preview) => {
    expect(preview.captureKind).toBe("design");
    expect(preview.designedAt).toBe(ORIGIN[slug].designedAt);
    expect(preview.boardFile).toMatch(ORIGIN[slug].boardFile);
    expect(preview.designDirection).toEqual({ en: ORIGIN[slug].en, tr: ORIGIN[slug].tr });
    expect(createHash("sha256").update(readFileSync(`public${preview.path}`)).digest("hex")).toBe(SHA[preview.path]);
    expect(IMAGE_DIMENSIONS[preview.path]).toEqual(pngSize(preview.path));
    expect(publicRegistry.find((r) => r.slug === slug)?.screenshots.some((s) => s.path === preview.path)).toBe(false);
    for (const alt of [preview.alt.tr, preview.alt.en]) expect(alt).not.toMatch(/screenshot|ekran görüntüsü/i);
    expect(preview.alt.en).not.toMatch(/[ğüşıöçĞÜŞİÖÇ₺]/);
    expect(Object.keys(preview)).not.toContain("sourceBuild");
  });

  it("the boards drawn by our own script name a script that exists and draws exactly these files", () => {
    const script = readFileSync("scripts/pictures/boards.mjs", "utf8");
    for (const preview of designPreviews.braavolabs) {
      expect(preview.boardFile).toBe("scripts/pictures/boards.mjs");
      expect(script).toContain(preview.path.split("/").pop()!.replace(/\.png$/, ""));
    }
    expect(script).toContain("Design board<br>Made-up data");
  });

  it("keeps design previews out of product visuals and the registry; Braavolabs has no registry screenshots", () => {
    expect(publicRegistry.find((r) => r.slug === "braavolabs")?.screenshots).toEqual([]);
    expect(projects.find((p) => p.slug === "braavolabs")?.visuals.screenshots).toEqual([]);
    const designPaths = new Set(all.map(([, p]) => p.path));
    for (const project of projects) {
      for (const shot of project.visuals.screenshots) expect("src" in shot && designPaths.has(shot.src)).toBe(false);
    }
  });

  it("the two removed Y2 captures and the 16x16 LifeOS favicon are gone and nothing references them (YL-024)", () => {
    // Their origin was never proven and nothing used them; removed as reviewed deletions of the
    // publication baseline (refresh-pins.py --receipts --delete); the git history keeps them.
    expect(existsSync("public/projects/lifeos/favicon.png")).toBe(false);
    const registryJson = readFileSync("public/portfolio-registry.json", "utf8");
    const braavolabs = JSON.stringify(projects.find((p) => p.slug === "braavolabs"));
    for (const name of ["screenshot-audit-trail.png", "screenshot-builder.png"]) {
      expect(existsSync(`public/projects/braavolabs/${name}`), name).toBe(false);
      expect(IMAGE_DIMENSIONS[`/projects/braavolabs/${name}`], name).toBeUndefined();
      expect(registryJson).not.toContain(name);
      expect(braavolabs).not.toContain(name);
      expect(JSON.stringify(publicRegistry)).not.toContain(name);
    }
  });

  it("leaves the dated development previews untouched", () => {
    expect(Object.values(developmentPreviews).flat()).toHaveLength(4);
  });
});

describe("DesignPreviewSection", () => {
  it.each([
    ["tr", "Tasarım önizlemesi", "ekran görüntüsü", "Tasarım yönü"],
    ["en", "Design preview", "not a capture of a published version", "Design direction"],
  ] as const)("%s shows label, disclaimer and a per-figure description (no internal board file)", (locale, label, disclaimer, dir) => {
    for (const slug of ["lifeos", "braavolabs"]) {
      const { container, unmount } = render(<DesignPreviewSection slug={slug} locale={locale} />);
      const section = container.querySelector(`[data-design-previews="${slug}"]`)!;
      expect(section.textContent).toContain(label);
      expect(section.textContent).toContain(disclaimer);
      const figures = section.querySelectorAll("figure");
      expect(figures).toHaveLength(designPreviews[slug].length);
      figures.forEach((figure, i) => {
        expect(figure.textContent).not.toContain(designPreviews[slug][i].boardFile);
        expect(figure.textContent).not.toContain(dir);
        expect(figure.querySelector("figcaption")?.textContent?.length ?? 0).toBeGreaterThan(20);
        const img = figure.querySelector("img")!;
        expect(img.getAttribute("loading")).toBe("lazy");
        expect(img.getAttribute("decoding")).toBe("async");
        expect(Number(img.getAttribute("width"))).toBeGreaterThan(0);
        expect(Number(img.getAttribute("height"))).toBeGreaterThan(0);
      });
      // Only the boards drawn with made-up data say so in the page text (on a phone the words inside the picture are tiny).
      expect(/made up|uydurmadır/.test(section.textContent!)).toBe(slug === "braavolabs");
      unmount();
    }
  });

  it("renders nothing for a product without design previews", () => {
    const { container } = render(<DesignPreviewSection slug="gravita" locale="en" />);
    expect(container.innerHTML).toBe("");
  });
});
