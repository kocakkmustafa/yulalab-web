import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "next-intl";
import { Scene5Lab } from "@/components/landing/Scene5Lab";
import { LAB_FIELDS } from "@/components/landing/scene5-lab";
import { notes } from "@/data/notes";
import en from "../messages/en.json";
import tr from "../messages/tr.json";

const MESSAGES = { en, tr } as const;
const render = (locale: "en" | "tr" | "de") => {
  const t = createTranslator({
    locale,
    messages: (MESSAGES[locale as "en" | "tr"] ?? en) as never,
    namespace: "home" as never,
  });
  return renderToStaticMarkup(<Scene5Lab t={t as never} locale={locale} />);
};
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const changelog = notes.filter((n) => n.kind === "changelog");

describe("Scene5Lab", () => {
  it("has changelog notes to show", () => {
    expect(changelog.length).toBeGreaterThan(0);
  });

  it("starts with the accepted design record, with four written fields and the empty hypothesis", () => {
    const html = render("en");
    expect(html).toContain('data-scene5-entry="adr-003"');
    expect(html).toContain('data-scene5-status="accepted"');
    expect(html).toContain('href="/en/transparency#adr-003"');
    const decision = html.split('data-scene5-kind="decision"')[1].split('data-scene5-kind="note"')[0];
    for (const f of ["question", "did", "learned", "next"]) {
      expect(decision).toContain(escaped(en.home.scene5.decision[f as "question"]));
    }
    expect(decision.match(/data-scene5-empty="true"/g)).toHaveLength(1);
    expect(decision).toContain(`data-scene5-field="hypothesis"`);
  });

  it("prints every field label of the template in reading order for each entry", () => {
    const html = render("en");
    const entries = 1 + changelog.length;
    expect(html.match(/data-scene5-field=/g)).toHaveLength(entries * LAB_FIELDS.length);
    expect(html.indexOf('data-scene5-field="question"')).toBeLessThan(html.indexOf('data-scene5-field="hypothesis"'));
    expect(html.indexOf('data-scene5-field="learned"')).toBeLessThan(html.indexOf('data-scene5-field="next"'));
  });

  it("shows one entry per changelog note, linked to its card on the notes page", () => {
    const html = render("en");
    expect(html.match(/data-scene5-kind="note"/g)).toHaveLength(changelog.length);
    for (const note of changelog) {
      expect(html).toContain(`data-scene5-entry="${note.slug}"`);
      expect(html).toContain(`data-scene5-note-link="${note.slug}"`);
      expect(html).toContain(`href="/en/notes#${note.slug}"`);
      expect(html).toContain(`dateTime="${note.date}"`);
    }
  });

  it("uses the Turkish prefix-free addresses and Turkish note text on the Turkish page", () => {
    const html = render("tr");
    const note = changelog[0];
    expect(html).toContain('href="/notes"');
    expect(html).toContain(`href="/notes#${note.slug}"`);
    expect(html).toContain('href="/transparency#adr-003"');
    expect(html).toContain(escaped(note.title.tr));
  });

  it("marks record text as English on a page in another language", () => {
    const html = render("de");
    expect(html).toContain('lang="en"');
    expect(html).toContain(escaped(changelog[0].title.en));
    expect(html).toContain(`<a href="/de/notes#${changelog[0].slug}" lang="en" data-scene5-note-link=`);
  });

  it("puts a note body into the \"what we did\" field and nowhere else", () => {
    const note = changelog[0];
    const entry = render("en").split(`data-scene5-entry="${note.slug}"`)[1].split("</li>")[0];
    const field = (name: string) =>
      entry.split(`data-scene5-field="${name}"`)[1].split("data-scene5-field=")[0];
    expect(field("did")).toContain(escaped(note.body.en));
    expect(field("learned")).not.toContain(escaped(note.body.en));
    expect(field("learned")).toContain('data-scene5-empty="true"');
  });

  it("links to every note and carries the closing remark", () => {
    const html = render("en");
    expect(html).toContain('data-scene5-all-notes="true"');
    expect(html).toContain(escaped(en.home.scene5.note));
  });
});
