import "./helpers/texts-before";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { LEGAL_VERSIONS, lastUpdated, type LegalDocKey } from "@/data/legal-versions";
import { WhatChanged } from "@/components/legal/WhatChanged";
import LifeosPrivacyPage from "@/app/[locale]/privacy/lifeos/page";
import BraavolabsPrivacyPage from "@/app/[locale]/privacy/braavolabs/page";
import MotionPrivacyPage from "@/app/[locale]/privacy/motion/page";
import TermsPage from "@/app/[locale]/terms/page";
import LifeosDeletePage from "@/app/[locale]/delete-account/lifeos/page";
import MotionDeletePage from "@/app/[locale]/delete-account/motion/page";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

// WEB-073: the dated "what changed in this version" summary and the version list on six legal pages.
const DOCS = Object.keys(LEGAL_VERSIONS) as LegalDocKey[];
/** The pages that show a list of what changed. */
const LISTED = DOCS.filter((doc) => !LEGAL_VERSIONS[doc].current.withoutList);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const root = process.cwd();
const catalog = (locale: string): Record<string, string> =>
  JSON.parse(fs.readFileSync(path.join(root, "messages", `content-${locale}.json`), "utf8")) as Record<string, string>;

const PAGE_FILES: Record<LegalDocKey, string> = {
  "privacy-lifeos": "src/app/[locale]/privacy/lifeos/page.tsx",
  "privacy-braavolabs": "src/app/[locale]/privacy/braavolabs/page.tsx",
  "privacy-motion": "src/app/[locale]/privacy/motion/page.tsx",
  terms: "src/app/[locale]/terms/page.tsx",
  "delete-lifeos": "src/app/[locale]/delete-account/lifeos/page.tsx",
  "delete-motion": "src/app/[locale]/delete-account/motion/page.tsx",
};

const PAGES: Record<LegalDocKey, (props: { params: Promise<{ locale: string }> }) => Promise<React.ReactElement>> = {
  "privacy-lifeos": LifeosPrivacyPage,
  "privacy-braavolabs": BraavolabsPrivacyPage,
  "privacy-motion": MotionPrivacyPage,
  terms: TermsPage,
  "delete-lifeos": LifeosDeletePage,
  "delete-motion": MotionDeletePage,
};

const withIntl = (locale: string, element: React.ReactElement) =>
  renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={{}}>{element}</NextIntlClientProvider>);

describe("legal version data", () => {
  it("covers the six dated legal pages and never the Burun Farkı page", () => {
    expect([...DOCS].sort()).toEqual(
      ["delete-lifeos", "delete-motion", "privacy-braavolabs", "privacy-lifeos", "privacy-motion", "terms"],
    );
    for (const key of DOCS) expect(key).not.toMatch(/burun/i);
  });

  it.each(DOCS)("%s: valid dates, current is the newest, archive is newest first", (doc) => {
    const { current, archive } = LEGAL_VERSIONS[doc];
    const all = [current.date, ...archive.map((version) => version.date)];
    for (const date of all) {
      expect(date).toMatch(ISO_DATE);
      expect(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(date);
    }
    expect([...all].sort().reverse()).toEqual(all);
    expect(new Set(all).size).toBe(all.length);
    expect(lastUpdated(doc)).toBe(current.date);
  });

  it.each(DOCS)("%s: every item has both a Turkish and an English sentence", (doc) => {
    const { current, archive } = LEGAL_VERSIONS[doc];
    expect(current.changes.length).toBeGreaterThan(0);
    for (const change of current.changes) {
      expect(change.tr.trim().length).toBeGreaterThan(10);
      expect(change.en.trim().length).toBeGreaterThan(10);
      expect(change.tr).not.toBe(change.en);
    }
    expect(new Set(current.changes.map((change) => change.en)).size).toBe(current.changes.length);
    for (const version of archive) {
      expect(version.changes.length).toBeGreaterThan(0);
      for (const [tr, en] of version.changes) {
        expect(tr.trim().length).toBeGreaterThan(10);
        expect(en.trim().length).toBeGreaterThan(10);
        expect(tr).not.toBe(en);
      }
    }
  });

  it("the 2026-10-30 terms entry is the terms' own (not the shared notices/retention line) and the Motion deletion page keeps its 10-30 entry", () => {
    // The published terms: their only version, shown without a list.
    expect(LEGAL_VERSIONS.terms.archive).toEqual([]);
    expect(LEGAL_VERSIONS.terms.current).toMatchObject({ date: "2026-10-30", withoutList: true });
    const termsText = LEGAL_VERSIONS.terms.current.changes.flatMap(({ tr, en }) => [tr, en]).join(" ").toLowerCase();
    expect(termsText).not.toContain("retention");
    expect(termsText).not.toContain("saklama");
    expect(termsText).toContain("30 days");
    expect(termsText).toContain("liability");
    expect(LEGAL_VERSIONS["delete-motion"].archive.map((version) => version.date)).toEqual(["2026-12-02", "2026-10-30"]);
  });

  it("the Motion privacy summary states the removed deletion commitment and the changed notice route", () => {
    // WEB-160 added a 2026-12-11 version, the camera-sentence removal a 2026-12-17 version and the wording on the measured
    // lessons one more on top; the 2026-12-02 wording now sits third in the archive.
    expect(LEGAL_VERSIONS["privacy-motion"].archive.map((version) => version.date)).toEqual(["2026-12-17", "2026-12-11", "2026-12-02", "2026-10-30"]);
    const english = LEGAL_VERSIONS["privacy-motion"].archive[2].changes.map(([, en]) => en).join(" ");
    expect(english).toContain("30/60-day deletion commitment");
    expect(english).toContain("no fixed period");
    expect(english).toContain("on this page");
    expect(english).toContain("instead of inside the app");
    // The restored-backup re-deletion sentence softened from a certainty to an aim on both Motion pages.
    expect(english).toContain("stated as an aim, no longer as a certainty");
    const deletion = LEGAL_VERSIONS["delete-motion"].archive[0].changes.map(([, en]) => en).join(" ");
    expect(deletion).toContain("stated as an aim, no longer as a certainty");
    const archivedDeletion = LEGAL_VERSIONS["delete-motion"].archive[1].changes.flat().join(" ");
    expect(archivedDeletion).toContain("3 years");
    expect(archivedDeletion).toContain("90 days after the last message");
  });

  it("the current summary of every page exists in all twelve secondary catalogues, translated", () => {
    const required = [
      "What changed in this version",
      "This summary does not replace the text itself.",
      "Previous versions",
      "English",
      ...LISTED.flatMap((doc) => LEGAL_VERSIONS[doc].current.changes.filter(({ all }) => !all).map((change) => change.en)),
    ];
    // A change with all its languages beside it does not need the catalogues.
    const complete = LISTED.flatMap((doc) => LEGAL_VERSIONS[doc].current.changes.flatMap(({ all }) => all ?? []));
    for (const locale of SUPPORTED_LOCALES.filter((candidate) => candidate !== "tr" && candidate !== "en")) {
      const messages = catalog(locale);
      for (const phrase of required) {
        expect(messages[phrase], `${locale}: ${phrase}`).toBeTruthy();
        expect(messages[phrase], `${locale} is only a copy of English: ${phrase}`).not.toBe(phrase);
      }
      for (const all of complete) {
        expect(all[locale], `${locale}: ${all.en}`).toBeTruthy();
        expect(all[locale], `${locale} is only a copy of English: ${all.en}`).not.toBe(all.en);
      }
    }
  });
});

describe("the six pages read their date from the data file", () => {
  it.each(DOCS)("%s: the page source has no hard-coded date and imports lastUpdated", (doc) => {
    const source = fs.readFileSync(path.join(root, PAGE_FILES[doc]), "utf8");
    expect(source).toContain(`lastUpdated("${doc}")`);
    expect(source).toContain("<WhatChanged");
    expect(source).not.toMatch(/\b20\d{2}-\d{2}-\d{2}\b/);
  });

  it("the Burun Farkı page does not use the version data", () => {
    const source = fs.readFileSync(path.join(root, "src/app/[locale]/privacy/burunfarki/page.tsx"), "utf8");
    expect(source).not.toContain("legal-versions");
    expect(source).not.toContain("WhatChanged");
  });

  it("only the terms are published without the list", async () => {
    expect(DOCS.filter((doc) => !LISTED.includes(doc))).toEqual(["terms"]);
    for (const locale of SUPPORTED_LOCALES) {
      const html = withIntl(locale, await PAGES.terms({ params: Promise.resolve({ locale }) }));
      expect(html).toContain(`dateTime="${lastUpdated("terms")}"`);
      expect(html).not.toContain("<aside");
      expect(withIntl(locale, <WhatChanged doc="terms" />)).toBe("");
    }
  });

  it.each(LISTED)("%s: renders the box and the same date in Turkish and English", async (doc) => {
    for (const locale of ["tr", "en"]) {
      const element = await PAGES[doc]({ params: Promise.resolve({ locale }) });
      const html = withIntl(locale, element);
      expect(html).toContain(`dateTime="${lastUpdated(doc)}"`);
      expect(html).toContain(locale === "tr" ? "Bu sürümde ne değişti" : "What changed in this version");
      for (const change of LEGAL_VERSIONS[doc].current.changes) {
        expect(html).toContain(escaped(locale === "tr" ? change.tr : change.en));
      }
    }
  });
});

describe.each(SUPPORTED_LOCALES)("WhatChanged box (%s)", (locale) => {
  const messages = locale === "tr" || locale === "en" ? {} : catalog(locale);

  it.each(LISTED)("%s: heading, date, current items and note in this language", (doc) => {
    const html = withIntl(locale, <WhatChanged doc={doc} />);
    const heading =
      locale === "tr" ? "Bu sürümde ne değişti" : locale === "en" ? "What changed in this version" : messages["What changed in this version"];
    expect(html).toContain(escaped(heading));
    expect(html).toContain(`dateTime="${lastUpdated(doc)}"`);
    for (const change of LEGAL_VERSIONS[doc].current.changes) {
      const expected = locale === "tr" ? change.tr : locale === "en" ? change.en : change.all?.[locale] ?? messages[change.en];
      expect(expected, change.en).toBeTruthy();
      expect(html).toContain(escaped(expected));
    }
  });

  it("lists earlier versions; outside Turkish and English they are English text marked as such", () => {
    const html = withIntl(locale, <WhatChanged doc="privacy-motion" />);
    const [archived] = LEGAL_VERSIONS["privacy-motion"].archive;
    const [tr, en] = archived.changes[0];
    expect(html).toContain(`dateTime="${archived.date}"`);
    if (locale === "tr") {
      expect(html).toContain(escaped(tr));
      expect(html).not.toContain(escaped(en));
      expect(html).not.toContain('lang="en"');
    } else if (locale === "en") {
      expect(html).toContain(escaped(en));
      expect(html).not.toContain('lang="en"');
    } else {
      expect(html).toContain(escaped(en));
      expect(html).not.toContain(escaped(tr));
      expect(html).toContain('lang="en"');
      expect(html).toContain(escaped(messages["English"]));
    }
  });

  it("shows no list of earlier versions when a page has none", () => {
    const html = withIntl(locale, <WhatChanged doc="delete-lifeos" />);
    expect(html).not.toContain("<details");
  });
});
