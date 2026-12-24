import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextIntlClientProvider } from "next-intl";
import { renderToString } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { AccountDeletionRequestForm } from "@/components/legal/AccountDeletionRequestForm";
import { LOCALE_LABELS } from "@/i18n/locales";
import { listTurkishPages, plainPrerender, writeReadyFiles } from "../scripts/cloudflare-static-config.mjs";
import { listTurkishAddresses, NAMES, TURKISH_GROUPS, turkishAddresses, writeTurkishAddresses } from "../scripts/cloudflare-turkish-address.mjs";
import { DELETION_FORMS, READY_DIR, TURKISH_STATIC_PAGES, turkishPageProblems } from "../scripts/cloudflare-turkish-pages.mjs";
import { buildTurkish, turkishPage } from "../scripts/ops/cut-over-rehearse.mjs";
import messages from "../messages/tr.json";
import { goodTurkishPage, writeTurkishPage, writeTurkishPages } from "./helpers/turkish-pages";

// The two /delete-account pages in a build with the forms open (LEADS_ENABLED=1): both lists of Turkish files take them
// with exactly their own empty form, which here is the real component as the server renders it.

const LIFEOS = "/delete-account/lifeos";
const MOTION = "/delete-account/motion";
const form = (product: "lifeos" | "motion") => renderToString(
  <NextIntlClientProvider locale="tr" timeZone="Europe/Istanbul" messages={messages}>
    <AccountDeletionRequestForm product={product} locale="tr" />
  </NextIntlClientProvider>,
);
const withForm = (url: string, html: string) => goodTurkishPage(url).replace("</main>", () => `${html}</main>`);
const lifeos = withForm(LIFEOS, form("lifeos"));
const open = { formsOpen: true };

const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "yl039-forms-"));
  made.push(dir);
  return dir;
};
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function build() {
  const app = writeTurkishPages(temp());
  writeTurkishPage(app, LIFEOS, lifeos);
  writeTurkishPage(app, MOTION, withForm(MOTION, form("motion")));
  const urls = [...new Set([...Object.keys(TURKISH_STATIC_PAGES), ...turkishAddresses(Object.keys(TURKISH_GROUPS))])];
  return { app, pages: Object.keys(NAMES).flatMap((l) => urls.map((url) => ({ url: `/${l}${url}` }))) };
}
const htmlFiles = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".html"));

describe("the deletion pages while the forms are open", () => {
  it("accepts the real form of each product on its own page", () => {
    expect(lifeos).toMatch(/<form /);
    expect(turkishPageProblems(lifeos, LIFEOS, open)).toEqual([]);
    expect(turkishPageProblems(withForm(MOTION, form("motion")), MOTION, open)).toEqual([]);
    // The heading of the form may stand in a box of its own (LinkedHeading.tsx, new look of the content pages).
    expect(turkishPageProblems(lifeos.replace(/<h3 [\s\S]*?<\/h3>/, (h3) => `<div data-linked-heading="">${h3}</div>`), LIFEOS, open)).toEqual([]);
    expect(Object.keys(DELETION_FORMS)).toEqual(Object.keys(TURKISH_STATIC_PAGES).filter((url) => url.startsWith("/delete-account/")));
  });

  it("still refuses it while the forms are closed, which is the default", () => {
    expect(turkishPageProblems(lifeos, LIFEOS)).toEqual([`${LIFEOS}: holds a form`]);
    expect(turkishPageProblems(goodTurkishPage(LIFEOS), LIFEOS)).toEqual([]);
  });

  it("refuses it on every other page, also with the forms open", () => {
    for (const url of Object.keys(TURKISH_STATIC_PAGES).filter((u) => !(u in DELETION_FORMS))) {
      expect(turkishPageProblems(withForm(url, form("lifeos")), url, open)).toEqual([`${url}: holds a form`]);
      expect(turkishPageProblems(goodTurkishPage(url), url, open)).toEqual([]);
    }
  });

  const inForm = (html: string) => lifeos.replace("</form>", () => `${html}</form>`);
  const notItsOwn = /it does not hold exactly its own empty deletion form/;
  const holds = /holds a form/;
  it.each<[string, string, RegExp]>([
    ["no form at all", goodTurkishPage(LIFEOS), notItsOwn],
    ["the form of the other product", withForm(LIFEOS, form("motion")), notItsOwn],
    ["a form outside its box", withForm(LIFEOS, /<form [\s\S]*<\/form>/.exec(form("lifeos"))![0]), notItsOwn],
    ["the form twice", withForm(LIFEOS, form("lifeos") + form("lifeos")), holds],
    ["a value in the field", lifeos.replace('name="email"', 'name="email" value="x"'), notItsOwn],
    ["a value without quotes", lifeos.replace('name="email"', 'name="email" value=x'), notItsOwn],
    ["a value where another attribute was", lifeos.replace('dir="ltr" class="mt-2', 'value="ltr" class="mt-2'), notItsOwn],
    ["a form with a target", lifeos.replace("<form ", '<form action="/x" '), notItsOwn],
    ["a form that sends by GET", lifeos.replace('method="post"', 'method="get"'), notItsOwn],
    ["a second field", inForm('<input name="phone">'), notItsOwn],
    ["a hidden field", inForm('<input type="hidden" name="id">'), notItsOwn],
    ["the same field twice", inForm(/<input [^>]*>/.exec(lifeos)![0]), notItsOwn],
    ["a text area", inForm("<textarea></textarea>"), holds],
    ["a choice", inForm("<select></select>"), holds],
    ["a frame", inForm("<iframe></iframe>"), holds],
    ["a button with a target", inForm('<button formAction="/x">x</button>'), holds],
    ["another form after it", lifeos.replace("</main>", "<form></form></main>"), holds],
    ["another form before it", lifeos.replace("<h1>", "<form></form><h1>"), notItsOwn],
    ["a field beside it", lifeos.replace("<h1>", "<input><h1>"), holds],
    ["a second one outside the main text", lifeos.replace("<footer>", () => `<footer>${form("lifeos")}`), holds],
    ["the form outside the main text", goodTurkishPage(LIFEOS).replace("<footer>", () => `<footer>${form("lifeos")}`), notItsOwn],
    ["somebody's address in the form", inForm("<p>ayse@example.com</p>"), /e-mail address outside/],
    ["a token in the form", inForm('<a href="/x?token=1">x</a>'), /verification address or a token/],
  ])("refuses %s", (_name, html, problem) => {
    expect(html).not.toBe(lifeos);
    expect(turkishPageProblems(html, LIFEOS, open).join("\n")).toMatch(problem);
  });

  it("both lists take the build with the forms open and stop it with the forms closed", () => {
    const { app, pages } = build();
    const options = { pages, isPlain: plainPrerender };
    expect(() => listTurkishPages(app)).toThrow(/lifeos: holds a form\n.*motion: holds a form$/);
    expect(() => listTurkishAddresses(app, options)).toThrow(/lifeos: holds a form\n.*motion: holds a form$/);

    const out = temp();
    const ready = listTurkishPages(app, open).pages;
    writeReadyFiles(app, out, ready, pages, LOCALE_LABELS);
    writeTurkishAddresses(app, out, listTurkishAddresses(app, { ...options, ...open }));
    // The page the server would send, form included, plus the block with the languages; and a form in no other file.
    for (const file of [`${LIFEOS.slice(1)}.html`, `${READY_DIR}${LIFEOS}.html`]) {
      expect(readFileSync(path.join(out, file), "utf8").replace(/<nav [\s\S]*?<\/nav>/, "")).toBe(lifeos);
    }
    expect(htmlFiles(out).filter((f) => /<form\b/.test(readFileSync(path.join(out, f), "utf8"))).sort())
      .toEqual([LIFEOS, MOTION].flatMap((url) => [`${READY_DIR}${url}.html`, `${url.slice(1)}.html`]).sort());
  });

  it("with the forms open, both lists stop a build whose pages were made without them", () => {
    const app = writeTurkishPages(temp());
    expect(() => listTurkishPages(app, open)).toThrow(/lifeos: the forms are open and it does not hold[^\n]*\n.*motion: the forms are open/);
    expect(() => listTurkishAddresses(app, { pages: build().pages, isPlain: plainPrerender, ...open })).toThrow(/lifeos: the forms are open/);
  });
});

// scripts/ops/cut-over-rehearse.mjs makes its candidate with the forms open. It must stop where the real build stops.
describe("the rehearsal of the cut-over makes these files as the real build does", () => {
  it("open: the form is in both files of the deletion pages; closed: in none", () => {
    for (const formsOpen of [true, false]) {
      const out = temp();
      const built = buildTurkish(out, formsOpen);
      const withForms = htmlFiles(out).filter((f) => /<form\b/.test(readFileSync(path.join(out, f), "utf8"))).sort();
      expect(withForms).toEqual(formsOpen ? [LIFEOS, MOTION].flatMap((url) => [`${READY_DIR}${url}.html`, `${url.slice(1)}.html`]).sort() : []);
      expect(built.map((p) => p.url).sort()).toEqual([...new Set([...Object.keys(TURKISH_STATIC_PAGES), ...turkishAddresses()])].sort());
    }
  });

  it("stops at a page the real build refuses, also at the two that stopped it before", () => {
    expect(() => buildTurkish(temp(), false, (url) => turkishPage(url, true))).toThrow(/lifeos: holds a form\n.*motion: holds a form$/);
    expect(() => buildTurkish(temp(), true, (url) => turkishPage(url, false))).toThrow(/lifeos: the forms are open and it does not hold/);
    expect(() => buildTurkish(temp(), true, (url, on) => turkishPage(url, on).replace('type="email"', 'type="email" value="x"'))).toThrow(/exactly its own empty deletion form/);
  });
});
