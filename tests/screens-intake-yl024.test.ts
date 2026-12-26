import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SLOTS, factsProblems, intake } from "../scripts/screens/intake.mjs";

/**
 * The one command for the six real screens, tried on six made-up stand-in pictures drawn here, in a throw-away folder
 * under node_modules/.cache. The stand-ins are never part of a commit and the committed records stay as they are.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = path.join(ROOT, "node_modules/.cache/yl108-intake");
type Img = { png: (o?: object) => { toFile: (f: string) => Promise<unknown> } };
const sharp = createRequire(path.join(ROOT, "package.json"))("sharp") as (input: Buffer, options?: object) => Img;

const facts = {
  lifeos: { tool: "Xcode Simulator, iPhone 17 Pro, iOS 27.0", build: "lifeos@0123456789abcdef", capturedAt: "2026-12-25", usageConfirmedAt: "2026-12-26", usageConfirmedBy: "a looking session, under the founder's permission of 2026-12-21 20:44" },
  braavolabs: { tool: "Xcode Simulator, iPhone 17 Pro, iOS 27.0", build: "braavolabs@fedcba9876543210", capturedAt: "2026-12-25", usageConfirmedAt: "2026-12-26", usageConfirmedBy: "a looking session, under the founder's permission of 2026-12-21 20:44" },
};

/** A made-up screen: the same status bar in all, a body that differs per picture. */
async function standIn(file: string, n: number, opts: { width?: number; height?: number; clock?: number; noise?: boolean } = {}) {
  const width = opts.width ?? 1206;
  const height = opts.height ?? 2622;
  const clockX = opts.clock ?? 100;
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f5f5f7"/>` +
      `<rect x="${clockX}" y="70" width="200" height="40" fill="#111"/><rect x="980" y="70" width="120" height="40" fill="#111"/><rect x="470" y="40" width="270" height="90" rx="45" fill="#000"/>` +
      `<rect x="80" y="${300 + n * 120}" width="${400 + n * 60}" height="90" rx="20" fill="#2a6bd6"/><rect x="80" y="${900 + n * 70}" width="900" height="300" rx="30" fill="#e0e0ea"/></svg>`,
  );
  let img = sharp(svg);
  if (opts.noise) {
    const raw = randomBytes(width * height * 3);
    img = sharp(raw, { raw: { width, height, channels: 3 } });
  }
  await img.png({ compressionLevel: 0 }).toFile(file);
}

async function folder(name: string, mutate: (slot: { slug: string; id: string }, i: number) => Parameters<typeof standIn>[2] = () => ({})) {
  const dir = path.join(TMP, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "from"), { recursive: true });
  mkdirSync(path.join(dir, "site/src/data"), { recursive: true });
  writeFileSync(path.join(dir, "site/package.json"), "{}");
  for (const [i, slot] of (SLOTS as { slug: string; id: string }[]).entries()) await standIn(path.join(dir, "from", `${slot.slug}-${slot.id}.png`), i, mutate(slot, i));
  return { site: path.join(dir, "site"), from: path.join(dir, "from"), out: path.join(dir, "out") };
}
const run = (d: { site: string; from: string; out: string }, f: unknown = facts, extra = {}) => intake({ ...d, facts: f, ...extra });

describe("the one command for the six real screens", () => {
  it("takes six good pictures: files, twins and records out, and a list of what a person still has to look at", async () => {
    const d = await folder("good");
    const result = await intake({ ...d, facts, now: "2026-12-26" });
    expect(result.faults).toEqual([]);
    expect(result.written).toHaveLength(6 * 4 + 1);
    const records = JSON.parse(readFileSync(path.join(d.site, "src/data/product-screens-records.json"), "utf8")) as Record<string, Record<string, unknown>>;
    expect(Object.keys(records).sort()).toEqual(["lifeos/today", "lifeos/focus", "lifeos/health-score", "braavolabs/approval-queue", "braavolabs/activity-audit", "braavolabs/settings-budget"].map((s) => `/projects/${s.split("/")[0]}/screens/${s.split("/")[1]}.png`).sort());
    for (const [rel, rec] of Object.entries(records)) {
      const bytes = readFileSync(path.join(d.site, "public", rel));
      expect(rec.sha256, rel).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(rec.bytes, rel).toBe(bytes.length);
      expect([rec.width, rec.height, rec.origin, rec.data, rec.rightHolder]).toEqual([1206, 2622, "ios-simulator", "made-up", "Yula Lab"]);
      expect(String(rec.usageConfirmedBy)).not.toMatch(/founder confirmed/i);
      for (const w of [480, 828, 1206]) expect(existsSync(path.join(d.site, "public", rel.replace(/\.png$/, `-${w}w.webp`))), `${rel} ${w}`).toBe(true);
    }
    expect(readdirSync(d.out).sort()).toEqual(["contact-sheet.png", "report.md", "status-bars.png"]);
    const report = readFileSync(path.join(d.out, "report.md"), "utf8");
    expect(report).toContain("A person still has to look at");
    expect(report).toContain("NOTHING CUT OFF");
    expect(report).toContain("no carrier name");
    expect(result.lookAt.length).toBeGreaterThanOrEqual(6);
  }, 60_000);

  it("refuses all six, writing nothing, for each fault it must catch", async () => {
    const cases: [string, Parameters<typeof folder>[1], unknown, RegExp][] = [
      ["wrong size", (_s, i) => (i === 2 ? { width: 1170, height: 2532 } : {}), facts, /1170x2532, must be 1206x2622/],
      ["status bar", (_s, i) => (i === 4 ? { clock: 400 } : {}), facts, /status bar differs/],
      ["heavy", (_s, i) => (i === 1 ? { noise: true } : {}), facts, /limit 1800000/],
      ["no look date", () => ({}), { ...facts, lifeos: { ...facts.lifeos, usageConfirmedAt: "yesterday" } }, /usageConfirmedAt is no day/],
      ["founder named as the one who confirmed", () => ({}), { ...facts, braavolabs: { ...facts.braavolabs, usageConfirmedBy: "the founder confirmed it" } }, /never say the founder confirmed/],
      ["build is not a commit", () => ({}), { ...facts, lifeos: { ...facts.lifeos, build: "lifeos@main" } }, /build must read lifeos@/],
    ];
    for (const [name, mutate, f, expected] of cases) {
      const d = await folder(`bad-${name.replace(/\W+/g, "-")}`, mutate);
      const result = await run(d, f, { out: d.out });
      expect(result.faults.join("\n"), name).toMatch(expected);
      expect(result.written, name).toEqual([]);
      expect(existsSync(path.join(d.site, "public")), name).toBe(false);
      expect(existsSync(path.join(d.site, "src/data/product-screens-records.json")), name).toBe(false);
    }
  }, 120_000);

  it("refuses a missing picture and a picture taken twice, and a person who looked may accept a differing status bar", async () => {
    const d = await folder("missing");
    rmSync(path.join(d.from, "lifeos-focus.png"));
    expect((await run(d)).faults).toContain("missing: lifeos-focus.png");
    const e = await folder("twice");
    writeFileSync(path.join(e.from, "lifeos-focus.png"), readFileSync(path.join(e.from, "lifeos-today.png")));
    expect((await run(e)).faults.join()).toMatch(/the same picture as lifeos-today.png/);
    const f = await folder("looked", (_s, i) => (i === 5 ? { clock: 400 } : {}));
    const accepted = await run(f, facts, { statusBarLookedAt: true, checkOnly: true });
    expect(accepted.faults).toEqual([]);
    expect(accepted.warnings.join()).toMatch(/accepted after a person looked/);
  }, 90_000);

  it("the facts check alone", () => {
    expect(factsProblems(facts)).toEqual([]);
    // the desks' own form: full time stamps, a "-mobile" build name, a day per picture
    const desk = { ...facts, braavolabs: { ...facts.braavolabs, build: "braavolabs-mobile@61867dea440ea4c5d03f53633f7ef7f4429e3a76", capturedAt: "2026-12-24T23:34:21+03:00", usageConfirmedAt: "2026-12-25T00:04:00+03:00", files: { "braavolabs-approval-queue.png": { capturedAt: "2026-12-24T18:03:55+03:00" } } } };
    expect(factsProblems(desk)).toEqual([]);
    expect(factsProblems({ ...desk, braavolabs: { ...desk.braavolabs, files: { "x.png": { capturedAt: "2026-12-26" } } } }).join()).toMatch(/looked at before it was taken/);
    expect(factsProblems({})).not.toEqual([]);
    expect(factsProblems({ ...facts, lifeos: { ...facts.lifeos, capturedAt: "2999-01-01" } }).join()).toMatch(/future/);
  });
});
