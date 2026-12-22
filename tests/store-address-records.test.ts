import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publicRegistry, storeAddressReads } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import {
  STORE_ADDRESS_FIELDS,
  checkRegistryExport,
  storeAddressErrors,
  storeAddressForVisitor,
  type StoreAddressRead,
} from "@/lib/public-registry";

// YL-022a (roadmap section 9 YL-022, WEB-195/214/228): the addresses the Apple store holds, per language,
// as read on 2026-12-22, and the Google Play address fields (mail not recorded, no version).

const ROOT = join(__dirname, "..");
const SITE = "https://yulalab.com";
const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
const apple = (slug: string) => storeAddressReads.find((r) => r.product === slug && r.store === "apple")!;
const play = (slug: string) => storeAddressReads.find((r) => r.product === slug && r.store === "google-play")!;
const PRODUCTS = ["lifeos", "braavolabs", "ostinato"];

describe("store address records: shape and dates", () => {
  it("are valid", () => {
    expect(storeAddressErrors(storeAddressReads)).toEqual([]);
  });

  it("exist for exactly the three products with a live Apple version, Apple and Google Play each", () => {
    expect(storeAddressReads.map((r) => `${r.product}/${r.store}`).sort()).toEqual(
      PRODUCTS.flatMap((p) => [`${p}/apple`, `${p}/google-play`]).sort(),
    );
  });

  it.each(PRODUCTS)("%s Apple: read date is named in its source, window <= 60 days", (slug) => {
    const r = apple(slug);
    expect(r.source, "the read date must be written in the evidence text").toContain(r.verifiedAt!);
    const window = days(r.verifiedAt!, r.expiresAt!);
    expect(window).toBeGreaterThan(0);
    expect(window, "a longer window means the end date moved without a new read").toBeLessThanOrEqual(60);
  });

  it.each(PRODUCTS)("%s Google Play: read 2026-12-22, same window rule, source names the read day, no version and no country", (slug) => {
    const r = play(slug);
    expect(r.notRead).toBeUndefined();
    expect(r.source).toContain(r.verifiedAt!);
    expect(days(r.verifiedAt!, r.expiresAt!)).toBeLessThanOrEqual(60);
    expect(r.liveVersion, "no public Play listing: no version").toBeNull();
    expect(r.countriesRead).toEqual([]);
    // a record marked not read still carries no date
    const dated = { ...r, notRead: true as const, languages: {}, verifiedAt: "2026-12-22", expiresAt: "2027-02-20" };
    expect(storeAddressErrors([dated]).join("|")).toMatch(/carries no date/);
  });

  it("the live version and the countries match what the registry and manifest say about the same read", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "scripts/release/store-manifest.json"), "utf8")) as {
      entries: { product: string; surface: string; version: string | null; verifiedAt: string }[];
    };
    for (const slug of PRODUCTS) {
      const rows = manifest.entries.filter((e) => e.product === slug && e.surface === "ios");
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.version, `${slug} manifest version`).toBe(apple(slug).liveVersion);
        expect(row.verifiedAt, `${slug} manifest read day`).toBe(apple(slug).verifiedAt);
      }
      expect(publicRegistry.find((r) => r.slug === slug)!.surfaces.find((s) => s.kind === "ios")!.verifiedAt).toBe(apple(slug).verifiedAt);
      // Only TR, US and DE were found; the full country list was not read.
      expect(apple(slug).countriesRead).toEqual(["tr", "us", "de"]);
    }
  });
});

describe("store address records: values (pinned against the read, so one changed address is red)", () => {
  const LANGS = [...SUPPORTED_LOCALES];
  const BRAAVO = ["https://braavolabs.com/legal/account-deletion", "https://braavolabs.com/support", "https://braavolabs.com"];
  const row = (r: StoreAddressRead, lang: string) => STORE_ADDRESS_FIELDS.map((f) => {
    const v = r.languages[lang][f];
    return v.state === "set" ? v.url : null;
  });

  it("LifeOS: tr and en-US", () => {
    expect(Object.keys(apple("lifeos").languages)).toEqual(["tr", "en-US"]);
    expect(row(apple("lifeos"), "tr")).toEqual(["/privacy/lifeos", "/delete-account/lifeos", "/support", "/projects/lifeos"]);
    expect(row(apple("lifeos"), "en-US")).toEqual(["/en/privacy/lifeos", "/en/delete-account/lifeos", "/en/support", "/projects/lifeos"]);
  });

  it("Braavolabs: 14 languages, tr privacy without /en, the other 13 with /en, the rest the same everywhere", () => {
    expect(Object.keys(apple("braavolabs").languages)).toEqual(LANGS);
    for (const lang of LANGS) {
      const privacy = lang === "tr" ? "/privacy/braavolabs" : "/en/privacy/braavolabs";
      expect(row(apple("braavolabs"), lang), lang).toEqual([privacy, ...BRAAVO]);
    }
  });

  it("Ostinato: own-language privacy, empty privacy choices and marketing in all 14, support tr and en", () => {
    expect(Object.keys(apple("ostinato").languages)).toEqual(LANGS);
    for (const lang of LANGS) {
      expect(row(apple("ostinato"), lang), lang).toEqual([`/${lang}/privacy/motion`, null, lang === "tr" ? "/tr/support" : "/en/support", null]);
    }
  });

  it("an empty field is recorded as empty, not left out and not filled", () => {
    for (const lang of LANGS) {
      expect(apple("ostinato").languages[lang].privacyChoices).toEqual({ state: "empty" });
      expect(apple("ostinato").languages[lang].marketing).toEqual({ state: "empty" });
    }
  });
});

describe("store address records: every own-domain address is a real route or a known redirect", () => {
  const registrySlugs = publicRegistry.map((r) => r.slug);
  const pageDir = (rest: string) => join(ROOT, "src/app/[locale]", ...rest.split("/").filter(Boolean));
  // Known redirect: the default language (tr) has no path prefix, `/tr/...` answers 307 to the same path without it.
  // The other 13 languages are real `[locale]` routes. A path is a route when its page file exists, or when it is a
  // project page of a slug in the registry (`projects/[slug]`).
  function resolve(path: string): string | null {
    const [first, ...tail] = path.split("/").filter(Boolean);
    const rest = (SUPPORTED_LOCALES as readonly string[]).includes(first) ? tail : [first, ...tail];
    const joined = rest.join("/");
    if (existsSync(join(pageDir(joined), "page.tsx"))) return joined;
    if (rest[0] === "projects" && rest.length === 2 && registrySlugs.includes(rest[1])) return joined;
    return null;
  }
  const own = (url: string) => (url.startsWith("/") ? url : url.startsWith(`${SITE}/`) ? url.slice(SITE.length) : null);
  const all = storeAddressReads.flatMap((r) =>
    Object.entries(r.languages).flatMap(([lang, f]) =>
      STORE_ADDRESS_FIELDS.flatMap((field) => {
        const v = f[field];
        return v.state === "set" ? [{ id: `${r.product}/${lang}/${field}`, url: v.url }] : [];
      }),
    ),
  );

  it("has addresses to check", () => {
    expect(all.length).toBeGreaterThan(80);
  });

  it("every own-domain address resolves", () => {
    const bad = all.filter((a) => own(a.url) !== null && resolve(own(a.url)!) === null);
    expect(bad, `no route for: ${bad.map((b) => `${b.id} ${b.url}`).join(", ")}`).toEqual([]);
  });

  it("the resolver rejects a path that is not a route (the check can fail)", () => {
    expect(resolve("/suport")).toBeNull();
    expect(resolve("/en/privacy/nonexistent")).toBeNull();
    expect(resolve("/en/support")).toBe("support");
    expect(resolve("/tr/support")).toBe("support");
  });

  it("outside addresses are only Braavolabs, the host the registry already names", () => {
    const outside = all.filter((a) => own(a.url) === null);
    expect(outside.length).toBeGreaterThan(0);
    const hosts = new Set(outside.map((a) => new URL(a.url).host));
    expect([...hosts]).toEqual(["braavolabs.com"]);
    const web = publicRegistry.find((r) => r.slug === "braavolabs")!.surfaces.find((s) => s.kind === "web")!;
    expect(new URL(web.url).host).toBe("braavolabs.com");
  });

  it("the store holds the same own-site privacy and support address as the registry for the default language", () => {
    for (const [slug, lang] of [["lifeos", "tr"], ["braavolabs", "tr"]] as const) {
      const rec = publicRegistry.find((r) => r.slug === slug)!;
      expect(apple(slug).languages[lang].privacyPolicy, `${slug} privacy`).toEqual({ state: "set", url: rec.privacyUrl });
      expect(apple(slug).languages[lang].support, `${slug} support`).toEqual(slug === "lifeos" ? { state: "set", url: rec.supportUrl } : { state: "set", url: "https://braavolabs.com/support" });
    }
  });
});

describe("store address records: 'not read' is never shown as available or not available", () => {
  const notRead = (slug: string): StoreAddressRead => ({
    product: slug, store: "google-play", liveVersion: null, countriesRead: [], languages: {}, notRead: true,
    source: "not read: test", verifiedAt: null, expiresAt: null,
  });

  it.each(PRODUCTS)("%s Google Play: a contact mail is not recorded, an address of another store is never copied in", (slug) => {
    const r = play(slug);
    expect(Object.keys(r.languages)).toEqual(["default"]);
    expect(r.languages.default.support).toEqual({ state: "notRecorded" });
    expect(storeAddressForVisitor(r, "default", "support")).toEqual({ kind: "none" });
    expect(JSON.stringify(r)).not.toMatch(/@/);
    expect(storeAddressForVisitor(r, "default", "privacyPolicy").kind).toBe("link");
  });

  it.each(PRODUCTS)("%s: a Play record marked not read gives nothing for any field, even if it wrongly carried an address", (slug) => {
    for (const field of STORE_ADDRESS_FIELDS) expect(storeAddressForVisitor(notRead(slug), "default", field)).toEqual({ kind: "none" });
    const wrong: StoreAddressRead = {
      ...notRead(slug),
      languages: { tr: { privacyPolicy: { state: "set", url: "/support" }, privacyChoices: { state: "empty" }, support: { state: "empty" }, marketing: { state: "empty" } } },
    };
    expect(storeAddressForVisitor(wrong, "tr", "privacyPolicy")).toEqual({ kind: "none" });
  });

  it("the validator refuses a not-read Play record filled from Apple and a read store with a missing field", () => {
    const filled: StoreAddressRead = { ...notRead("lifeos"), languages: apple("lifeos").languages };
    expect(storeAddressErrors([filled]).join("|")).toMatch(/not read carries no language/);
    const missing = { ...apple("lifeos"), languages: { tr: { privacyPolicy: { state: "empty" } } } } as unknown as StoreAddressRead;
    expect(storeAddressErrors([missing]).join("|")).toMatch(/missing field support/);
  });

  it("pinned Play values (one changed address is red)", () => {
    const row = (slug: string) => STORE_ADDRESS_FIELDS.map((f) => {
      const v = play(slug).languages.default[f];
      return v.state === "set" ? v.url : v.state;
    });
    expect(row("lifeos")).toEqual(["/privacy/lifeos", "/delete-account/lifeos", "notRecorded", "/projects/lifeos"]);
    expect(row("braavolabs")).toEqual(["https://braavolabs.com/privacy", "https://braavolabs.com/legal/account-deletion", "notRecorded", "https://braavolabs.com"]);
    expect(row("ostinato")).toEqual(["/en/privacy/motion", "/en/delete-account/motion", "notRecorded", "/"]);
  });

  it("an empty Apple field gives no link and no wording", () => {
    expect(storeAddressForVisitor(apple("ostinato"), "tr", "marketing")).toEqual({ kind: "none" });
    expect(storeAddressForVisitor(apple("lifeos"), "tr", "support")).toEqual({ kind: "link", url: "/support" });
  });
});

describe("store address records: the exported file and the source are the same", () => {
  const file = JSON.parse(readFileSync(join(ROOT, "public/portfolio-registry.json"), "utf8")) as { storeAddresses: unknown };

  it("storeAddresses in public/portfolio-registry.json equals the source, key for key", () => {
    expect(file.storeAddresses).toEqual(JSON.parse(JSON.stringify(storeAddressReads)));
  });

  it("the whole file is current (export --check logic)", () => {
    const text = readFileSync(join(ROOT, "public/portfolio-registry.json"), "utf8");
    expect(checkRegistryExport(text, publicRegistry, new Date()).errors).toEqual([]);
  });

  it("one changed address in the source makes the exported file stale", () => {
    const text = readFileSync(join(ROOT, "public/portfolio-registry.json"), "utf8");
    const changed = structuredClone(storeAddressReads);
    (changed[0].languages.tr.support as { url: string }).url = "/terms";
    expect(checkRegistryExport(text, publicRegistry, new Date(), changed).errors.join("|")).toMatch(/stale/);
  });
});
