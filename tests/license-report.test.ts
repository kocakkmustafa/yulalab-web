import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cyclonedx, flatten, purl, report } from "../scripts/license-report.mjs";

const grouped = {
  MIT: [{ name: "@scope/b", versions: ["2.0.0", "1.0.0"], homepage: "https://x" }],
  "LGPL-3.0-or-later": [{ name: "a-lib", versions: ["3.1.0"] }],
};

describe("WEB-051 SBOM ve lisans raporu", () => {
  it("düzleştirir ve sıralar (paket@sürüm)", () => {
    expect(flatten(grouped).map((r: { name: string; version: string }) => `${r.name}@${r.version}`)).toEqual(["@scope/b@1.0.0", "@scope/b@2.0.0", "a-lib@3.1.0"]);
  });
  it("purl kapsamlı paket adını kodlar", () => {
    expect(purl("@scope/b", "1.0.0")).toBe("pkg:npm/%40scope/b@1.0.0");
  });
  it("CycloneDX 1.5 bileşeni lisansı taşır", () => {
    const bom = cyclonedx(flatten(grouped));
    expect(bom.specVersion).toBe("1.5");
    expect(bom.components).toHaveLength(3);
    expect(bom.components[2].licenses[0].expression).toBe("LGPL-3.0-or-later");
  });
  it("rapor izinli küme dışını ayrı listeler", () => {
    const md = report(flatten(grouped));
    expect(md).toContain("- a-lib@3.1.0: LGPL-3.0-or-later");
    expect(md).not.toContain("- @scope/b@1.0.0: MIT");
  });
  it("NOTICE sharp-libvips ve caniuse-lite atıflarını içerir", () => {
    const notice = readFileSync(path.join(__dirname, "..", "NOTICE"), "utf8");
    expect(notice).toContain("LGPL-3.0-or-later");
    expect(notice).toContain("CC BY 4.0");
  });
});
