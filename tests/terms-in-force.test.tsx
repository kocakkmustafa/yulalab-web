import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { LEGAL_RECIPIENT_NAMES } from "@/data/legal-recipients";
import inForce from "@/data/terms-in-force.json";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { LEGAL_TEXT, LEGAL_WORDING } from "@/lib/legal-text";
import { copyVerdict } from "../scripts/ops/terms-copy.mjs";
import { CLASSES, expectedTerms, TERMS, termsPageProblems, termsProblems } from "../scripts/ops/terms-in-force.mjs";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * The terms in force stay on the page until new ones have their first day (section 13), whether the switch of the next texts is
 * on or off. The same question is asked of the finished build by the guard of a production deploy.
 */
const DAY = "2099-01-05";
const FROM = "2099-02-05";
const root = path.resolve(import.meta.dirname, "..");
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, JSON.parse(readFileSync(path.join(root, `messages/${locale}.json`), "utf8"))]));
const MOCKED = ["@/data/privacy-notice-switch", "@/data/legal-recipients", "@/data/legal-places", "@/data/legal-steps", "@/data/terms-starts"];

async function render(): Promise<Record<Locale, string>> {
  const page = (await import("@/app/[locale]/terms/page")).default as (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement>;
  const out = {} as Record<Locale, string>;
  for (const locale of SUPPORTED_LOCALES) {
    out[locale] = renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>{await page({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>);
  }
  return out;
}
function switched(live: boolean) {
  vi.resetModules();
  if (live) vi.useFakeTimers({ toFake: ["Date"], now: new Date("2099-02-10T12:00:00Z") });
  vi.doMock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: live, NEXT_NOTICE_VERSION: live ? DAY : null }));
  if (!live) return;
  const places = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, "Made-up place"]));
  vi.doMock("@/data/legal-places", () => ({ LEGAL_PLACES: { line1: places } }));
  vi.doMock("@/data/legal-recipients", async (original) => ({
    ...(await original<object>()),
    LEGAL_COMPANIES: { mailSender: "ireland", mailbox: "ireland" },
    LEGAL_RECIPIENTS: Object.fromEntries(LEGAL_RECIPIENT_NAMES.map((name) => [name, DAY])),
  }));
  vi.doMock("@/data/legal-steps", async (original) => ({ ...(await original<object>()), LEGAL_TEXT_DAY: DAY }));
  vi.doMock("@/data/terms-starts", async (original) => ({ ...(await original<object>()), TERMS_STARTS: [{ day: DAY, told: DAY, from: FROM }] }));
}
afterEach(() => {
  for (const name of MOCKED) vi.doUnmock(name);
  vi.resetModules();
  vi.useRealTimers();
});
const problems = (pages: Record<string, string>, terms = TERMS) => termsProblems((locale: string) => pages[locale] ?? null, SUPPORTED_LOCALES, terms);

describe("the page of the terms", () => {
  it("as the repository stands: the terms in force, or new ones with their first day", async () => {
    expect(problems(await render())).toEqual([]);
  }, 60_000);

  it("switch off: the terms in force, no first day", async () => {
    switched(false);
    const pages = await render();
    expect(problems(pages)).toEqual([]);
    expect(TERMS.changes).toEqual([]); // word for word the published terms
    for (const locale of SUPPORTED_LOCALES) expect(pages[locale], locale).not.toMatch(/data-terms-start|what-changed-terms/);
  }, 60_000);

  it("a saved copy of the real page is the same while the switch is off, and not decided with new terms on it", async () => {
    const copy = (locale: string, inside: string) => `<!DOCTYPE html><html lang="${locale}" class="a b"><body><header>Menu</header><main id="main-content" tabindex="-1" class="c"><div style="opacity:1">${inside}</div></main><script>1</script></body></html>`;
    switched(false);
    const pages = await render();
    for (const locale of SUPPORTED_LOCALES) expect(copyVerdict(copy(locale, pages[locale])), locale).toMatchObject({ verdict: "SAME", locale });
    expect(copyVerdict(copy("en", pages.en.replace("covers all five", "covers all six")))).toMatchObject({ verdict: "DIFFERENT" });
    vi.useRealTimers();
    switched(true);
    expect(copyVerdict(copy("en", (await render()).en))).toMatchObject({ verdict: "NOT DECIDED" });
  }, 60_000);

  it("switch on: new terms with their first day, and the terms in force below them", async () => {
    switched(true);
    const pages = await render();
    expect(problems(pages)).toEqual([]);
    for (const locale of SUPPORTED_LOCALES) {
      expect(pages[locale], locale).toContain(`data-terms-start="${FROM}"`);
      const [next, earlier] = pages[locale].split("data-earlier-terms");
      const plain = (text: string) => renderToStaticMarkup(<>{text}</>);
      expect(earlier, locale).toContain(plain(inForce.age[locale]));
      expect(earlier, locale).toContain(plain(inForce.motion[locale]));
      expect(next, locale).not.toContain(plain(inForce.age[locale]));
      expect(next, locale).not.toContain(plain(inForce.motion[locale]));
    }
  }, 60_000);
});

describe("refused", () => {
  const off = async () => {
    switched(false);
    return (await render()).en;
  };
  const on = async () => {
    switched(true);
    return (await render()).en;
  };
  const once = (html: string, from: string | RegExp, to: string) => {
    const after = html.replace(from, to);
    expect(after).not.toBe(html);
    return after;
  };
  const DIFFERS = /^differs from the terms in force and has no first day/;
  const EARLIER = /^the earlier terms are not the ones in force/;

  it.each<[string, () => Promise<string>, string | RegExp, string, RegExp]>([
    ["another word", off, "covers all five", "covers all six", DIFFERS],
    ["a sentence more in a paragraph", off, "The Motion apps are not medical devices.", "The Motion apps are not medical devices. A made-up fee applies.", DIFFERS],
    ["a sentence less", off, "Payment is charged to your store account. ", "", DIFFERS],
    ["a paragraph after the last one", off, /<\/section><\/div>$/, "<p>A made-up fee applies.</p></section></div>", DIFFERS],
    ["a paragraph before the title", off, "<h1", "<p>A made-up fee applies.</p><h1", /^other words above the terms/],
    ["a second list of changes", on, "<h1", '<aside aria-labelledby="what-changed-terms">A made-up fee applies.</aside><h1', /more than one list of changes/],
    ["a list of changes over the terms in force", off, "<h1", '<aside aria-labelledby="what-changed-terms">A made-up note.</aside><h1', /but no new terms/],
    ["another day", off, "2026-10-30</time>", "2026-12-26</time>", /^another day than/],
    ["a first day without the earlier terms", off, "<h1", `<p data-terms-start="${FROM}">${FROM}</p><h1`, /need both/],
    ["other earlier terms", on, /(data-earlier-terms[\s\S]*)covers all five/, "$1covers all six", EARLIER],
    ["earlier terms with a sentence less", on, /(data-earlier-terms[\s\S]*)Payment is charged to your store account\. /, "$1", EARLIER],
    ["no earlier terms", on, /<details[^>]*data-earlier-terms[\s\S]*<\/details>/, "", /need both/],
    ["a first day that is no day", on, new RegExp(FROM, "g"), "2099-02-31", /first day is not readable/],
    ["a first day without new terms", on, /(data-terms-start="[\s\S]*?<\/p>)[\s\S]*?(<details[^>]*data-earlier-terms[^>]*>\s*<summary[\s\S]*?<\/summary>)([\s\S]*)(<\/details>)/, "$1$3$2$3$4", /no new terms/],
    ["words nobody sees", off, "The Motion apps are not medical devices.", '<span hidden="">The Motion apps are not medical devices.</span>', /does not see/],
    ["words struck out", off, "The Motion apps are not medical devices.", "<del>The Motion apps are not medical devices.</del>", /does not see/],
    ["a first day that nobody can read", on, new RegExp(`(data-terms-start="${FROM}">[^<]*)${FROM}`), "$1soon", /first day is not readable/],
  ])("%s", async (_name, make, from, to, problem) => {
    const html = await make();
    expect(termsPageProblems(html, "en")).toEqual([]);
    expect(termsPageProblems(once(html, from, to), "en")).toEqual([expect.stringMatching(problem)]);
  }, 60_000);

  it("a word outside the terms but on the page of a finished build", async () => {
    const page = (inside: string) => `<html><body><header>Menu</header><main id="main-content">${inside}</main><footer>More</footer></body></html>`;
    const html = await off();
    expect(termsPageProblems(page(html), "en")).toEqual([]);
    expect(termsPageProblems(page(`${html}<p>A made-up fee applies.</p>`), "en")).toEqual([expect.stringMatching(DIFFERS)]);
  }, 60_000);

  it("a language without its page, and each problem said once with its languages", async () => {
    switched(false);
    const pages = await render();
    expect(problems({ ...pages, de: "", tr: pages.en, en: pages.tr })).toEqual([
      expect.stringMatching(/^terms \(tr, en\): other words above the terms/),
      "terms (de): no finished page",
    ]);
  }, 60_000);

  it("a change that calls itself something else than a class of the list, has no reason, or misses a language", () => {
    const list = (change: object) => ({ ...TERMS, changes: [change] });
    expect(expectedTerms("en", list({ id: "x", kind: "words", all: ["YULA Lab", "Yula Lab"] })).problems).toEqual(["x: no reason"]);
    expect(expectedTerms("en", list({ id: "x", kind: "wait", why: "x", all: ["YULA Lab", "Yula Lab"] })).problems).toEqual(["x: wait is no class of the list; a significant change needs its first day"]);
    expect(expectedTerms("en", list({ id: "x", kind: "words", why: "x", texts: { tr: ["a", "b"] } })).problems).toEqual(["x: not in this language"]);
    expect(expectedTerms("en", list({ id: "x", kind: "words", why: "x", texts: { en: ["Not in the terms.", "b"] } })).problems).toEqual(["x: its sentence is not there once"]);
  });
});

describe("the list", () => {
  it("has every language, and every change its class", () => {
    expect(Object.keys(TERMS.texts).sort()).toEqual([...SUPPORTED_LOCALES].sort());
    expect(Object.keys(TERMS.frame).sort()).toEqual([...SUPPORTED_LOCALES].sort());
    for (const { id, kind, all, texts } of TERMS.changes) {
      expect(CLASSES, id).toContain(kind);
      if (!all) expect(Object.keys(texts!).sort(), id).toEqual([...SUPPORTED_LOCALES].sort());
    }
  });

  /**
   * The texts of the terms behind the switch. While they are not on the page: write the new hash. Once they are on it: a changed
   * sentence is a new change of the terms, with a step, a note and, when the note says `wait`, a first day of its own.
   */
  it("names the next terms that were read last", () => {
    const next = {
      paragraphs: Object.entries(LEGAL_TEXT.paragraphs).filter(([id]) => id.startsWith("terms.")),
      notes: LEGAL_TEXT.notes.filter(({ docs }) => docs.includes("terms")),
      wording: [LEGAL_WORDING.all, LEGAL_WORDING.terms],
    };
    expect(createHash("sha256").update(JSON.stringify(next)).digest("hex")).toBe(TERMS.next);
  });
});
