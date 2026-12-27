import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRESS_FILES, PRESS_USE_RULES_APPROVED, pressPageEnabled } from "@/data/press";
import { PRESS_TEXT_KEYS, PRESS_TEXTS } from "@/data/press-texts";
import { company } from "@/data/company";
import { publicRegistry, storeAddressReads } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { formatBytes, pressProducts, pressScreens } from "@/lib/press";
import { text } from "@/lib/localized";
import { PressView } from "@/components/press/PressView";
import { URL_MATRIX } from "./fixtures/url-matrix";

vi.mock("next-intl/server", () => ({ setRequestLocale: () => undefined, getTranslations: async () => (key: string) => key }));

const root = join(__dirname, "..");
/** The site's own alternative texts, given to the view as the page itself gives them. */
const screenAlts = (locale: string) => (JSON.parse(readFileSync(join(root, "messages", `${locale}.json`), "utf8")) as { productScreens: Record<string, string> }).productScreens;
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

// Files whose origin the record of YL-082 settles (docs/product-visual-provenance.md and the vault list of YL-082): our own
// app icons, byte-identical to the app's own icon file, the Braavolabs logo, byte-identical to the product's own file, and the
// site mark in this repository (the founder confirmed it as the press mark, 2026-12-22). App screens are not press files:
// they come from the records of YL-024 c.
const RECORDED_ORIGINALS = new Set([
  "/icon.svg",
  "/projects/lifeos/icon.png",
  "/projects/braavolabs/icon.png",
  "/projects/braavolabs/logo.png",
  "/projects/ostinato/icon.png",
]);

afterEach(() => vi.unstubAllEnvs());

describe("the files on the press page", () => {
  it("each is a byte copy of a site file with a recorded origin, with its real size, format and pixel size", () => {
    for (const f of PRESS_FILES) {
      const copy = join(root, "public/brand/press", f.file);
      const original = join(root, "public", f.original);
      expect(sha(copy), f.file).toBe(sha(original));
      expect(statSync(copy).size, f.file).toBe(f.bytes);
      expect(RECORDED_ORIGINALS.has(f.original), `${f.file}: origin not recorded`).toBe(true);
      if (f.format === "PNG") {
        const bytes = readFileSync(copy);
        expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect({ w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) }, f.file).toEqual({ w: f.width, h: f.height });
      } else {
        expect(readFileSync(copy, "utf8").trimStart().startsWith("<svg")).toBe(true);
        expect(f.width).toBeNull();
      }
    }
  });

  it("public/brand/press holds exactly the listed files, and none of the pictures without a recorded origin", () => {
    expect(readdirSync(join(root, "public/brand/press")).sort()).toEqual(PRESS_FILES.map((f) => f.file).sort());
    const unrecorded = [
      "public/brand/yulalab-banner.png",
      "public/projects/braavolabs/screenshot-audit-trail.png",
      "public/projects/braavolabs/screenshot-builder.png",
      "public/projects/lifeos/favicon.png",
    ];
    for (const p of unrecorded) {
      // YL-024 removes three of these files; a missing file cannot be on the page.
      if (!existsSync(join(root, p))) continue;
      const hash = sha(join(root, p));
      for (const f of PRESS_FILES) expect(sha(join(root, "public/brand/press", f.file)), `${f.file} equals ${p}`).not.toBe(hash);
    }
    for (const f of PRESS_FILES) {
      expect(f.original, f.file).not.toMatch(/design-preview|banner|screenshot-|favicon|stella|values-screen/);
    }
  });

  it("an archived product would not be listed", () => {
    expect(pressProducts().every((p) => p.lifecycle !== "archived")).toBe(true);
  });

  it("formats sizes plainly", () => {
    expect(formatBytes(309)).toBe("309 B");
    expect(formatBytes(87659)).toBe("86 KB");
    expect(formatBytes(1612397)).toBe("1.5 MB");
    expect(formatBytes(1612397, "de")).toBe("1,5 MB");
    expect(formatBytes(1612397, "ar")).toBe("1.5 MB");
  });
});

describe("products come from the one record", () => {
  const products = pressProducts();

  it("names, state, store address and version are the registry's, for every product, in the site's order", () => {
    expect(products.map((p) => p.slug)).toEqual(["lifeos", "braavolabs", "ostinato", "gravita", "lissom", "jablab", "choreia"]);
    for (const p of products) {
      const record = publicRegistry.find((r) => r.slug === p.slug)!;
      expect(p.name).toBe(record.name);
      expect(p.lifecycle).toBe(record.lifecycle);
      const read = storeAddressReads.find((r) => r.product === p.slug && r.store === "apple");
      if (p.version) {
        expect(p.version).toEqual({ value: read?.liveVersion, readOn: read?.verifiedAt });
        expect(p.appStoreUrl).toBe(record.surfaces.find((s) => s.kind === "ios")?.url);
      }
    }
    expect(products.find((p) => p.slug === "lifeos")?.version?.value).toBe(storeAddressReads.find((r) => r.product === "lifeos" && r.store === "apple")?.liveVersion);
  });

  it("the four research products stand as research: no store, no version, no file", () => {
    const research = products.filter((p) => ["gravita", "lissom", "jablab", "choreia"].includes(p.slug));
    expect(research).toHaveLength(4);
    for (const p of research) {
      expect(p.lifecycle).toBe("research");
      expect(p.appStoreUrl).toBeNull();
      expect(p.version).toBeNull();
      expect(p.files).toEqual([]);
    }
  });

  it("no product name, state or version is written in the press data or code", () => {
    const source = readFileSync(join(root, "src/data/press.ts"), "utf8") + readFileSync(join(root, "src/lib/press.ts"), "utf8");
    expect(source).not.toMatch(/1\.6\.1|1\.2\.0|1\.0\.2/);
    expect(source).not.toMatch(/name: "/);
  });
});

describe("texts in 14 languages", () => {
  it("every language has every key, filled", () => {
    expect(Object.keys(PRESS_TEXTS).sort()).toEqual([...SUPPORTED_LOCALES].sort());
    for (const locale of SUPPORTED_LOCALES) {
      for (const key of PRESS_TEXT_KEYS) expect(PRESS_TEXTS[locale][key].trim().length, `${locale}.${key}`).toBeGreaterThan(0);
      expect(Object.keys(PRESS_TEXTS[locale]).sort(), locale).toEqual([...PRESS_TEXT_KEYS].sort());
    }
  });

  it("the own description lines say facts only: the founder's name as on the site, no money, no user numbers", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const t = PRESS_TEXTS[locale];
      for (const key of ["founder", "researchNote"] as const) {
        const value = t[key];
        expect(value, `${locale}.${key}`).not.toMatch(/[$€£₺]|USD|EUR|%/);
        expect([...value.matchAll(/\d+/g)].map((m) => m[0]), `${locale}.${key}`).toEqual([]);
      }
      expect(t.founder, locale).toContain(company.founder.name);
    }
  });
});

describe("the switch", () => {
  it("is off unless exactly 1, and the default is off", () => {
    expect(pressPageEnabled(undefined)).toBe(false);
    expect(pressPageEnabled("")).toBe(false);
    expect(pressPageEnabled("true")).toBe(false);
    expect(pressPageEnabled("1")).toBe(true);
    expect(pressPageEnabled()).toBe(false);
  });

  it("with the switch off the page is a 404, and with it on it renders", async () => {
    const { default: Page } = await import("../src/app/[locale]/press/page");
    await expect(Page({ params: Promise.resolve({ locale: "en" }) })).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    vi.stubEnv("NEXT_PUBLIC_PRESS_PAGE_ENABLED", "1");
    expect(await Page({ params: Promise.resolve({ locale: "en" }) })).toBeTruthy();
  });

  it("nothing links to it: no navigation, sitemap, footer, message or data file names the address", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|json|mjs)$/.test(e.name) && /["'`]\/press["'`/]/.test(readFileSync(p, "utf8"))) hits.push(p.slice(root.length + 1));
      }
    };
    walk(join(root, "src"));
    walk(join(root, "messages"));
    const own = (h: string) => h.startsWith("src/app/[locale]/press/") || h.startsWith("src/components/press/") || h === "src/lib/press.ts" || h === "src/server/error-report.ts"; // the report list only knows the address
    expect(hits.filter((h) => !own(h))).toEqual([]);
  });

  it("the address matrix carries a 404 line for every language", () => {
    const lines = URL_MATRIX.filter((e) => e.kind === "switched-off");
    expect(lines).toHaveLength(14);
    expect(lines.every((e) => e.firstStatus === 404 && /\/press$/.test(e.path))).toBe(true);
  });
});

describe("the rendered page", () => {
  const html = (locale: string) => renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: PRESS_USE_RULES_APPROVED, screenAlts: screenAlts(locale) }));

  it("needs no script, offers every file as a plain download link with format and size, in every language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const out = html(locale);
      expect(out, locale).not.toMatch(/<script|onclick|onload/i);
      for (const f of PRESS_FILES) {
        expect(out, `${locale} ${f.file}`).toContain(`href="/brand/press/${f.file}" download`);
        expect(out, `${locale} ${f.file}`).toContain(formatBytes(f.bytes, locale));
      }
      expect(out, locale).toContain(`mailto:${company.contact.email}`);
      expect(out, locale).toContain("<h1");
    }
  });

  it("shows each product's name and version from the record", () => {
    const out = html("en");
    for (const r of publicRegistry) expect(out).toContain(r.name);
    expect(out).toContain(storeAddressReads.find((r) => r.product === "lifeos" && r.store === "apple")!.liveVersion!);
  });

  it("keeps right-to-left and three themes by construction: logical spacing only, theme tokens only, no fixed colours", () => {
    const src = readFileSync(join(root, "src/components/press/PressView.tsx"), "utf8");
    expect(src).not.toMatch(/\b(ml|mr|pl|pr|left|right)-\d|text-(left|right)|#[0-9a-fA-F]{3,6}\b|rgb\(/);
  });
});

describe("Arabic and phone repairs on the rendered page", () => {
  const html = (locale: string) => renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: PRESS_USE_RULES_APPROVED, screenAlts: screenAlts(locale) }));
  const readDate = storeAddressReads.find((r) => r.product === "lifeos" && r.store === "apple")!.verifiedAt!;

  it.each(["tr", "en", "ar"] as const)("%s: the version line keeps its brackets in the page direction, isolates App Store and the date each, and never breaks the date", (locale) => {
    const out = html(locale);
    expect(out).toContain(`<bdi dir="ltr" class="whitespace-nowrap">${readDate}</bdi>`);
    expect(out).toContain(`(<bdi>${PRESS_TEXTS[locale].appStore}</bdi>`);
    expect(out).not.toMatch(/<bdi>\(/);
    expect(out).not.toContain(`<span dir="ltr">${readDate}</span>`);
    expect(out).toMatch(new RegExp(`${readDate}</bdi>\\)`));
  });

  it.each(["tr", "en", "ar"] as const)("%s: format and size values stand beside their label (no own direction on the value); only the text inside is left to right", (locale) => {
    const out = html(locale);
    expect(out).not.toMatch(/<dd dir="ltr"/);
    for (const f of PRESS_FILES) expect(out).toContain(`<dd class="text-start"><bdi dir="ltr">${f.format}`);
    expect(out).toContain(`<bdi dir="ltr">${formatBytes(PRESS_FILES[1].bytes, locale)}</bdi>`);
  });

  it("the download links are at least 44 px high", () => {
    const links = [...html("en").matchAll(/<a href="\/brand\/press\/[^"]+" download="" class="([^"]+)"/g)];
    expect(links).toHaveLength(PRESS_FILES.length);
    for (const [, cls] of links) expect(cls).toContain("min-h-[44px]");
  });

  it("no screen capture is among the press files; the page shows exactly the recorded app screens, and works without one", () => {
    expect(PRESS_FILES.filter((f) => /screen|preview|capture/i.test(f.file + f.original))).toEqual([]);
    expect(readdirSync(join(root, "public/brand/press")).filter((f) => /screen|preview|capture/i.test(f))).toEqual([]);
    for (const locale of SUPPORTED_LOCALES) {
      const bare = renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: PRESS_USE_RULES_APPROVED, screens: [] }));
      expect(bare, locale).not.toMatch(/screen-|preview-|\d{8}\.png|-480w|\/screens\//);
      expect(bare, locale).toContain("<h1");
      const out = html(locale);
      expect(out, locale).not.toMatch(/screen-|preview-|\d{8}\.png/);
      expect([...out.matchAll(/href="(\/projects\/[^"]+)" download/g)].map((m) => m[1]).sort(), locale).toEqual(pressScreens().map((x) => x.path).sort());
    }
  });
});

describe("description and rules in 14 languages", () => {
  const html = (locale: string) =>
    renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: true, screenAlts: screenAlts(locale) })).replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

  it("the description uses the site's own words (shortDescription and mission), in each language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const out = html(locale);
      expect(out, locale).toContain(text(locale, company.shortDescription.tr, company.shortDescription.en));
      expect(out, locale).toContain(text(locale, company.mission.tr, company.mission.en));
      expect(out, locale).toContain(company.founder.name);
    }
  });

  it("Japanese and Chinese sentences join without a space, the others with one", () => {
    expect(html("ja")).toContain(text("ja", company.shortDescription.tr, company.shortDescription.en) + PRESS_TEXTS.ja.founder);
    expect(html("en")).toContain(company.shortDescription.en + " " + PRESS_TEXTS.en.founder);
  });

  it("the approved sentence of use is on the page in every language, with the address, and the switch stays off", () => {
    expect(PRESS_USE_RULES_APPROVED).toBe(true);
    for (const locale of SUPPORTED_LOCALES) {
      const rules = PRESS_TEXTS[locale].rules;
      expect(rules, locale).toContain("{email}");
      expect(html(locale), locale).toContain(rules.replace("{email}", company.contact.email));
      expect(html(locale), locale).not.toContain(PRESS_TEXTS[locale].rightsBody);
    }
    expect(pressPageEnabled()).toBe(false);
  });
});

describe("YL-108b: second browser look", () => {
  const html = (locale: string) =>
    renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: true, screenAlts: screenAlts(locale) })).replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  const firstOf = (s: string) => s.match(/^.*?(?:[.।](?=\s|$)|。)/u)?.[0] ?? s;
  const dd = (out: string, label: string) => out.match(new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>([^<]*)</dd>`))?.[1];

  it("the One sentence line shows exactly the first sentence of the site's short description, in every language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const full = text(locale, company.shortDescription.tr, company.shortDescription.en);
      const shown = dd(html(locale), PRESS_TEXTS[locale].lShort);
      expect(shown, locale).toBe(firstOf(full));
      expect(full.startsWith(shown!), locale).toBe(true);
    }
    expect(dd(html("tr"), "Tek cümle")).toBe("Yula Lab, yapay zekâ ve veri odaklı, insanın hayatını sadeleştiren ürünler tasarlayan bağımsız bir ürün laboratuvarıdır.");
  });

  it("the Short and Long lines still carry the full short description", () => {
    for (const locale of SUPPORTED_LOCALES) expect(html(locale), locale).toContain(text(locale, company.shortDescription.tr, company.shortDescription.en) + (locale === "ja" || locale === "zh-Hans" ? "" : " ") + PRESS_TEXTS[locale].founder);
  });

  it("the long description introduces the mission with a short lead in every language, his mission words unchanged", () => {
    expect(PRESS_TEXT_KEYS).toContain("missionLead");
    for (const locale of SUPPORTED_LOCALES) {
      const lead = (PRESS_TEXTS[locale] as unknown as Record<string, string>).missionLead;
      expect(lead, locale).toBeTruthy();
      const j = locale === "ja" || locale === "zh-Hans" ? "" : " ";
      const mission = text(locale, company.mission.tr, company.mission.en);
      expect(html(locale), locale).toContain(`${PRESS_TEXTS[locale].founder}${j}${lead}${j}${mission}`);
    }
  });

  it("the picture box has a fixed height, so nothing jumps when a picture loads", () => {
    const out = html("en");
    const boxes = [...out.matchAll(/<div class="([^"]*)"><img src="([^"]*)"/g)].map((m) => ({ cls: m[1], screen: m[2].includes("/screens/") }));
    expect(boxes).toHaveLength(PRESS_FILES.length + pressScreens().length);
    expect(boxes.filter((b) => b.screen)).toHaveLength(pressScreens().length);
    for (const b of boxes) expect(b.cls).toMatch(b.screen ? /(^| )h-72( |$)/ : /(^| )h-44( |$)/);
    expect(out).not.toContain("max-h-44");
  });

  it("the rules themselves end after the address in every language; the sentence about screen pictures is a text of its own", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const rules = PRESS_TEXTS[locale].rules;
      expect(rules, locale).toMatch(/\{email\}[.。।]$/);
      expect(html(locale), locale).toContain(rules.replace("{email}", company.contact.email));
    }
  });
});
