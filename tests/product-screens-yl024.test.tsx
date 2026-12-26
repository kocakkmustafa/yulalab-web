// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import {
  SCREEN_MAX_PNG_BYTES,
  SCREEN_RECORDS,
  SCREEN_SIZE,
  SCREEN_SLOTS,
  SCREEN_TWIN_WIDTHS,
  screenPath,
  type ScreenRecord,
} from "@/data/product-screens";
import { ProductScreens, readyScreens } from "@/components/projects/ProductScreens";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { previewWebpPath } from "@/lib/preview-webp";
import en from "../messages/en.json";

vi.mock("next/image", () => ({ default: () => null }));
afterEach(cleanup);

/**
 * YL-024: the places for the real LifeOS and Braavolabs screens are ready; a picture without a complete
 * record (capture, made-up data, rights, confirmed use) is refused, and nothing is drawn without one.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const msgs = (locale: string) =>
  JSON.parse(readFileSync(path.join(ROOT, "messages", `${locale}.json`), "utf8")) as { productScreens: Record<string, string> };
const today = new Date().toISOString().slice(0, 10);

/** Everything a record must say about itself and its file; returns the problems (empty = fine). */
function problemsOf(record: ScreenRecord | undefined, file: string, publicRoot = PUBLIC, now = today): string[] {
  if (!record) return ["no record"];
  const out: string[] = [];
  const text = (key: keyof ScreenRecord) => typeof record[key] === "string" && (record[key] as string).trim().length >= 3;
  for (const key of ["tool", "build", "rightHolder", "rightBasis", "usageConfirmedBy"] as const) if (!text(key)) out.push(`${key} missing`);
  if (!["ios-simulator", "device"].includes(record.origin)) out.push("origin");
  if (record.data !== "made-up") out.push("data must be made-up");
  for (const key of ["capturedAt", "usageConfirmedAt"] as const) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(record[key] ?? "")) out.push(`${key} not an ISO date`);
    else if (record[key] > now) out.push(`${key} is in the future`);
  }
  if (record.usageConfirmedAt < record.capturedAt) out.push("use confirmed before the capture");
  if (record.width !== SCREEN_SIZE.width || record.height !== SCREEN_SIZE.height) out.push("size is not the slot size");
  const abs = path.join(publicRoot, record.path);
  if (!existsSync(abs)) return [...out, "file missing"];
  const bytes = readFileSync(abs);
  if (createHash("sha256").update(bytes).digest("hex") !== record.sha256) out.push("sha256 does not match the file");
  if (bytes.length < 24 || bytes.readUInt32BE(16) !== SCREEN_SIZE.width || bytes.readUInt32BE(20) !== SCREEN_SIZE.height) out.push("file pixel size is not the slot size");
  if (bytes.length > SCREEN_MAX_PNG_BYTES) out.push("file too heavy");
  if (record.bytes !== bytes.length) out.push("bytes does not match the file");
  for (const w of SCREEN_TWIN_WIDTHS) if (!existsSync(path.join(publicRoot, previewWebpPath(record.path, w)))) out.push(`twin ${w}w missing`);
  return out;
}

describe("slots", () => {
  it("six slots, unique, two products, the size of an iPhone capture", () => {
    expect(SCREEN_SLOTS).toHaveLength(6);
    expect(new Set(SCREEN_SLOTS.map(screenPath)).size).toBe(6);
    expect(new Set(SCREEN_SLOTS.map((s) => s.slug))).toEqual(new Set(["lifeos", "braavolabs"]));
    expect(SCREEN_SIZE).toEqual({ width: 1206, height: 2622 });
    expect([...SCREEN_TWIN_WIDTHS]).toEqual([480, 828, 1206]);
  });

  it.each(SUPPORTED_LOCALES)("%s: an alt text for every slot and the made-up-data caption", (locale) => {
    const t = msgs(locale).productScreens;
    const seen = new Set<string>();
    for (const slot of SCREEN_SLOTS) {
      const alt = t[slot.altKey];
      expect(alt, `${locale} ${slot.altKey}`).toBeTruthy();
      expect(alt.length, `${locale} ${slot.altKey} is a short description`).toBeLessThanOrEqual(130);
      expect(alt).not.toMatch(/[{}]/);
      expect(seen.has(alt), "alt texts differ from each other").toBe(false);
      seen.add(alt);
      expect(alt).toContain(slot.slug === "lifeos" ? "LifeOS" : "Braavolabs");
      if (locale !== "en") expect(alt, `${locale} is not the English text`).not.toBe(msgs("en").productScreens[slot.altKey]);
    }
    expect(t.caption).toBeTruthy();
    if (locale !== "en") expect(t.caption).not.toBe(msgs("en").productScreens.caption);
  });
});

describe("files and records", () => {
  it("every picture under public/projects/<slug>/screens has a complete record, every record a slot and a file", () => {
    const found: string[] = [];
    for (const slug of ["lifeos", "braavolabs"]) {
      const dir = path.join(PUBLIC, "projects", slug, "screens");
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) if (/\.(png|jpe?g|webp)$/i.test(name) && !/-\d+w\.webp$/.test(name)) found.push(`/projects/${slug}/screens/${name}`);
    }
    for (const file of found) {
      expect(SCREEN_SLOTS.map(screenPath), `${file} has no slot`).toContain(file);
      expect(problemsOf(SCREEN_RECORDS[file], file), file).toEqual([]);
    }
    for (const [key, record] of Object.entries(SCREEN_RECORDS)) {
      expect(record.path).toBe(key);
      expect(SCREEN_SLOTS.map(screenPath)).toContain(key);
      expect(problemsOf(record, key), key).toEqual([]);
    }
  });

  it("the checker refuses what it must (tried on a throwaway folder)", () => {
    const tmp = path.join(ROOT, "node_modules/.cache/yl024-screens");
    mkdirSync(path.join(tmp, "projects/lifeos/screens"), { recursive: true });
    const rel = "/projects/lifeos/screens/today.png";
    const header = (w: number, h: number) => {
      const b = Buffer.alloc(32, 7);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
      b.write("IHDR", 12);
      b.writeUInt32BE(w, 16);
      b.writeUInt32BE(h, 20);
      return b;
    };
    const bytes = header(SCREEN_SIZE.width, SCREEN_SIZE.height);
    require("node:fs").writeFileSync(path.join(tmp, rel), bytes);
    const good: ScreenRecord = {
      path: rel,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...SCREEN_SIZE,
      bytes: bytes.length,
      origin: "ios-simulator",
      tool: "Xcode Simulator, iPhone 17 Pro, iOS 26.1",
      build: "lifeos@abc1234",
      capturedAt: "2026-12-20",
      data: "made-up",
      rightHolder: "Yula Lab",
      rightBasis: "own app, own capture",
      usageConfirmedAt: "2026-12-21",
      usageConfirmedBy: "founder",
    };
    for (const w of SCREEN_TWIN_WIDTHS) require("node:fs").writeFileSync(path.join(tmp, previewWebpPath(rel, w)), "x");
    expect(problemsOf(good, rel, tmp)).toEqual([]);
    expect(problemsOf(undefined, rel, tmp)).toEqual(["no record"]);
    const small = header(1170, 2532);
    require("node:fs").writeFileSync(path.join(tmp, rel), small);
    expect(problemsOf({ ...good, sha256: createHash("sha256").update(small).digest("hex") }, rel, tmp)).toContain("file pixel size is not the slot size");
    require("node:fs").writeFileSync(path.join(tmp, rel), bytes);
    const bad = (patch: Partial<ScreenRecord>, needle: string) =>
      expect(problemsOf({ ...good, ...patch }, rel, tmp).join(), JSON.stringify(patch)).toContain(needle);
    bad({ sha256: "0".repeat(64) }, "sha256");
    bad({ data: "real" as "made-up" }, "made-up");
    bad({ rightHolder: "" }, "rightHolder");
    bad({ rightBasis: " " }, "rightBasis");
    bad({ usageConfirmedBy: "" }, "usageConfirmedBy");
    bad({ capturedAt: "2999-01-01" }, "future");
    bad({ usageConfirmedAt: "2026-12-01" }, "before the capture");
    bad({ width: 100 }, "size");
    bad({ bytes: 1 }, "bytes");
    bad({ origin: "stock" as "device" }, "origin");
    bad({ path: "/projects/lifeos/screens/missing.png" }, "file missing");
    expect(problemsOf(good, rel, path.join(tmp, "nowhere")).join()).toContain("file missing");
  });
});

describe("drawing", () => {
  it("nothing is drawn while no slot has a record", () => {
    expect(readyScreens("lifeos")).toEqual([]);
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ProductScreens slug="lifeos" />
      </NextIntlClientProvider>,
    );
    expect(container.innerHTML).toBe("");
  });
  it("the records file is in step with the files on disk (no stray record, no stray picture)", () => {
    for (const slot of SCREEN_SLOTS) {
      const hasRecord = SCREEN_RECORDS[screenPath(slot)] !== undefined;
      const hasFile = existsSync(path.join(PUBLIC, screenPath(slot)));
      expect(hasFile, screenPath(slot)).toBe(hasRecord);
    }
    expect(statSync(ROOT).isDirectory()).toBe(true);
  });
});
