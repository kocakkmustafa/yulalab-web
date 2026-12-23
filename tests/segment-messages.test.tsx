// YL-041: a section's layout gives its client components their texts, in the page's language, and nothing else.
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { useLocale, useMessages } from "next-intl";
import { describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ locales: [] as string[] }));
vi.mock("next-intl/server", () => ({
  setRequestLocale: (locale: string) => asked.locales.push(locale),
  getMessages: async ({ locale }: { locale: string }) => JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

import { SegmentMessages } from "@/components/layout/SegmentMessages";
import { SEGMENT_MESSAGE_PATHS, pickMessages, type MessageSegment } from "@/i18n/client-namespaces";

const Probe = () => <pre>{JSON.stringify({ locale: useLocale(), messages: useMessages() })}</pre>;
const render = async (segment: MessageSegment, locale: string) => {
  const html = renderToStaticMarkup(await SegmentMessages({ segment, params: Promise.resolve({ locale }), children: <Probe /> }));
  const text = html.replace(/^<pre>|<\/pre>$/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return JSON.parse(text) as { locale: string; messages: unknown };
};

describe("SegmentMessages", () => {
  it.each(Object.keys(SEGMENT_MESSAGE_PATHS) as MessageSegment[])("%s: the page's language and exactly the section's texts", async (segment) => {
    asked.locales.length = 0;
    const seen = await render(segment, "de");
    expect(seen.locale).toBe("de");
    expect(seen.messages).toEqual(pickMessages(JSON.parse(readFileSync("messages/de.json", "utf8")), SEGMENT_MESSAGE_PATHS[segment]));
    expect(asked.locales).toEqual(["de"]); // without it the section would no longer be built ahead
  });

  it("an unknown language is the not-found page, as in the root layout", async () => {
    await expect(render("contact", "zz")).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
