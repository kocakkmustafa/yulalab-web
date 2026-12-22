import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { storeSlotsOf } from "@/lib/store-slots";
import { ROWS_END, ROWS_START, renderRows, withRows } from "../scripts/lib/readme-rows";

// YL-022b: name, state and store address of a product come from the one record
// (src/data/public-registry.ts); README rows are written from it. Redundant copies fail here.
const ROOT = join(__dirname, "..");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");

describe("ProjectConfig takes name, state and store links from the record", () => {
  it.each(publicRegistry.map((r) => [r.slug, r] as const))("%s", (slug, record) => {
    const project = projects.find((p) => p.slug === slug)!;
    expect(project.name).toBe(record.name);
    expect(project.status).toBe(record.lifecycle);
    const ios = record.surfaces.find((s) => s.kind === "ios" && s.status === "live");
    const android = record.surfaces.find((s) => s.kind === "android" && s.status === "live");
    expect(project.links.find((l) => l.kind === "appstore")?.href ?? null).toBe(ios?.url ?? null);
    expect(project.links.find((l) => l.kind === "playstore")?.href ?? null).toBe(android?.url ?? null);
  });

  it("no project file writes a name, state or store address by hand", () => {
    const dir = join(ROOT, "src/data/projects");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "from-record.ts" && f !== "index.ts")) {
      const src = readFileSync(join(dir, file), "utf8");
      expect(src, `${file}: store address written by hand`).not.toMatch(/apps\.apple\.com|play\.google\.com/);
      expect(src, `${file}: name written by hand`).not.toMatch(/^ {2}name: "/m);
      expect(src, `${file}: state written by hand`).not.toMatch(/^ {2}status: "/m);
    }
  });
});

describe("a store the record does not name draws nothing", () => {
  it("Google Play (not read) has no slot on Ostinato or Braavolabs; LifeOS keeps the record's coming-soon surface", () => {
    const kinds = (slug: string) => (storeSlotsOf(projects.find((p) => p.slug === slug)!) ?? []).map((s) => s.kind);
    expect(kinds("ostinato")).toEqual(["appstore"]);
    expect(kinds("braavolabs")).toEqual(["appstore"]);
    expect(kinds("lifeos")).toEqual(["appstore", "playstore"]);
  });
});

describe("README rows are written from the record", () => {
  it("the block between the marks equals what the script writes (check mode)", () => {
    expect(withRows(readme)).toBe(readme);
  });

  it("one row per product, in site order; research rows have no version and no store", () => {
    const block = readme.slice(readme.indexOf(ROWS_START), readme.indexOf(ROWS_END));
    const rows = block.split("\n").filter((l) => /^\| `/.test(l)).map((l) => l.split("|").map((c) => c.trim()));
    expect(rows.map((c) => c[1].replaceAll("`", ""))).toEqual(projects.map((p) => p.slug));
    for (const c of rows) {
      const record = publicRegistry.find((r) => r.slug === c[1].replaceAll("`", ""))!;
      if (record.lifecycle === "research") {
        expect(c[4]).toBe("In research");
        expect(c[5], `${c[1]} version`).toBe("");
        expect(c[6], `${c[1]} store`).toBe("");
      } else {
        expect(c[5]).toMatch(/^\d+\.\d+\.\d+$/);
        expect(c[6]).toContain("apps.apple.com");
      }
      expect(c.join("|")).not.toMatch(/Google Play|play\.google\.com/);
    }
  });

  it("a changed row, a missing row or a missing mark is not equal to the output", () => {
    expect(withRows(readme.replace("| Live | 1.6.1 |", "| Live | 1.6.2 |"))).not.toBe(readme.replace("| Live | 1.6.1 |", "| Live | 1.6.2 |"));
    expect(renderRows().split("\n").length).toBe(2 + projects.length);
    expect(() => withRows(readme.replace(ROWS_END, ""))).toThrow(/marks/);
  });
});
