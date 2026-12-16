import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PrototypeContactPage, { metadata } from "@/app/[locale]/prototype/contact/page";
import { copyFor } from "@/components/prototype/copy";
import { buildUniverse, summarize } from "@/components/prototype/universe";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";

const setRequestLocale = vi.hoisted(() => vi.fn());
vi.mock("next-intl/server", () => ({ setRequestLocale }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/components/common/GlassSheen", () => ({ GlassSheen: () => null }));

const render = async (locale: string) =>
  renderToStaticMarkup(await PrototypeContactPage({ params: Promise.resolve({ locale }) }));

beforeEach(() => setRequestLocale.mockClear());
afterEach(() => vi.unstubAllEnvs());

describe("prototype contact page", () => {
  it("is never indexed", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("answers 404 while the prototype gate is closed", async () => {
    vi.stubEnv("UX_PROTOTYPE", "0");
    await expect(render("en")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(setRequestLocale).not.toHaveBeenCalled();
  });

  it("prints the five audience blocks with their mail and page links", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    const html = await render("en");
    const p = copyFor("en").contact;
    expect(setRequestLocale).toHaveBeenCalledExactlyOnceWith("en");
    for (const id of ["p-users", "p-business", "p-partners", "p-investors", "p-builders"]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain(p.users.title);
    expect(html).toContain(p.builders.title);
    expect(html).toContain(`href="mailto:${company.contact.consultingEmail}"`);
    expect(html.split(`href="mailto:${company.contact.email}"`).length - 1).toBe(3);
    expect(html).toContain('href="/consulting"');
    expect(html).toContain('href="/prototype/projects"');
    expect(html).toContain('href="/transparency"');
    expect(html.split('href="/consulting#consulting-contact"').length - 1).toBe(2);
  });

  it("keeps the partner sentence in Turkish on both blocks that carry it", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    const html = await render("en");
    expect(html.match(/data-partner-sentence/g)?.length).toBe(2);
    expect(html.match(/data-partner-sentence="[^"]*" lang="tr"/g)?.length).toBe(2);
    expect(html).toContain(copyFor("en").contact.partnerSentence);
  });

  it("states how many products are live, in beta and coming soon", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    const summary = summarize(buildUniverse(publicRegistry, projects, "en"));
    const c = copyFor("en");
    const html = await render("en");
    expect(summary.live + summary.beta + summary.soon).toBeGreaterThan(0);
    expect(html).toContain(`${c.badge.live} ${summary.live} · ${c.badge.beta} ${summary.beta} · ${c.badge.soon} ${summary.soon}`);
  });

  it("writes the publisher identity", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    const html = await render("tr");
    expect(html).toContain(company.publisher.controller);
    expect(html).toContain(company.publisher.country);
  });
});
