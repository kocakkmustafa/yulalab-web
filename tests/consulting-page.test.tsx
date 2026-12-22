import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "next-intl";
import ConsultingPage, { generateMetadata } from "@/app/[locale]/consulting/page";
import { company } from "@/data/company";
import en from "../messages/en.json";
import tr from "../messages/tr.json";

const state = vi.hoisted(() => ({ leads: false }));
const setRequestLocale = vi.hoisted(() => vi.fn());
const MESSAGES = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock("next-intl/server", () => ({
  setRequestLocale,
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: (MESSAGES[locale] ?? MESSAGES.en) as never, namespace: namespace as never }),
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/server/lead-surface", () => ({ leadsEnabled: () => state.leads }));
vi.mock("@/components/common/ScrambleText", () => ({ ScrambleText: ({ text }: { text: string }) => <span>{text}</span> }));
vi.mock("@/components/common/SlotLabel", () => ({ SlotLabel: ({ children }: { children: string }) => <span>{children}</span> }));
vi.mock("@/components/contact/LeadForm", () => ({
  LeadForm: ({ intent }: { intent: string }) => <form data-lead-intent={intent} />,
}));

MESSAGES.en = en;
MESSAGES.tr = tr;

const render = async (locale: string) =>
  renderToStaticMarkup(await ConsultingPage({ params: Promise.resolve({ locale }) }));

afterEach(() => {
  state.leads = false;
  setRequestLocale.mockClear();
});

describe("consulting page metadata", () => {
  it("keeps the Turkish root address and prefixes the others", async () => {
    const trMeta = await generateMetadata({ params: Promise.resolve({ locale: "tr" }) });
    const enMeta = await generateMetadata({ params: Promise.resolve({ locale: "en" }) });
    expect(trMeta.alternates?.canonical).toBe("/consulting");
    expect(enMeta.alternates?.canonical).toBe("/en/consulting");
    expect(enMeta.title).toBe(en.consulting.nav);
    expect(enMeta.description).toBe(en.consulting.intro);
  });
});

describe("consulting page body", () => {
  it("pins the request locale and prints every service and process step", async () => {
    const html = await render("en");
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    for (const service of en.consulting.services) expect(html).toContain(service.title);
    for (const step of en.consulting.steps) expect(html).toContain(step);
    expect(html.match(/<article /g)).toHaveLength(en.consulting.services.length);
    expect(html.match(/<li /g)).toHaveLength(en.consulting.steps.length);
  });

  it("links the mail button to the consulting address with the encoded subject", async () => {
    const html = await render("en");
    const subject = encodeURIComponent(en.consulting.subject);
    expect(html).toContain(`href="mailto:${company.contact.consultingEmail}?subject=${subject}"`);
    expect(html).toMatch(/<a data-consulting-email[^>]*href="mailto:/);
    expect(html).toContain(company.contact.consultingEmail);
    expect(html).toContain('href="/projects"');
  });

  it("shows the closed-form text and no lead form while the intake is off", async () => {
    const html = await render("en");
    expect(html).toContain(en.consulting.contactBody);
    expect(html).not.toContain(en.consulting.contactBodyForm);
    expect(html).not.toContain("data-consulting-lead-form");
  });

  it("opens a partnership lead form when the intake is on for a supported language", async () => {
    state.leads = true;
    const html = await render("tr");
    expect(html).toContain(tr.consulting.contactBodyForm);
    expect(html).toContain("data-consulting-lead-form");
    expect(html).toContain('data-lead-intent="partnership"');
  });

  it("opens the form in every other page language too, beside the mail address (YL-066)", async () => {
    state.leads = true;
    const html = await render("de");
    expect(html).toContain("data-consulting-lead-form");
    expect(html).toContain('data-lead-intent="partnership"');
    expect(html).toContain("data-consulting-email");
  });
});
