import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRESS_FILES, PRESS_USE_RULES_APPROVED, pressPageEnabled } from "@/data/press";
import { PRESS_TEXT_KEYS, PRESS_TEXTS } from "@/data/press-texts";
import { company } from "@/data/company";
import { developmentPreviews } from "@/data/product-presentations";
import { publicRegistry, storeAddressReads } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { formatBytes, pressProducts } from "@/lib/press";
import { PressView } from "@/components/press/PressView";
import { URL_MATRIX } from "./fixtures/url-matrix";

vi.mock("next-intl/server", () => ({ setRequestLocale: () => undefined }));

const root = join(__dirname, "..");
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

// Files whose origin the record of YL-082 settles (docs/product-visual-provenance.md and the vault list of YL-082): our own
// app icons, byte-identical to the app's own icon file, the Braavolabs logo, byte-identical to the product's own file, and the
// site mark in this repository (its origin is not in the YL-082 list: the founder confirms it, see the vault request of YL-108). Captures are checked against developmentPreviews instead.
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
      const copy = join(root, "public/press", f.file);
      const original = join(root, "public", f.original);
      expect(sha(copy), f.file).toBe(sha(original));
      expect(statSync(copy).size, f.file).toBe(f.bytes);
      if (f.origin === "capture") {
        const record = developmentPreviews[f.product ?? ""]?.find((p) => p.path === f.original);
        expect(record, `${f.file} has no recorded capture`).toBeDefined();
        expect(record?.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(record?.sourceBuild).toMatch(/^development-ios-[0-9a-f]{40}$/);
      } else {
        expect(RECORDED_ORIGINALS.has(f.original), `${f.file}: origin not recorded`).toBe(true);
      }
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

  it("public/press holds exactly the listed files, and none of the pictures without a recorded origin", () => {
    expect(readdirSync(join(root, "public/press")).sort()).toEqual(PRESS_FILES.map((f) => f.file).sort());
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
      for (const f of PRESS_FILES) expect(sha(join(root, "public/press", f.file)), `${f.file} equals ${p}`).not.toBe(hash);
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
      expect(PRESS_TEXTS[locale].orCapture, locale).toContain("{date}");
    }
  });

  it("the descriptions say facts only: the founder's name as on the site, no money, no user numbers", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const t = PRESS_TEXTS[locale];
      for (const key of ["short", "medium", "long"] as const) {
        const value = t[key];
        expect(value, `${locale}.${key}`).not.toMatch(/[$€£₺]|USD|EUR|%/);
        expect([...value.matchAll(/\d+/g)].map((m) => m[0]).filter((n) => n !== "14"), `${locale}.${key}`).toEqual([]);
        if (key === "short") expect(value).not.toContain("Koçak");
        else expect(value, `${locale}.${key}`).toContain(company.founder.name);
      }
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
    const own = (h: string) => h.startsWith("src/app/[locale]/press/") || h.startsWith("src/components/press/") || h === "src/lib/press.ts";
    expect(hits.filter((h) => !own(h))).toEqual([]);
  });

  it("the address matrix carries a 404 line for every language", () => {
    const lines = URL_MATRIX.filter((e) => e.kind === "switched-off");
    expect(lines).toHaveLength(14);
    expect(lines.every((e) => e.firstStatus === 404 && /\/press$/.test(e.path))).toBe(true);
  });
});

describe("the rendered page", () => {
  const html = (locale: string) => renderToStaticMarkup(PressView({ locale, email: company.contact.email, rulesApproved: PRESS_USE_RULES_APPROVED }));

  it("needs no script, offers every file as a plain download link with format and size, in every language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const out = html(locale);
      expect(out, locale).not.toMatch(/<script|onclick|onload/i);
      for (const f of PRESS_FILES) {
        expect(out, `${locale} ${f.file}`).toContain(`href="/press/${f.file}" download`);
        expect(out, `${locale} ${f.file}`).toContain(formatBytes(f.bytes, locale));
      }
      expect(out, locale).toContain(`mailto:${company.contact.email}`);
      expect(out, locale).toContain("<h1");
    }
  });

  it("shows each product's name and version from the record, and the rules sentence is the 'being confirmed' one", () => {
    const out = html("en");
    for (const r of publicRegistry) expect(out).toContain(r.name);
    expect(out).toContain(storeAddressReads.find((r) => r.product === "lifeos" && r.store === "apple")!.liveVersion!);
    expect(PRESS_USE_RULES_APPROVED).toBe(false);
    expect(out).toContain(PRESS_TEXTS.en.rightsBody);
  });

  it("keeps right-to-left and three themes by construction: logical spacing only, theme tokens only, no fixed colours", () => {
    const src = readFileSync(join(root, "src/components/press/PressView.tsx"), "utf8");
    expect(src).not.toMatch(/\b(ml|mr|pl|pr|left|right)-\d|text-(left|right)|#[0-9a-fA-F]{3,6}\b|rgb\(/);
  });
});
