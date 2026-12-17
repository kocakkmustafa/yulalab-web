import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PrototypeStartPage, { metadata } from "@/app/[locale]/prototype/start/page";
import { copyFor } from "@/components/prototype/copy";
import { GATES } from "@/components/prototype/gates";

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
  renderToStaticMarkup(await PrototypeStartPage({ params: Promise.resolve({ locale }) }));

beforeEach(() => setRequestLocale.mockClear());
afterEach(() => vi.unstubAllEnvs());

describe("prototype start page (WEB-075 slice 8)", () => {
  it("is never indexed and answers 404 while the prototype gate is closed", async () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    vi.stubEnv("UX_PROTOTYPE", "0");
    await expect(render("en")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(setRequestLocale).not.toHaveBeenCalled();
  });

  it("prints one card per gate with its call to action and extra links, in both languages", async () => {
    vi.stubEnv("UX_PROTOTYPE", "1");
    for (const locale of ["en", "tr"]) {
      const html = await render(locale);
      const c = copyFor(locale);
      expect(setRequestLocale).toHaveBeenLastCalledWith(locale);
      expect(html).toContain(c.start.title);
      for (const g of GATES) {
        const copy = c.start.gates[g.id];
        expect(html).toContain(copy.title);
        expect(html).toContain(`${c.start.forWho}: ${copy.who}`);
        expect(html).toContain(`href="${g.href}"`);
        for (const x of g.extra) {
          expect(html).toContain(`href="${x.href}"`);
          expect(html).toContain(c.start[x.key]);
        }
      }
    }
  });
});
