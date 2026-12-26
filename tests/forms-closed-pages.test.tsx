import "./helpers/sender-sendgrid";
import "./helpers/texts-before";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { company } from "@/data/company";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { isProcessLocale } from "@/i18n/process-locale";
import { FORM_PAGES } from "../scripts/ops/cut-over-check.mjs";

/**
 * YL-MOVE1: the site with every form closed, as a visitor sees it in all fourteen languages. No setting is there at all, as on a
 * host where nothing was entered: every place of a form shows our address instead, nothing can be filled in or pressed that
 * leads nowhere, and the routes behind the forms say so without a database.
 */
const root = path.resolve(import.meta.dirname, "..");
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, JSON.parse(readFileSync(path.join(root, `messages/${locale}.json`), "utf8"))]));

vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    setRequestLocale: vi.fn(),
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => createTranslator({ locale, namespace, messages: MESSAGES[locale] }),
  };
});
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
const redirected = vi.hoisted(() => vi.fn((to: string) => { throw new Error(`redirect ${to}`); }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), redirect: redirected }));

type PageModule = { default: (props: { params: Promise<{ locale: string }> }) => Promise<ReactElement> };
const PAGES: Record<string, { load: () => Promise<unknown>; address: string }> = {
  contact: { load: () => import("@/app/[locale]/contact/page"), address: company.contact.email },
  consulting: { load: () => import("@/app/[locale]/consulting/page"), address: company.contact.consultingEmail },
  studio: { load: () => import("@/app/[locale]/studio/page"), address: company.contact.email },
  "delete-account/lifeos": { load: () => import("@/app/[locale]/delete-account/lifeos/page"), address: "support@yulalab.com" },
  "delete-account/motion": { load: () => import("@/app/[locale]/delete-account/motion/page"), address: "support@yulalab.com" },
};
const SHOWN = Object.keys(PAGES).filter((name) => name !== "studio");
const SETTINGS = /^(LEADS|STUDIO|ALTCHA|REQUEST_GATE|MAIL|SENDGRID|DATA_REQUEST|YULA|EVENTS|ATTRIBUTION|NEXT_PUBLIC)_/;

async function render(name: string, locale: Locale): Promise<string> {
  const page = (await PAGES[name].load()) as PageModule;
  const element = await page.default({ params: Promise.resolve({ locale }) });
  return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>{element}</NextIntlClientProvider>);
}
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (SETTINGS.test(name)) vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  redirected.mockClear();
});

it("these are the pages that hold a form while the forms are open", () => {
  expect(Object.keys(PAGES)).toEqual(FORM_PAGES);
});

describe.each(SHOWN)("%s", (name) => {
  it.each(SUPPORTED_LOCALES)("%s: our address to write to, no form and nothing that leads nowhere", async (locale) => {
    const html = await render(name, locale);
    expect(html).toContain(`href="mailto:${PAGES[name].address}`);
    expect(html).not.toMatch(/<(form|input|textarea|select|fieldset)[\s>]/);
    expect(html).not.toMatch(/\sdisabled(=|\s|>)|aria-disabled="true"/);
    // A jump inside the page has its target there.
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html, `#${id}`).toContain(`id="${id}"`);
    // Nobody is sent to the studio page, which is closed too.
    expect(html).not.toMatch(/href="[^"]*\/studio"/);
  });
});

it.each(SHOWN)("%s holds a form as soon as the setting is there, so the check above can see one", async (name) => {
  vi.stubEnv("LEADS_ENABLED", "1");
  expect(await render(name, "en")).toMatch(/<form[\s>]/);
});

describe("the words", () => {
  it.each(SUPPORTED_LOCALES)("%s: the first sentence of /contact and /consulting is the one without a form", async (locale) => {
    const { contact, consulting } = MESSAGES[locale];
    const page = await render("contact", locale);
    expect(page).toContain(escaped(contact.intro));
    expect(page).not.toContain(escaped(contact.introWithForm));
    expect(page.includes(escaped(contact.intakeLanguageNotice))).toBe(!isProcessLocale(locale));
    const work = await render("consulting", locale);
    expect(work).toContain(escaped(consulting.contactBody));
    expect(work).not.toContain(escaped(consulting.contactBodyForm));
    if (locale !== "en") for (const [own, english] of [[contact.intro, MESSAGES.en.contact.intro], [consulting.contactBody, MESSAGES.en.consulting.contactBody]]) expect(own).not.toBe(english);
  });
});

describe("the studio page", () => {
  it.each(SUPPORTED_LOCALES)("%s: leads to the contact page", async (locale) => {
    await expect(render("studio", locale)).rejects.toThrow(`redirect ${locale === "en" ? "" : `/${locale}`}/contact`);
  });
});

describe("the routes behind the forms, without a database", () => {
  it.each([
    ["leads", () => import("@/app/api/leads/route")],
    ["data-request", () => import("@/app/api/data-request/route")],
  ])("/api/%s says that nothing is accepted", async (name, load) => {
    const { POST } = (await load()) as { POST: (request: Request) => Promise<Response> };
    const response = await POST(new Request(`https://yulalab.com/api/${name}`, {
      method: "POST", headers: { "content-type": "application/json", origin: "https://yulalab.com" }, body: JSON.stringify({ email: "ada@example.com" }),
    }));
    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe("not_accepting_submissions");
  });
});

describe("the parental approval page of Motion", () => {
  it.each(SUPPORTED_LOCALES)("%s: is there without any setting of ours, with our address on it", async (locale) => {
    const { GET } = await import("@/app/[locale]/motion/consent/route");
    const response = await GET(new Request("https://yulalab.com/motion/consent"), { params: Promise.resolve({ locale }) });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("support@yulalab.com");
    expect(html).toContain(`<html lang="${locale}"`);
  });
});
