import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { developmentPreviews } from "@/data/product-presentations";
import { describe, expect, it } from "vitest";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";

/**
 * Roadmap §1.4: no fabricated product screens, and a product without real UI
 * carries an explicit concept/research label.
 *
 * Dated, sourced development previews live outside the publication registry.
 * Product status and published screenshot eligibility remain independent. A rule
 * that holds by current practice rather than by construction is one edit
 * from not holding, and the edit that breaks it (adding a nice-looking
 * mockup to an unreleased product) is exactly the tempting one.
 */
type Shot = { kind?: string; src?: string };
type Visuals = { screenshots?: Shot[] };
type Config = { slug: string; status: string; visuals?: Visuals };

const configs = projects as unknown as Config[];

function productShots(config: Config): Shot[] {
  return (config.visuals?.screenshots ?? []).filter((s) => s.kind === "product");
}

describe("only a shipped product may show a product screenshot", () => {
  it.each(configs.map((c) => [c.slug, c.status] as const))(
    "%s (%s)",
    (slug, status) => {
      const config = configs.find((c) => c.slug === slug)!;
      const shots = productShots(config);
      const shipped = status === "live" || status === "beta";
      if (!shipped) {
        expect(
          shots,
          `${slug} is "${status}" but carries ${shots.length} product screenshot(s) — an unreleased product must not show a UI it does not have`,
        ).toHaveLength(0);
      }
    },
  );

  it("names which products are allowed to have one, so a status flip is deliberate", () => {
    const allowed = configs.filter((c) => c.status === "live" || c.status === "beta").map((c) => c.slug).sort();
    expect(allowed).toEqual(["braavolabs", "lifeos", "ostinato"]); // ostinato: WEB-011
  });
});

describe("the registry agrees with what the page can render", () => {
  it("declares no screenshots for a research product", () => {
    for (const record of publicRegistry) {
      if (record.lifecycle !== "research") continue;
      expect(
        record.screenshots,
        `${record.slug} is research but the registry declares screenshots`,
      ).toHaveLength(0);
    }
  });

  it("gives every declared screenshot a build and a capture date", () => {
    // Already enforced by validateRecord for live/beta; asserted here too so
    // the reason survives next to the honesty rule it serves — a screenshot
    // with no provenance is a picture, not evidence.
    for (const record of publicRegistry) {
      for (const shot of record.screenshots) {
        expect(shot.sourceBuild, `${record.slug}: screenshot ${shot.path} has no sourceBuild`).toBeTruthy();
        expect(shot.capturedAt, `${record.slug}: screenshot ${shot.path} has no capturedAt`).toBeTruthy();
      }
    }
  });
});


describe("approved identity and development sources", () => {
  it("keeps all five real iOS 1024 px app icons byte-identical in the site", () => {
    const expected = {
      ostinato: "6db03e9cdc6da965fc88ed28e6fd7f78aedf02a5d3fe4927bacffdd6b6a57b73",
      jablab: "399b21552dfaec9310ff7a9423bd397ed4e83a027a4f1783c111f02f22e1869a",
      choreia: "619dc97a0fe343dcc0ff9b3d6f3a9990fd6c1e4ef0325266d786cb47ec3c0659",
      lissom: "d0d55a91f156e82af1abdb68252ab971e58f5f10e7b3e36eb3e067d19b8fe418",
      gravita: "b79e16fc548008c72959e48d1ea33a2161a5c5ec37cba1032ad00d50c16d356a",
    };
    for (const [slug, hash] of Object.entries(expected)) {
      const project = projects.find((p) => p.slug === slug)!;
      expect(project.visuals.icon).toBe(`/projects/${slug}/icon.png`);
      expect(createHash("sha256").update(readFileSync(`public${project.visuals.icon}`)).digest("hex")).toBe(hash);
    }
  });

  it("keeps normal-app development views separate from publication evidence with exact provenance", () => {
    const expected = {
      "/projects/ostinato/preview-written-lesson-20261016.png": "745e683b1b490258e99a1fb8a798e198e4b05c17e11386eb42743b259168e377",
      "/projects/lifeos/preview-onboarding-20261016.png": "20fb36a1a27f80d097ef9bf1881040971cbe6819924014e13344f70664771b85",
      "/projects/choreia/preview-native-20261016.png": "15b494d95a3cdd77ec7cc1a2b0d789c77d2a0e9b3035bec18fe2cf2eec1cf239",
      "/projects/jablab/preview-native-20261016.png": "5f6e6ffe9d7da3756f5c811e5f1b1dcc396179e58fa4af699559d820ae1bef45",
      "/projects/gravita/preview-native-20261016.png": "417e77ab63ab6057857a92c8b345083d10f03d3cd869d57a05096f0020abb536",
      "/projects/lissom/preview-native-20261016.png": "14ff246c1fd4d366a491e0ff50ef14ba5ca7743d1b8e79cd4be326a0e92f788f",
      "/projects/ostinato/preview-native-20261016.png": "3c09f2db71e40128a659a028ded727c0a1c5c820fb572e3a00a1325ec22ce89f",
    };
    for (const [slug, previews] of Object.entries(developmentPreviews)) {
      for (const preview of previews ?? []) {
        expect(preview.capturedAt).toBe("2026-10-16");
        expect(preview.sourceBuild).toMatch(/^development-ios-[0-9a-f]{40}$/);
        expect(createHash("sha256").update(readFileSync(`public${preview.path}`)).digest("hex")).toBe(expected[preview.path as keyof typeof expected]);
        expect(publicRegistry.find((record) => record.slug === slug)?.screenshots.some((shot) => shot.path === preview.path)).toBe(false);
      }
    }
  });
});


describe("normal Motion media provenance", () => {
  it("has a normal in-app view for each Motion product without changing its registry lifecycle", () => {
    for (const slug of ["choreia", "ostinato"]) {
      const first = developmentPreviews[slug]?.[0];
      expect(first?.path).toBe(`/projects/${slug}/preview-native-20261016.png`);
      expect(first?.captureKind).toBe("functional");
      // Ostinato went live on the App Store (WEB-011); the other four stay research.
      expect(publicRegistry.find((record) => record.slug === slug)?.lifecycle).toBe(slug === "ostinato" ? "live" : "research");
      expect(publicRegistry.find((record) => record.slug === slug)?.screenshots).toHaveLength(0);
    }
  });
  it("YL-024b6: no development picture for Gravita, Lissom or JabLab (their captures show lesson counts)", () => {
    for (const slug of ["gravita", "lissom", "jablab"]) expect(developmentPreviews[slug]).toBeUndefined();
  });
  it("keeps the separate LifeOS first-start view labelled as onboarding", () => {
    expect(developmentPreviews.lifeos?.[0].captureKind).toBe("onboarding");
    expect(Object.values(developmentPreviews).flat()).toHaveLength(4);
  });
});
