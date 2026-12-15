import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOWED_OUTSIDE_PERMISSIVE, cyclonedx, flatten, main, parseSimpleSpdx, purl, report, unexpectedLicenses } from "../scripts/license-report.mjs";

const noticePath = path.join(__dirname, "..", "NOTICE");

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function run(data: unknown) {
  const out: string[] = [];
  const err: string[] = [];
  const outDir = mkdtempSync(path.join(tmpdir(), "license-report-"));
  tempDirs.push(outDir);
  const raw = typeof data === "string" ? data : JSON.stringify(data);
  const code = main(raw, outDir, { noticePath, log: (m: string) => out.push(m), error: (m: string) => err.push(m) });
  return { code, out, err, outDir };
}

const clean = {
  MIT: [{ name: "ok-lib", versions: ["1.0.0"] }],
  "LGPL-3.0-or-later": [{ name: "@img/sharp-libvips-linux-x64", versions: ["1.3.4"] }],
  "CC-BY-4.0": [{ name: "caniuse-lite", versions: ["1.0.30001810"] }],
};

const grouped = {
  MIT: [{ name: "@scope/b", versions: ["2.0.0", "1.0.0"], homepage: "https://x" }],
  "LGPL-3.0-or-later": [{ name: "a-lib", versions: ["3.1.0"] }],
};

describe("WEB-051 SBOM ve lisans raporu", () => {
  it("düzleştirir ve sıralar (paket@sürüm)", () => {
    expect(flatten(grouped).map((r: { name: string; version: string }) => `${r.name}@${r.version}`)).toEqual(["@scope/b@1.0.0", "@scope/b@2.0.0", "a-lib@3.1.0"]);
  });
  it("sıralama kod noktası sırasıdır, yerel ayara (ICU) bağlı değildir", () => {
    const rows = flatten({
      MIT: [
        { name: "@parcel/watcher", versions: ["2.5.0"] },
        { name: "@parcel/watcher-darwin-arm64", versions: ["2.5.0"] },
        { name: "alpha", versions: ["1.0.0"] },
        { name: "Zed", versions: ["1.0.0"] },
      ],
    });
    // "-" (0x2d) < "@" (0x40) and "Z" (0x5a) < "a" (0x61); localeCompare would put alpha before Zed.
    expect(rows.map((r: { name: string; version: string }) => `${r.name}@${r.version}`)).toEqual([
      "@parcel/watcher-darwin-arm64@2.5.0",
      "@parcel/watcher@2.5.0",
      "Zed@1.0.0",
      "alpha@1.0.0",
    ]);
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
  it("NOTICE bölümlerini ve atıf satırlarını içerir", () => {
    // Whitespace is normalized so the test does not depend on where NOTICE breaks its lines.
    const notice = readFileSync(noticePath, "utf8").replace(/\s+/g, " ");
    expect(notice).toContain("1. sharp-libvips (LGPL-3.0-or-later)");
    expect(notice).toContain("@img/sharp-libvips-<platform>");
    expect(notice).toContain("2. caniuse-lite (CC-BY-4.0)");
    expect(notice).toContain('Attribution: "Browser support data from Can I Use (https://caniuse.com)');
    expect(notice).toContain("licensed under CC BY 4.0.");
  });
  it("izin listesindeki her lisans NOTICE'ta geçer", () => {
    const notice = readFileSync(noticePath, "utf8").replace(/\s+/g, " ");
    for (const a of ALLOWED_OUTSIDE_PERMISSIVE) expect(notice).toContain(a.license);
  });
});

describe("WEB-222 izin-dışı lisans izin listesi", () => {
  it("listedeki paketler (platform varyantları dâhil) geçer, çıkış 0", () => {
    const r = run(clean);
    expect(r.code).toBe(0);
    expect(r.err).toEqual([]);
  });
  it("listede olmayan LGPL paketi çıkış 1 verir ve paketi ile lisansını söyler", () => {
    const r = run({ ...clean, "LGPL-2.1-only": [{ name: "new-lgpl", versions: ["2.0.0"] }] });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("new-lgpl@2.0.0 is LGPL-2.1-only");
  });
  it("GPL ve BlueOak paketleri de çıkış 1 verir", () => {
    for (const license of ["GPL-3.0-only", "BlueOak-1.0.0"]) {
      const r = run({ ...clean, [license]: [{ name: "x-lib", versions: ["1.0.0"] }] });
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(`x-lib@1.0.0 is ${license}`);
    }
  });
  it("izinli paket adı ama lisansı değişmişse çıkış 1", () => {
    const data = { MIT: clean.MIT, "GPL-3.0-only": [{ name: "caniuse-lite", versions: ["1.0.0"] }] };
    expect(unexpectedLicenses(flatten(data))).toHaveLength(1);
    expect(run(data).code).toBe(1);
  });
  it("izinli lisans ama listede olmayan paket adı çıkış 1", () => {
    const r = run({ ...clean, "CC-BY-4.0": [{ name: "caniuse-lite", versions: ["1"] }, { name: "other-data", versions: ["1"] }] });
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("other-data@1");
  });
  it("platform deseni yalnız @img/sharp-libvips-* adlarını kapsar", () => {
    const rows = flatten({ "LGPL-3.0-or-later": [{ name: "@img/sharp-libvips-linuxmusl-arm64", versions: ["1"] }, { name: "evil/sharp-libvips-x", versions: ["1"] }] });
    expect(unexpectedLicenses(rows).map((r: { name: string }) => r.name)).toEqual(["evil/sharp-libvips-x"]);
  });
});

describe("WEB-229 basit SPDX ifadeleri", () => {
  const one = (license: string) => run({ ...clean, [license]: [{ name: "dual-lib", versions: ["1.0.0"] }] });
  it("(A OR B): parçalardan biri izinliyse izinli, çıkış 0", () => {
    const r = one("(MIT OR GPL-3.0-only)");
    expect(r.code).toBe(0);
    expect(r.err).toEqual([]);
    expect(one("MIT OR GPL-3.0-only").code).toBe(0);
  });
  it("(A OR B): hiçbiri izinli değilse çıkış 1", () => {
    const r = one("(GPL-3.0-only OR AGPL-3.0-only)");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("dual-lib@1.0.0 is (GPL-3.0-only OR AGPL-3.0-only)");
  });
  it("A AND B karışık (biri izinsiz): çıkış 1; ikisi de izinliyse 0", () => {
    expect(one("MIT AND GPL-3.0-only").code).toBe(1);
    expect(one("MIT AND ISC").code).toBe(0);
  });
  it("tanınmayan biçimler birebir eşleşmeye düşer (izin listesinde yoksa çıkış 1)", () => {
    for (const license of ["MIT WITH Classpath-exception-2.0", "(MIT OR (ISC AND GPL-3.0-only))", "MIT OR ISC AND GPL-3.0-only", "MIT or ISC", "(MIT OR ISC", "MIT OR"]) {
      expect(parseSimpleSpdx(license)).toBeNull();
      expect(one(license).code).toBe(1);
    }
  });
  it("var olan birebir girdiler korunur", () => {
    expect(one("Apache-2.0 AND MIT").code).toBe(0);
    expect(parseSimpleSpdx("(MIT OR ISC)")).toEqual({ op: "OR", ids: ["MIT", "ISC"] });
  });
  it("izinsiz parça, izin listesindeki paket adıyla eşleşiyorsa kabul edilir", () => {
    const r = run({ ...clean, "(CC-BY-4.0 OR GPL-3.0-only)": [{ name: "caniuse-lite", versions: ["2"] }] });
    expect(r.code).toBe(0);
    const bad = run({ ...clean, "(CC-BY-4.0 OR GPL-3.0-only)": [{ name: "other-data", versions: ["2"] }] });
    expect(bad.code).toBe(1);
  });
  it("rapor izinli küme dışındaki bileşik ifadeyi ayrı listeler", () => {
    const md = report(flatten({ "(GPL-3.0-only OR AGPL-3.0-only)": [{ name: "x", versions: ["1"] }], "(MIT OR ISC)": [{ name: "y", versions: ["1"] }] }));
    expect(md).toContain("- x@1: (GPL-3.0-only OR AGPL-3.0-only)");
    expect(md).not.toContain("- y@1:");
  });
});

describe("WEB-224 modül içe aktarılınca ana blok çalışmaz", () => {
  it("içe aktarma çıkış kodunu değiştirmez (isMain yanlış)", () => {
    // The module is imported at the top of this file; if isMain were true it would have called
    // process.exit(2) for the missing output dir argument and this file would not run at all.
    expect(typeof main).toBe("function");
    expect(process.exitCode).toBeUndefined();
  });
});

describe("WEB-223 main() çıkış kodları", () => {
  it("temiz küme: çıkış 0, üç çıktı dosyası yazılır, NOTICE kopyası özdeş", () => {
    const r = run(clean);
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe("license-report: 3 packages, 0 without license");
    expect(readFileSync(path.join(r.outDir, "NOTICE"), "utf8")).toBe(readFileSync(noticePath, "utf8"));
    expect(readFileSync(path.join(r.outDir, "license-report.md"), "utf8")).toContain("- @img/sharp-libvips-linux-x64@1.3.4: LGPL-3.0-or-later");
    expect(JSON.parse(readFileSync(path.join(r.outDir, "sbom-production.cdx.json"), "utf8")).components).toHaveLength(3);
  });
  it("Unknown lisans çıkış 1", () => {
    const r = run({ ...clean, Unknown: [{ name: "mystery", versions: ["0.1.0"] }] });
    expect(r.code).toBe(1);
    expect(r.err).toContain("unlicensed: mystery@0.1.0");
  });
  it("boş lisans adı (lisanssız) çıkış 1", () => {
    const r = run({ ...clean, "": [{ name: "blank", versions: ["0.2.0"] }] });
    expect(r.code).toBe(1);
    expect(r.err).toContain("unlicensed: blank@0.2.0");
  });
  it("boş liste çıkış 1", () => {
    const r = run({});
    expect(r.code).toBe(1);
    expect(r.err).toContain("no packages found");
  });
  it("bozuk JSON çıkış 1 (istisna atmaz)", () => {
    const r = run("not json");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("unusable license data");
  });
});
