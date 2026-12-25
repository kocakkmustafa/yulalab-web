// @ts-expect-error The existing jsdom runtime has no installed declarations; keep this Node-only harness without adding a dependency.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { articleNotes } from "@/data/notes";
import { FEED_LOCALES, buildFeed, feedPath, feedResponse, rfc822, xmlEscape } from "@/app/rss/feed";
import { GET as getRoot } from "@/app/rss.xml/route";
import { GET as getLocale, generateStaticParams } from "@/app/rss/[locale]/route";

/** jsdom's XML parser throws on anything that is not well-formed XML. */
function parseXml(xml: string): Document {
  return new JSDOM(xml, { contentType: "text/xml" }).window.document;
}

describe("notes RSS feed", () => {
  it.each(FEED_LOCALES)("%s feed is well-formed RSS 2.0 with one item per article", async (locale) => {
    const doc = parseXml(await buildFeed(locale));
    expect(doc.documentElement.nodeName).toBe("rss");
    expect(doc.documentElement.getAttribute("version")).toBe("2.0");
    const items = [...doc.querySelectorAll("item")];
    expect(items).toHaveLength(articleNotes.length);
    expect(doc.querySelector("channel > language")?.textContent).toBe(locale);
    for (const [index, item] of items.entries()) {
      const note = articleNotes[index];
      expect(item.querySelector("title")?.textContent).toBe(note.title[locale]);
      expect(item.querySelector("description")?.textContent).toBe(note.body[locale]);
      const link = item.querySelector("link")?.textContent ?? "";
      expect(link).toBe(`https://yulalab.com${locale === "tr" ? "/tr" : ""}/notes/${note.slug}`);
      // The name a feed reader knows the note by stays the one of the first version, or every note would come up as new.
      expect(item.querySelector("guid")?.textContent).toBe(`https://yulalab.com${locale === "tr" ? "" : "/en"}/notes/${note.slug}`);
      expect(item.querySelector("guid")?.getAttribute("isPermaLink")).toBe("false");
      expect(item.querySelector("pubDate")?.textContent).toBe(rfc822(note.date));
    }
  });

  it("points the self link at the feed's own address", async () => {
    for (const locale of FEED_LOCALES) {
      const doc = parseXml(await buildFeed(locale));
      const self = doc.getElementsByTagName("atom:link")[0];
      expect(self.getAttribute("href")).toBe(`https://yulalab.com${feedPath(locale)}`);
    }
  });

  it("escapes markup and strips characters XML forbids", () => {
    expect(xmlEscape(`a & b < c > "d" 'e'\u0000\u000B`)).toBe("a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;");
    expect(parseXml(`<a>${xmlEscape("x & <y>")}</a>`).documentElement.textContent).toBe("x & <y>");
  });

  it("formats dates as RFC 822 at a fixed hour", () => {
    expect(rfc822("2026-11-11")).toBe("Wed, 11 Nov 2026 12:00:00 GMT");
  });

  it("serves the root and English routes as RSS", async () => {
    const root = await getRoot();
    expect(root.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    expect(parseXml(await root.text()).querySelector("language")?.textContent).toBe("tr");

    expect(generateStaticParams()).toEqual([{ locale: "en.xml" }]);
    const en = await getLocale(new Request("https://yulalab.com/rss/en.xml"), { params: Promise.resolve({ locale: "en.xml" }) });
    expect(en.status).toBe(200);
    expect(parseXml(await en.text()).querySelector("language")?.textContent).toBe("en");

    for (const bad of ["tr.xml", "de.xml", "en", "en.json"]) {
      const response = await getLocale(new Request(`https://yulalab.com/rss/${bad}`), { params: Promise.resolve({ locale: bad }) });
      expect(response.status, bad).toBe(404);
    }
    expect(feedResponse("x").headers.get("cache-control")).toContain("s-maxage");
  });
});
