import "./helpers/sender-sendgrid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import fs from "node:fs";
import path from "node:path";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { pickMessages, SEGMENT_MESSAGE_PATHS } from "@/i18n/client-namespaces";
import LifeosAccountDeletionPage from "@/app/[locale]/delete-account/lifeos/page";
import MotionAccountDeletionPage from "@/app/[locale]/delete-account/motion/page";
import { POST } from "@/app/api/data-request/route";

// WEB-061: with the lead/form flag closed the delete-account pages behave as before (mailto only)
// and the route answers 503 with the public address; with it open the form appears next to the
// mailto link, which never goes away. The flag is never switched on outside a test process.
// This file is DB-free: the closed route answers before it touches any pool.

vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn() }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

const PAGES = {
  lifeos: { page: LifeosAccountDeletionPage, mailto: "mailto:support@yulalab.com?subject=LifeOS%20account%20deletion" },
  motion: { page: MotionAccountDeletionPage, mailto: "mailto:support@yulalab.com?subject=Motion%20account%20deletion" },
} as const;

const render = async (
  page: (props: { params: Promise<{ locale: string }> }) => Promise<React.ReactElement>,
  locale: string,
) => {
  const element = await page({ params: Promise.resolve({ locale }) });
  // The messages the section's layout hands the client provider: its own part of the real catalogue.
  const catalogue = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Record<string, unknown>;
  return renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={pickMessages(catalogue, SEGMENT_MESSAGE_PATHS["delete-account"])}>{element}</NextIntlClientProvider>);
};

beforeEach(() => {
  vi.stubEnv("LEADS_ENABLED", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(Object.entries(PAGES))("%s delete-account page", (product, { page, mailto }) => {
  it.each(SUPPORTED_LOCALES)("flag closed (%s): mailto link, no form", async (locale) => {
    const html = await render(page, locale);
    expect(html).toContain(`href="${mailto}"`);
    expect(html).not.toContain("data-account-deletion-request");
    expect(html).not.toContain("<form");
  });

  it.each(SUPPORTED_LOCALES)("flag open (%s): form for this product next to the unchanged mailto link", async (locale) => {
    vi.stubEnv("LEADS_ENABLED", "1");
    const html = await render(page, locale);
    expect(html).toContain(`href="${mailto}"`);
    expect(html).toContain(`data-account-deletion-request="true" data-product="${product}"`);
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(html.includes("data-account-deletion-lang-notice")).toBe(locale !== "tr" && locale !== "en");
    const { accountDeletion } = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as { accountDeletion: { intro: string } };
    const intro = accountDeletion.intro.replace("{product}", product === "motion" ? "Motion" : "LifeOS");
    expect(html).toContain(renderToStaticMarkup(<>{intro}</>));
    // With the real messages the form never prints a bare key name.
    expect(html).not.toContain("accountDeletion.");
  });

  it("any value other than 1 keeps it closed", async () => {
    for (const value of ["0", "true", "yes", " 1"]) {
      vi.stubEnv("LEADS_ENABLED", value);
      expect(await render(page, "en")).not.toContain("data-account-deletion-request");
    }
  });
});

describe("Ostinato", () => {
  it("has no delete-account page of its own: the Motion page lists it and carries the Motion request", async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    const html = await render(MotionAccountDeletionPage, "en");
    expect(html).toContain("Ostinato");
    expect(html).toContain('data-product="motion"');
    expect(html).not.toContain('data-product="ostinato"');
  });
});

describe("the route while the flag is closed", () => {
  it("answers 503 not_accepting_submissions with the public address and stores nothing", async () => {
    const response = await POST(
      new Request("https://yulalab.com/api/data-request", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://yulalab.com", "x-nf-client-connection-ip": "203.0.113.61" },
        body: JSON.stringify({ email: "ada@example.com", requestType: "delete", locale: "en" }),
      }),
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "not_accepting_submissions", contact: "support@yulalab.com" });
  });
});
