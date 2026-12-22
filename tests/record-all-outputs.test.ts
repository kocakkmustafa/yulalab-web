import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildStructuredData } from "@/components/common/JsonLd";
import { projects } from "@/data/projects";
import { recordNamesStore, storeLinkFromRecord } from "@/data/projects/from-record";
import { publicRegistry, storeAddressReads } from "@/data/public-registry";
import { storeAddressErrors, storeAddressForVisitor } from "@/lib/public-registry";
import { storeSlotsOf } from "@/lib/store-slots";
import { withRows } from "../scripts/lib/readme-rows";

// YL-022: one test over every output of the one record: cards, README, registry file,
// structured data, store manifest. A single changed value in the record (or in any output) is red here.
const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const file = JSON.parse(read("public/portfolio-registry.json")) as {
  products: { slug: string; name: string; lifecycle: string; surfaces: { kind: string; url: string; status: string; verifiedAt: string }[] }[];
  storeAddresses: { product: string; store: string; liveVersion: string | null; countriesRead: string[]; verifiedAt: string | null }[];
};
const manifest = JSON.parse(read("scripts/release/store-manifest.json")) as {
  entries: { product: string; surface: string; region: string | null; url: string; version: string | null; verifiedAt: string }[];
};
const graph = (buildStructuredData() as { "@graph": Record<string, unknown>[] })["@graph"];
const apps = graph.filter((n) => n["@type"] === "SoftwareApplication");

describe.each(publicRegistry.map((r) => [r.slug, r] as const))("%s: every output equals the record", (slug, record) => {
  const project = projects.find((p) => p.slug === slug)!;
  const liveUrl = (kind: string) => record.surfaces.find((s) => s.kind === kind && s.status === "live")?.url ?? null;
  const apple = storeAddressReads.find((r) => r.product === slug && r.store === "apple")!;

  it("cards: name, state, store links and store slots", () => {
    expect(project.name).toBe(record.name);
    expect(project.status).toBe(record.lifecycle);
    expect(project.links.find((l) => l.kind === "appstore")?.href ?? null).toBe(liveUrl("ios"));
    expect(project.links.find((l) => l.kind === "playstore")?.href ?? null).toBe(liveUrl("android"));
    const slots = storeSlotsOf(project) ?? [];
    expect(slots.find((s) => s.kind === "appstore")?.href).toBe(liveUrl("ios") ?? undefined);
    expect(slots.find((s) => s.kind === "playstore")?.href).toBeUndefined();
    if (record.lifecycle === "research") expect(slots).toEqual([]);
  });

  it("registry file: name, lifecycle, every surface", () => {
    const out = file.products.find((p) => p.slug === slug)!;
    expect(out.name).toBe(record.name);
    expect(out.lifecycle).toBe(record.lifecycle);
    expect(out.surfaces.map(({ kind, url, status, verifiedAt }) => ({ kind, url, status, verifiedAt }))).toEqual(
      record.surfaces.map(({ kind, url, status, verifiedAt }) => ({ kind, url, status, verifiedAt })),
    );
  });

  it("registry file: store reads (version, countries read, Google Play: no version, no country)", () => {
    const rows = file.storeAddresses.filter((r) => r.product === slug);
    if (!apple) return expect(rows, `${slug}: no store was read, no store row`).toEqual([]);
    expect(rows.find((r) => r.store === "apple")).toMatchObject({ liveVersion: apple.liveVersion, countriesRead: apple.countriesRead, verifiedAt: apple.verifiedAt });
    expect(rows.find((r) => r.store === "google-play")).toMatchObject({ liveVersion: null, countriesRead: [], verifiedAt: "2026-12-22" });
  });

  it("README row: name, state, version and App Store address; nothing for research or Google Play", () => {
    const row = read("README.md").split("\n").find((l) => l.startsWith(`| \`${slug}\``))!;
    const cells = row.split("|").map((c) => c.trim());
    expect(cells[2]).toBe(record.name);
    expect(cells[4]).toBe({ live: "Live", beta: "Beta", research: "In research" }[record.lifecycle as "live" | "beta" | "research"]);
    expect(cells[5]).toBe(liveUrl("ios") ? (apple?.liveVersion ?? "") : "");
    expect(cells[6]).toBe(liveUrl("ios") ? `[App Store](${liveUrl("ios")})` : "");
    expect(withRows(read("README.md"))).toBe(read("README.md"));
  });

  it("structured data: an app node exactly for a live or beta product with a live store address", () => {
    const node = apps.find((n) => n.name === record.name);
    const expected = (record.lifecycle === "live" || record.lifecycle === "beta") && Boolean(liveUrl("ios") ?? liveUrl("web"));
    expect(Boolean(node), `${slug} structured data node`).toBe(expected);
    if (node && liveUrl("ios")) expect(node.sameAs).toEqual([liveUrl("ios")]);
    if (!node) expect(JSON.stringify(graph)).not.toContain(record.name);
  });

  it("store manifest: every iOS row carries the read version, a read country, and the same app id; no Google Play row", () => {
    const rows = manifest.entries.filter((e) => e.product === slug);
    expect(rows.some((e) => e.surface === "android")).toBe(false);
    const ios = rows.filter((e) => e.surface === "ios");
    if (record.lifecycle === "research") expect(rows).toEqual([]);
    const id = liveUrl("ios")?.match(/id(\d+)/)?.[1];
    for (const e of ios) {
      expect(e.version).toBe(apple?.liveVersion);
      expect(apple?.countriesRead).toContain(e.region);
      expect(e.url).toContain(`id${id}`);
    }
    // every country that was read has a row (DE included): a read country is never left out
    if (liveUrl("ios")) expect(ios.map((e) => e.region).sort()).toEqual([...(apple?.countriesRead ?? [])].sort());
  });
});

describe("the whole country list is not read", () => {
  it("every Apple read names only the three countries looked up and no longer list", () => {
    for (const r of storeAddressReads.filter((x) => x.store === "apple")) expect(r.countriesRead).toEqual(["tr", "us", "de"]);
  });
});

describe("the Google Play fields are in the record; the rest of that place is only values", () => {
  it("each product has a Play record from the 2026-12-22 read; a mail is not recorded, and a card shows nothing about Play versions", () => {
    for (const slug of publicRegistry.map((r) => r.slug).filter((s) => storeAddressReads.some((r) => r.product === s))) {
      const play = storeAddressReads.find((r) => r.product === slug && r.store === "google-play")!;
      expect(storeAddressErrors([play])).toEqual([]);
      expect(play.liveVersion).toBeNull();
      expect(play.languages.default.support).toEqual({ state: "notRecorded" });
      expect(storeAddressForVisitor(play, "default", "support")).toEqual({ kind: "none" });
      // README and cards: no Play version, no Play store link from a record that has no live Play surface
      expect(read("README.md")).not.toMatch(/play\.google\.com/);
    }
  });

  it("a later Play listing needs only values: a live Android surface in the record makes the link and the slot appear, and nothing else changes", () => {
    const lifeos = publicRegistry.find((r) => r.slug === "lifeos")!;
    const android = lifeos.surfaces.find((s) => s.kind === "android")!;
    const before = { status: android.status, url: android.url };
    expect(before.status).toBe("coming-soon");
    expect(storeLinkFromRecord("lifeos", "playstore").href).toBeNull();
    try {
      android.status = "live";
      android.url = "https://play.google.com/store/apps/details?id=example.app";
      expect(storeLinkFromRecord("lifeos", "playstore").href).toBe(android.url);
      expect(recordNamesStore("lifeos", "playstore")).toBe(true);
    } finally {
      android.status = before.status;
      android.url = before.url;
    }
    expect(storeLinkFromRecord("lifeos", "playstore").href).toBeNull();
  });

});
