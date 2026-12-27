import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SLOTS, TWIN_MAX_SHARE, factsProblems, intake, twinOf } from "../scripts/screens/intake.mjs";

/**
 * The one command for the six real screens, tried on six made-up stand-in pictures drawn here, in a throw-away folder
 * under node_modules/.cache. The stand-ins are never part of a commit and the committed records stay as they are.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const TMP = path.join(ROOT, "node_modules/.cache/yl108-intake");
type Img = { png: (o?: object) => { toFile: (f: string) => Promise<unknown>; toBuffer: () => Promise<Buffer> }; removeAlpha: () => { raw: () => { toBuffer: () => Promise<Buffer> } } };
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

/** Every file below a folder with its hash, in a fixed order: two checkouts are the same when these lists are. */
function tree(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tree(p, base) : [`${path.relative(base, p)} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`];
  }).sort();
}
const newSite = (dir: string) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "src/data"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), "{}");
  return dir;
};
const states = (site: string) => ({ public: tree(path.join(site, "public")), records: existsSync(path.join(site, "src/data/product-screens-records.json")) ? readFileSync(path.join(site, "src/data/product-screens-records.json"), "utf8") : "" });
const LIFEOS = ["lifeos-today", "lifeos-focus", "lifeos-health-score"];
const BRAAVO = ["braavolabs-approval-queue", "braavolabs-activity-audit", "braavolabs-settings-budget"];

describe("a twin is always light beside its PNG", () => {
  const raw = (data: Buffer) => sharp(data).removeAlpha().raw().toBuffer();
  // Rows of small print on a plain ground: the kind of screen whose PNG is so small that the usual quality is too heavy.
  const print = (rows: number) => {
    const line = (y: number) => Array.from({ length: 40 }, (_, i) => `<rect x="${60 + i * 28}" y="${y}" width="${4 + ((i * 7 + y) % 17)}" height="22" rx="2" fill="#211f1c"/>`).join("");
    return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1206" height="2622"><rect width="100%" height="100%" fill="#f4f3ef"/>${Array.from({ length: rows }, (_, i) => line(80 + i * 60)).join("")}</svg>`)).png({ compressionLevel: 9 }).toBuffer();
  };

  it("where the usual quality is over the share the exact picture is taken, and it has the same pixels", async () => {
    const png = await print(40);
    const usual = await (sharp(png) as unknown as { webp: (o: object) => { toBuffer: () => Promise<Buffer> } }).webp({ quality: 84, effort: 6 }).toBuffer();
    expect(usual.length).toBeGreaterThan(png.length * TWIN_MAX_SHARE);
    const twin = await twinOf(sharp, png, 1206);
    expect(twin!.length).toBeLessThanOrEqual(png.length * TWIN_MAX_SHARE);
    expect((await raw(twin!)).equals(await raw(png))).toBe(true);
  }, 60_000);

  it("where nothing fits the answer is null, not a heavy twin", async () => {
    expect(await twinOf(sharp, await (sharp(randomBytes(64 * 64 * 3), { raw: { width: 64, height: 64, channels: 3 } })).png().toBuffer(), 1206)).toBeNull();
  }, 60_000);
});

describe("one product at a time (--product)", () => {
  it("taking the second product later gives the same files and the same records file, byte for byte, as both together, in both orders", async () => {
    const d = await folder("one-product-orders");
    const sites = { both: newSite(path.join(TMP, "one-product-orders/both")), lb: newSite(path.join(TMP, "one-product-orders/lb")), bl: newSite(path.join(TMP, "one-product-orders/bl")) };
    expect((await intake({ site: sites.both, from: d.from, facts })).faults).toEqual([]);

    // facts of the product that is not taken are not needed and not read
    const first = await intake({ site: sites.lb, from: d.from, facts: { lifeos: facts.lifeos }, product: "lifeos" });
    expect(first.faults).toEqual([]);
    expect(first.missing).toEqual(BRAAVO.map((n) => n));
    expect(first.missingText).toMatch(/NOT COMPLETE/);
    for (const place of ["approval-queue", "activity-audit", "settings-budget"]) expect(first.missingText).toContain(place);
    expect(first.missingText).not.toMatch(/lifeos/);
    expect(first.missingText).toMatch(/nothing empty and no "coming soon"/);
    expect(first.missingText).toMatch(/does not switch the press page on/);
    const afterLifeos = states(sites.lb);
    expect(Object.keys(JSON.parse(afterLifeos.records)).sort()).toEqual(LIFEOS.map((n) => `/projects/lifeos/screens/${n.slice(7)}.png`).sort());
    expect(afterLifeos.public.every((l) => l.startsWith("projects/lifeos/"))).toBe(true);
    expect(afterLifeos.public).toHaveLength(12);

    const second = await intake({ site: sites.lb, from: d.from, facts: { braavolabs: facts.braavolabs }, product: "braavolabs" });
    expect(second.faults).toEqual([]);
    expect(second.missing).toEqual([]);
    expect(second.missingText).toBe("");
    // the product taken first stays exactly as it was
    const afterBoth = states(sites.lb);
    expect(afterBoth.public.filter((l) => l.startsWith("projects/lifeos/"))).toEqual(afterLifeos.public);
    expect(states(sites.both)).toEqual(afterBoth);

    // the other order
    expect((await intake({ site: sites.bl, from: d.from, facts: { braavolabs: facts.braavolabs }, product: "braavolabs" })).missing).toEqual(LIFEOS);
    expect((await intake({ site: sites.bl, from: d.from, facts: { lifeos: facts.lifeos }, product: "lifeos" })).missing).toEqual([]);
    expect(states(sites.bl)).toEqual(states(sites.both));
    expect(states(sites.both).public).toHaveLength(24);
  }, 120_000);

  it("asks for every place of the product, refuses a missing or wrong picture of it with nothing written, and ignores the other product's pictures", async () => {
    const d = await folder("one-product-faults", (slot, i) => (slot.slug === "braavolabs" && i === 4 ? { width: 1170, height: 2532 } : {}));
    rmSync(path.join(d.from, "lifeos-health-score.png"));
    const site = newSite(path.join(TMP, "one-product-faults/site"));
    const missing = await intake({ site, from: d.from, facts, product: "lifeos" });
    expect(missing.faults).toEqual(["missing: lifeos-health-score.png"]);
    expect(states(site)).toEqual({ public: [], records: "" });

    // the wrong picture of Braavolabs does not stop LifeOS
    await standIn(path.join(d.from, "lifeos-health-score.png"), 2);
    const lifeos = await intake({ site, from: d.from, facts, product: "lifeos" });
    expect(lifeos.faults).toEqual([]);
    const lifeosState = states(site);

    // but it stops Braavolabs, and LifeOS stays as it was
    const braavo = await intake({ site, from: d.from, facts, product: "braavolabs" });
    expect(braavo.faults.join()).toMatch(/braavolabs-activity-audit.png: 1170x2532/);
    expect(braavo.written).toEqual([]);
    expect(states(site)).toEqual(lifeosState);

    // without the word it still wants all six
    const site2 = newSite(path.join(TMP, "one-product-faults/site2"));
    expect((await intake({ site: site2, from: d.from, facts })).faults.join()).toMatch(/1170x2532/);
    expect(states(site2)).toEqual({ public: [], records: "" });
  }, 120_000);

  it("a picture of one product that is the same as one already in for the other is refused, as when both are taken together", async () => {
    const d = await folder("one-product-twin");
    const site = newSite(path.join(TMP, "one-product-twin/site"));
    expect((await intake({ site, from: d.from, facts, product: "lifeos" })).faults).toEqual([]);
    writeFileSync(path.join(d.from, "braavolabs-activity-audit.png"), readFileSync(path.join(d.from, "lifeos-focus.png")));
    const refused = await intake({ site, from: d.from, facts, product: "braavolabs" });
    expect(refused.faults.join()).toMatch(/braavolabs-activity-audit.png: the same picture as projects\/lifeos\/screens\/focus.png/);
    const both = await intake({ site: newSite(path.join(TMP, "one-product-twin/site-both")), from: d.from, facts });
    expect(both.faults.join()).toMatch(/the same picture as lifeos-focus.png/);
  }, 90_000);

  it("the status bar of the other product counts: the same verdict one after the other as together, and the two reports stay side by side", async () => {
    // Braavolabs consistently with another clock: three alike among themselves, different from LifeOS
    const d = await folder("one-product-bar", (slot) => (slot.slug === "braavolabs" ? { clock: 400 } : {}));
    const site = newSite(path.join(TMP, "one-product-bar/site"));
    expect((await intake({ site, from: d.from, facts, product: "lifeos", out: d.out })).faults).toEqual([]);
    const before = states(site);
    const second = await intake({ site, from: d.from, facts, product: "braavolabs", out: d.out });
    expect(second.faults.join()).toMatch(/status bar differs: .*lifeos.*braavolabs/);
    expect(second.written).toEqual([]);
    expect(states(site)).toEqual(before);
    const together = await intake({ site: newSite(path.join(TMP, "one-product-bar/site-both")), from: d.from, facts });
    expect(together.faults.join()).toMatch(/status bar differs/);
    // a person who looked may accept it, and then both reports exist
    expect((await intake({ site, from: d.from, facts, product: "braavolabs", out: d.out, statusBarLookedAt: true })).faults).toEqual([]);
    expect(readdirSync(d.out).sort()).toEqual(["contact-sheet-braavolabs.png", "contact-sheet-lifeos.png", "report-braavolabs.md", "report-lifeos.md", "status-bars-braavolabs.png", "status-bars-lifeos.png"]);
  }, 120_000);

  it("a records file or a recorded picture that cannot be read is a fault, not a crash, and nothing is written", async () => {
    const d = await folder("one-product-broken");
    const site = newSite(path.join(TMP, "one-product-broken/site"));
    writeFileSync(path.join(site, "src/data/product-screens-records.json"), "{ not json");
    expect((await intake({ site, from: d.from, facts, product: "lifeos" })).faults.join()).toMatch(/cannot be read as JSON/);
    expect(existsSync(path.join(site, "public"))).toBe(false);
    expect((await intake({ site, from: d.from, facts, product: "lifeos" })).written).toEqual([]);
    const site2 = newSite(path.join(TMP, "one-product-broken/site2"));
    expect((await intake({ site: site2, from: d.from, facts, product: "lifeos" })).faults).toEqual([]);
    writeFileSync(path.join(site2, "public/projects/lifeos/screens/today.png"), "broken");
    const result = await intake({ site: site2, from: d.from, facts, product: "braavolabs" });
    expect(result.faults.join()).toMatch(/projects\/lifeos\/screens\/today.png: the picture already in cannot be read/);
    expect(result.written).toEqual([]);
  }, 90_000);

  it("--product needs a word, and --product=word works", async () => {
    const d = await folder("one-product-flag");
    const site = newSite(path.join(TMP, "one-product-flag/site"));
    const factsFile = path.join(TMP, "one-product-flag/facts.json");
    writeFileSync(factsFile, JSON.stringify(facts));
    const base = ["scripts/screens/intake.mjs", "--site", site, "--from", d.from, "--facts", factsFile, "--out", d.out];
    for (const bad of [["--product"], ["--product", "--check-only"], ["--product="]]) {
      let code = 0;
      let err = "";
      try { execFileSync("node", [...base, ...bad], { cwd: ROOT, encoding: "utf8", stdio: "pipe" }); } catch (e) { code = (e as { status?: number }).status ?? -1; err = String((e as { stderr?: string }).stderr); }
      expect([bad.join(" "), code]).toEqual([bad.join(" "), 2]);
      expect(err).toMatch(/--product needs one word/);
      expect(existsSync(path.join(site, "public"))).toBe(false);
    }
    expect(execFileSync("node", [...base, "--product=braavolabs", "--check-only"], { cwd: ROOT, encoding: "utf8" })).toMatch(/OK: three pictures of braavolabs/);
  }, 90_000);

  it("an unknown product word is refused", async () => {
    const d = await folder("one-product-word");
    const result = await intake({ site: d.site, from: d.from, facts, product: "ostinato" });
    expect(result.faults.join()).toMatch(/unknown product "ostinato"/);
    expect(existsSync(path.join(d.site, "public"))).toBe(false);
  }, 60_000);

  it("the command line takes the word and ends by naming the three places that have no picture", async () => {
    const d = await folder("one-product-cli");
    const site = newSite(path.join(TMP, "one-product-cli/site"));
    const factsFile = path.join(TMP, "one-product-cli/facts.json");
    writeFileSync(factsFile, JSON.stringify({ lifeos: facts.lifeos }));
    const args = ["scripts/screens/intake.mjs", "--site", site, "--from", d.from, "--facts", factsFile, "--out", d.out];
    const ok = execFileSync("node", [...args, "--product", "lifeos"], { cwd: ROOT, encoding: "utf8" });
    expect(ok).toMatch(/OK: three pictures of lifeos passed/);
    expect(ok).toMatch(/NOT COMPLETE: the set of six is not complete. braavolabs: 3 app places without a picture \(approval-queue, activity-audit, settings-budget\)/);
    expect(readFileSync(path.join(d.out, "report-lifeos.md"), "utf8")).toContain("## NOT COMPLETE");
    expect(readdirSync(d.out).sort()).toEqual(["contact-sheet-lifeos.png", "report-lifeos.md", "status-bars-lifeos.png"]);
    let refusal = "";
    try { execFileSync("node", args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" }); } catch (e) { refusal = String((e as { stderr?: string }).stderr); }
    expect(refusal).toMatch(/REFUSED, nothing written/);
    expect(refusal).toMatch(/facts braavolabs: tool missing/);
  }, 90_000);
});
