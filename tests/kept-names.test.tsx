import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { KeptNames, nameLang } from "@/components/common/KeptNames";
import { projects } from "@/data/projects";

/** YL-090: in Turkish small capitals "LifeOS" must not become "LİFEOS". The browser side is e2e/kept-names.spec.ts. */
describe("product names keep their own letters", () => {
  it("marks the name and leaves the words and the text as they are", () => {
    const html = renderToStaticMarkup(createElement(KeptNames, null, "LifeOS gizlilik politikası"));
    expect(html).toBe('<span lang="en">LifeOS</span> gizlilik politikası');
    expect(renderToStaticMarkup(createElement(KeptNames, null, "Motion-Datenschutz"))).toBe("Motion-Datenschutz");
  });

  it.each(projects.map((p) => p.name))("knows %s", (name) => {
    expect(nameLang(name)).toBe("en");
    expect(renderToStaticMarkup(createElement(KeptNames, null, name))).toBe(`<span lang="en">${name}</span>`);
  });

  it("a label of names alone is marked as a whole, any other label is not", () => {
    const chip = (...children: string[]) => renderToStaticMarkup(createElement(EyebrowChip, null, ...children));
    expect(chip("LifeOS · Yula Lab")).toMatch(/^<div lang="en"/);
    expect(chip("Motion · ", "Yula Lab")).toMatch(/^<div lang="en"/);
    for (const label of ["Gizlilik", "İletişim", "LifeOS gizlilik"]) expect(chip(label)).not.toContain("lang=");
  });
});
