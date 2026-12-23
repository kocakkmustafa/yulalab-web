// @ts-expect-error The existing jsdom runtime has no installed declarations; keep this Node-only harness without adding a dependency.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { productExample } from "@/components/journey/example";
import { ProductExample } from "@/components/journey/ProductExample";
import { ProductPage } from "@/components/projects/ProductPage";
import { caseStudies } from "@/data/case-studies";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { localized } from "@/lib/localized";
import { validateCaseStudy, type CaseStudy } from "@/lib/case-studies";

/** YL-107 (WEB-078): the example of use on a product page. The case below is made up and lives only in this test. */
const root = path.resolve(import.meta.dirname, "..");
const messagesOf = (locale: string) => JSON.parse(readFileSync(path.join(root, "messages", `${locale}.json`), "utf8"));
const lifeos = projects.find(({ slug }) => slug === "lifeos")!;
const claim = publicRegistry.find(({ slug }) => slug === "lifeos")!.claims.find(({ figures }) => figures?.length)!;
const during = new Date(`${claim.verifiedAt}T12:00:00Z`);

const madeUp = (change: Partial<CaseStudy> = {}): CaseStudy => ({
  slug: "made-up", productSlug: "lifeos", titleTr: "Uydurma örnek", titleEn: "Made-up example",
  permission: { kind: "self-owned", grantedBy: "Yula Lab", grantedAt: claim.verifiedAt, scopeTr: "Uydurma izin.", scopeEn: "Made-up right." },
  baselineTr: "Uydurma başlangıç.", baselineEn: "Made-up start.", constraintTr: "Uydurma kısıt.", constraintEn: "Made-up limit.",
  decisions: [{ date: claim.verifiedAt, summaryTr: "Uydurma karar.", summaryEn: "Made-up decision." }],
  artifacts: [{ kind: "code", labelTr: "Uydurma kaynak", labelEn: "Made-up source", source: "made/up/file.ts" }],
  outcome: { claimId: claim.id, figure: claim.figures![0], metricTr: "Uydurma ölçü", metricEn: "Made-up measure" },
  failureTr: "Uydurma hata.", failureEn: "Made-up failure.", changedAfterTr: "Uydurma değişiklik.", changedAfterEn: "Made-up change.",
  verifiedAt: claim.verifiedAt, expiresAt: "2999-01-01", ...change,
});

function page(slug: string, locale: string): Document {
  const fail = (error: Error): never => { throw error; };
  return new JSDOM(renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messagesOf(locale)} timeZone="UTC" onError={fail}>
      <ProductPage project={projects.find((p) => p.slug === slug)!} />
    </NextIntlClientProvider>,
  )).window.document;
}
const example = (doc: Document) => doc.querySelector<HTMLElement>("[data-testid=product-example]");

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: during }); });
afterEach(() => { caseStudies.length = 0; vi.useRealTimers(); });

describe("what is on record today", () => {
  it("is no example, so no product page shows one", () => {
    expect(caseStudies).toEqual([]);
    for (const { slug } of projects) expect(example(page(slug, "en")), slug).toBeNull();
  });
});

describe("which example may be shown", () => {
  const shown = (change: Partial<CaseStudy>, project = lifeos, now = during) => productExample(project, [madeUp(change)], publicRegistry, now);

  it("one with right, proof and a product that can be used today", () => {
    expect(validateCaseStudy(madeUp(), publicRegistry)).toEqual([]);
    const found = shown({});
    expect(found?.study.slug).toBe("made-up");
    expect(lifeos.links.map(({ href }) => href)).toContain(found?.href);
  });

  it.each<[string, Partial<CaseStudy>]>([
    ["no right", { permission: undefined }],
    ["someone else's right without its paper", { permission: { kind: "written-third-party", grantedBy: "Someone", grantedAt: claim.verifiedAt, scopeTr: "x", scopeEn: "x" } }],
    ["no source", { artifacts: [] }],
    ["a figure that is not in the product record", { outcome: { claimId: claim.id, figure: "95%", metricTr: "Ölçü", metricEn: "Measure" } }],
    ["another product", { productSlug: "ostinato" }],
  ])("not one with %s", (_, change) => expect(shown(change)).toBeNull());

  it("not on the page of another product that can be used too", () => {
    const others = projects.filter((p) => p.slug !== "lifeos" && p.links.some(({ href }) => href));
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) expect(shown({}, other), other.slug).toBeNull();
    // The same product under another name in the address would pass, so it is the name that keeps it out.
    expect(shown({}, { ...others[0], slug: "lifeos", status: "live", links: lifeos.links, primaryCtaKind: lifeos.primaryCtaKind })).not.toBeNull();
  });

  it("not after its window has closed", () => {
    const day = 86_400_000;
    const closes = new Date(during.getTime() + day).toISOString().slice(0, 10);
    expect(shown({ expiresAt: closes })).not.toBeNull();
    expect(shown({ expiresAt: closes }, lifeos, new Date(during.getTime() + 3 * day))).toBeNull();
  });

  it("not for a product without a working public address", () => {
    expect(shown({}, { ...lifeos, links: [] })).toBeNull();
    expect(shown({}, { ...lifeos, links: lifeos.links.map((link) => ({ ...link, href: "https://testflight.apple.com/join/made-up" })) })).toBeNull();
    expect(shown({}, { ...lifeos, status: "coming-soon" })).toBeNull();
    expect(shown({}, { ...lifeos, status: "research" })).toBeNull();
  });
});

describe("the template", () => {
  it.each([...SUPPORTED_LOCALES])("%s: labels of the site, every part of the case, one way to the product", (locale) => {
    caseStudies.push(madeUp());
    const doc = page("lifeos", locale);
    const el = example(doc)!;
    const messages = messagesOf(locale);
    expect([...el.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([messages.home.scene1.resultLabel, messages.home.scene5.fields.learned, messages.notes.sourcesHeading]);
    expect(doc.getElementById(el.getAttribute("aria-labelledby")!)?.textContent).toBe(locale === "tr" ? "Uydurma örnek" : "Made-up example");
    for (const part of [claim.figures![0], localized({ tr: claim.scopeTr, en: claim.scopeEn }, locale), "made/up/file.ts", messages.footer.navCaseStudies]) expect(el.textContent).toContain(part);
    const said = madeUp();
    for (const [tr, en] of [
      [said.baselineTr, said.baselineEn], [said.constraintTr, said.constraintEn], [said.decisions[0].summaryTr, said.decisions[0].summaryEn],
      [said.outcome.metricTr, said.outcome.metricEn], [said.failureTr, said.failureEn], [said.changedAfterTr, said.changedAfterEn],
      [said.permission.scopeTr, said.permission.scopeEn],
    ]) expect(el.textContent).toContain(locale === "tr" ? tr : en);
    expect(el.querySelector("time")?.getAttribute("datetime")).toBe(said.decisions[0].date);
    // English inside another language is marked as English.
    expect(el.querySelector("h2 bdi")?.getAttribute("lang") ?? null).toBe(locale === "tr" || locale === "en" ? null : "en");
    expect([...el.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([productExample(lifeos)!.href]);
    expect(el.querySelector("img")).toBeNull();
  });

  it("changes nothing on the page around it", () => {
    const before = page("lifeos", "en").body.innerHTML;
    caseStudies.push(madeUp());
    const doc = page("lifeos", "en");
    example(doc)!.remove();
    expect(doc.body.innerHTML).toBe(before);
    expect(renderToStaticMarkup(<NextIntlClientProvider locale="en" messages={messagesOf("en")}><ProductExample project={projects.find(({ slug }) => slug === "gravita")!} /></NextIntlClientProvider>)).toBe("");
  });
});
