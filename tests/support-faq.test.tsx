// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import type { AnchorHTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import SupportPage from "@/app/[locale]/support/page";
import { company } from "@/data/company";
import { helpAnchor, supportHref, supportProductFaq } from "@/data/support-faq";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { accountName } from "@/lib/legal-text";
import { localized, text } from "@/lib/localized";
import en from "../messages/en.json";

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));
vi.mock("next/link", () => ({
  default: ({ prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...props} />,
}));
vi.mock("@/i18n/navigation", () => ({
  Link: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}));

afterEach(cleanup);

/**
 * WEB-038: /support carries a first-reply TARGET (never a commitment), product questions, and exactly one support
 * address. YL-028: every question has a public link of its own, the address can be copied, and the answers are the
 * proven ones of docs/operations/help-questions.md.
 */
async function pageIn(locale: Locale) {
  const page = await SupportPage({ params: Promise.resolve({ locale }) });
  return (
    // The page reads the locale only; its copy comes from text()/localized(), not from the messages catalog.
    <NextIntlClientProvider locale={locale} messages={en} timeZone="Europe/Istanbul">
      {page}
    </NextIntlClientProvider>
  );
}
const show = async (locale: Locale) => render(await pageIn(locale));

/** The public anchors. A link someone saved must keep working: a line may be added, none may be renamed or removed. */
const GENERAL = ["motion-apps", "cancel", "delete-account", "refund", "data", "bug", "several-devices", "platforms"];
const ANCHORS: Record<string, string[]> = {
  lifeos: ["account", "devices", "health-data", "new-phone", "cancel", "restore", "delete-account"],
  braavolabs: ["platforms", "models", "paused", "failed-step", "data", "cancel", "restore", "delete-account"],
  ostinato: [
    "courses", "download", "teacher", "membership", "restore", "cancel", "audio", "not-heard", "camera", "tuner",
    "languages", "progress", "sign-in", "delete-account", "crash-reports",
  ],
};
const ALL_ANCHORS = [
  ...GENERAL.map((id) => helpAnchor("general", id)),
  ...Object.entries(ANCHORS).flatMap(([slug, ids]) => ids.map((id) => helpAnchor(slug, id))),
];

describe.each(SUPPORTED_LOCALES)("%s /support (WEB-038)", (locale) => {
  it("shows the first-reply target, links to the privacy policy for personal data requests, and promises nothing", async () => {
    const { container } = await show(locale);
    const target = container.querySelector<HTMLElement>('[data-testid="support-response-target"]');
    expect(target, "target line").not.toBeNull();
    expect(target!.textContent).toMatch(/3/);
    const link = target!.querySelector<HTMLAnchorElement>('a[data-testid="support-response-privacy"]');
    expect(link?.getAttribute("href")).toBe("/privacy");
    // No second time limit is written for personal data requests: only the single target number appears.
    expect(target!.textContent!.match(/\d+/g)).toEqual(["3"]);
  });

  it("shows every question and answer of the three products in this language", async () => {
    const { container } = await show(locale);
    const root = container.querySelector<HTMLElement>('[data-testid="support-product-faq"]')!;
    expect([...root.querySelectorAll("section[data-product]")].map((s) => s.id)).toEqual(["lifeos", "braavolabs", "ostinato"]);
    for (const { slug, items } of supportProductFaq()) {
      const details = [...root.querySelectorAll(`section[id="${slug}"] details`)];
      expect(details.map((d) => d.id), slug).toEqual(ANCHORS[slug].map((id) => helpAnchor(slug, id)));
      expect(details.map((d) => d.querySelector("summary span")?.textContent), slug).toEqual(items.map((i) => localized(i.question, locale)));
      items.forEach((item, n) => {
        expect(details[n].textContent, item.id).toContain(localized(item.answer, locale));
        for (const link of item.links ?? []) {
          expect(details[n].querySelector(`a[href="${link.href}"]`)?.textContent, item.id).toBe(localized(link.label, locale));
        }
        if (locale !== "en") {
          expect(localized(item.question, locale), `${item.id}: falls back to English`).not.toBe(item.question.en);
          expect(localized(item.answer, locale), `${item.id}: falls back to English`).not.toBe(item.answer.en);
        }
      });
    }
  });

  it("gives every question a link of its own with its own spoken name, and every product a link to its section", async () => {
    const { container } = await show(locale);
    const details = [...container.querySelectorAll("details")];
    expect(details.map((d) => d.id)).toEqual(ALL_ANCHORS);
    const names = details.map((d) => {
      const link = d.querySelector(`a[href="#${d.id}"]`)!;
      const name = link.getAttribute("aria-label")!;
      expect(name.startsWith(link.textContent!), "the visible words are part of the spoken name").toBe(true);
      return name;
    });
    expect(new Set(names).size).toBe(ALL_ANCHORS.length);
    const nav = container.querySelector('[data-testid="support-product-nav"]')!;
    expect([...nav.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["#lifeos", "#braavolabs", "#ostinato"]);
  });

  it("the answer about deleting an account leads to the page of every account it names (YL-090)", async () => {
    const { container } = await show(locale);
    const answer = container.querySelector('[id="general-delete-account"]')!;
    for (const [name, href, tr, en] of [
      ["Motion", "/delete-account/motion", "Motion hesap ve veri silme", "Motion account and data deletion"],
      ["LifeOS", "/delete-account/lifeos", "LifeOS hesap ve veri silme", "LifeOS account and data deletion"],
      ["Braavolabs", "https://www.braavolabs.com/legal/account-deletion", "Braavolabs hesabını silme", "Delete your Braavolabs account"],
    ]) {
      const label = text(locale, tr, en);
      if (locale !== "en") expect(label, `${name}: falls back to English`).not.toBe(en);
      expect(answer.querySelector(`a[href="${href}"]`)?.textContent, href).toBe(name === "Motion" ? accountName(locale, label) : label);
    }
  });

  it("uses a single support address and no other email address", async () => {
    const { container } = await show(locale);
    const addresses = new Set(container.innerHTML.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) ?? []);
    expect([...addresses]).toEqual([company.contact.email]);
    expect(container.querySelectorAll('a[href^="mailto:"]').length, "the address opens a draft in two places").toBe(2);
  });
});

describe("support product questions", () => {
  it("sends only a product that has questions to a section of its own", () => {
    expect(supportProductFaq().map((p) => supportHref(p.slug, "/support"))).toEqual(["/support#lifeos", "/support#braavolabs", "/support#ostinato"]);
    expect(supportHref("choreia", "/support")).toBe("/support");
    expect(supportHref("lifeos", "https://example.com/help")).toBe("https://example.com/help");
  });

  it("has one proof row for every question in docs/operations/help-questions.md, and none for a question that is gone", () => {
    const doc = readFileSync("docs/operations/help-questions.md", "utf8");
    const rows = [...doc.matchAll(/^\| `([a-z-]+)` \| [^|]+ \| [^|]{10,} \|$/gm)].map((m) => m[1]);
    expect(rows.sort()).toEqual(supportProductFaq().flatMap((p) => p.items.map((i) => helpAnchor(p.slug, i.id))).sort());
  });

  it("leaves out the release-bound Braavolabs question and the products in research", () => {
    const braavolabs = supportProductFaq().find((p) => p.slug === "braavolabs")!;
    expect(braavolabs.items.some((i) => /What is new in Braavolabs/i.test(i.question.en))).toBe(false);
    expect(supportProductFaq().some((p) => ["jablab", "gravita", "lissom", "choreia"].includes(p.slug))).toBe(false);
  });

  it("answers make no price or legal commitment", () => {
    // Amounts, price words, refunds, trials, warranties, service levels and numbers of days: in no answer.
    const promise = /[$€₺£]|\b(USD|TRY|EUR)\b|price|pricing|fiyat|refund|iade|trial|deneme|warranty|guarantee|garanti|SLA\b|\d+[ -]?(day|hour|week|month|gün|saat|hafta|ay)/i;
    // Subscriptions and "free" only in an entry that says it speaks about them (`membership`).
    const paid = /subscription|abonelik|ücret/i;
    for (const product of supportProductFaq()) {
      for (const item of product.items) {
        for (const words of [`${item.question.en} ${item.answer.en}`, `${item.question.tr} ${item.answer.tr}`]) {
          expect(words, `${product.slug}: ${item.id}`).not.toMatch(promise);
          if (!item.membership) expect(words, `${product.slug}: ${item.id}`).not.toMatch(paid);
        }
      }
    }
  });

  it("the target sentence is a target in both source languages, not a promise", async () => {
    for (const locale of ["tr", "en"] as const) {
      const { container, unmount } = await show(locale);
      const text = container.querySelector('[data-testid="support-response-target"]')!.textContent!;
      if (locale === "en") {
        expect(text).toContain("target");
        expect(text).toMatch(/not a commitment or a service level agreement/);
        expect(text).not.toMatch(/guarantee|within 3|always/i);
      } else {
        expect(text).toContain("hedef");
        expect(text).toMatch(/taahhüt ya da hizmet seviyesi sözü değildir/);
        expect(text).not.toMatch(/garanti|içinde yanıtlarız/i);
      }
      unmount();
    }
  });

  it("keeps the general FAQ beside the product questions", async () => {
    const { container } = await show("en");
    const general = within(container).getByText("What applies to all Motion apps (Choreia · Lissom · Gravita · JabLab · Ostinato)?");
    expect(general).toBeTruthy();
    expect(container.querySelectorAll("details").length).toBe(ALL_ANCHORS.length);
  });

  // YL-090: it stands first, so it cannot ask whether "this" is "also" true: nothing stands before it.
  const FIRST: Record<Locale, string> = {
    tr: "Bütün Motion uygulamaları (*) için neler geçerli?",
    en: "What applies to all Motion apps (*)?",
    "es-419": "¿Qué se aplica a todas las aplicaciones Motion (*)?",
    "pt-BR": "O que vale para todos os aplicativos Motion (*)?",
    de: "Was gilt für alle Motion-Apps (*)?",
    fr: "Qu’est-ce qui s’applique à toutes les applications Motion (*) ?",
    ja: "すべてのMotionアプリ（*）に共通することは何ですか？",
    ar: "ما الذي ينطبق على جميع تطبيقات Motion \u2066(*)\u2069؟",
    it: "Che cosa vale per tutte le app Motion (*)?",
    ko: "모든 Motion 앱에 공통으로 적용되는 내용은 무엇인가요 (*)?",
    id: "Apa yang berlaku untuk semua aplikasi Motion (*)?",
    pl: "Co dotyczy wszystkich aplikacji Motion (*)?",
    hi: "सभी Motion ऐप (*) पर क्या लागू होता है?",
    "zh-Hans": "所有 Motion 应用（*）有哪些共同点？",
  };
  it.each(SUPPORTED_LOCALES)("%s: the first question can be understood without one before it", async (locale) => {
    const { container } = await show(locale);
    const question = container.querySelector("details summary")!.textContent!;
    expect(question).toContain(FIRST[locale].replace("*", "Choreia · Lissom · Gravita · JabLab · Ostinato"));
  });
});

describe("linked question and copyable address (YL-028)", () => {
  const clipboard = (writeText: (value: string) => Promise<void>) =>
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const status = () => within(screen.getByTestId("support-copy")).getByRole("status");

  afterEach(() => {
    window.location.hash = "";
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("opens the question the link points at, on arrival and when the link changes", async () => {
    window.location.hash = "#ostinato-audio";
    const { container } = await show("en");
    const isOpen = (id: string) => container.querySelector<HTMLDetailsElement>(`[id="${id}"]`)!.open;
    expect(isOpen("ostinato-audio")).toBe(true);
    expect(isOpen("lifeos-account")).toBe(false);
    window.location.hash = "#lifeos-account";
    fireEvent(window, new Event("hashchange"));
    expect(isOpen("lifeos-account")).toBe(true);
  });

  it.each([["#ostinato", "ostinato"], ["#ostinato-audio", "ostinato-audio"]])("moves the focus to the target of %s on arrival", async (hash, id) => {
    window.location.hash = hash;
    const { container } = await show("en");
    const target = container.querySelector(`[id="${id}"]`)!;
    expect(document.activeElement).toBe(target.querySelector(":scope > summary") ?? target);
  });

  it("without a linked question the focus stays where it was", async () => {
    await show("en");
    expect(document.activeElement).toBe(document.body);
  });

  it("a product link moves the focus to that product, a click for a new tab does not", async () => {
    const { container } = await show("en");
    const link = within(screen.getByTestId("support-product-nav")).getByText("Ostinato");
    fireEvent.click(link, { metaKey: true });
    expect(document.activeElement).toBe(document.body);
    const target = container.querySelector('[id="ostinato"]')!;
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    fireEvent.click(link);
    expect(document.activeElement).toBe(target);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  });

  it("copies the address and says so in words", async () => {
    const written: string[] = [];
    clipboard(async (value) => void written.push(value));
    await show("en");
    expect(status().textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    await waitFor(() => expect(status().textContent).toBe("Address copied."));
    expect(written).toEqual([company.contact.email]);
  });

  it("says so when the browser refuses, and selects the address", async () => {
    clipboard(() => Promise.reject(new Error("refused")));
    await show("en");
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    await waitFor(() => expect(status().textContent).toMatch(/could not be copied/));
    expect(window.getSelection()!.toString()).toBe(company.contact.email);
  });

  it("announces a second press again when the browser has no clipboard", async () => {
    await show("en");
    const said: string[] = [];
    const watch = new MutationObserver(() => said.push(status().textContent!));
    watch.observe(status(), { childList: true, characterData: true, subtree: true });
    const button = screen.getByRole("button", { name: "Copy address" });
    fireEvent.click(button);
    await waitFor(() => expect(said.length).toBe(1));
    fireEvent.click(button);
    await waitFor(() => expect(said.length).toBe(3));
    watch.disconnect();
    expect(said[0]).toMatch(/could not be copied/);
    expect(said[1]).toBe("");
    expect(said[2]).toBe(said[0]);
  });

  it("without a script the address stands as text and there is no dead button", async () => {
    const html = renderToStaticMarkup(await pageIn("en"));
    const block = html.slice(html.indexOf('data-testid="support-copy"'), html.indexOf('data-testid="support-product-nav"'));
    expect(block).toContain(company.contact.email);
    expect(html).not.toContain("<button");
  });
});
