import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextIntlClientProvider } from "next-intl";
import { renderToString } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { LeadForm } from "@/components/contact/LeadForm";
import { AccountDeletionRequestForm } from "@/components/legal/AccountDeletionRequestForm";
import { LOCALE_LABELS } from "@/i18n/locales";
import { listTurkishPages, plainPrerender, writeReadyFiles } from "../scripts/cloudflare-static-config.mjs";
import { listTurkishAddresses, NAMES, TURKISH_GROUPS, turkishAddresses, writeTurkishAddresses } from "../scripts/cloudflare-turkish-address.mjs";
import { CONTACT_PAGE, DELETION_FORMS, READY_DIR, TURKISH_STATIC_PAGES, turkishPageProblems } from "../scripts/cloudflare-turkish-pages.mjs";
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
const leadForm = (studioEnabled = true, intent?: "partnership") => renderToString(
  <NextIntlClientProvider locale="tr" timeZone="Europe/Istanbul" messages={messages}>
    <LeadForm studioEnabled={studioEnabled} intent={intent} products={[{ slug: "lifeos", name: "LifeOS" }]} />
  </NextIntlClientProvider>,
);
const contact = (studioEnabled = true) => withForm(CONTACT_PAGE, leadForm(studioEnabled));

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
  writeTurkishPage(app, CONTACT_PAGE, contact());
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
    const options = { pages, isPlain: plainPrerender, groups: ["legal", "products"] };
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

// YL-091: the group `contact` is built and off; it runs here with the group given by hand.
describe("the contact page while the forms are open", () => {
  const page = contact();
  const own = /it does not hold exactly its own empty contact form/;
  const holds = /holds a form/;
  const inForm = (html: string) => page.replace("</form>", () => `${html}</form>`);
  const around = (before: string, after: string) => page.replace(/<form [\s\S]*<\/form>/, (form) => before + form + after);
  const damaged = /own empty contact form|hidden from the visitor|a comment that is not React's|holds a form/;

  it("accepts the real form, with the studio open and closed, and no form while the forms are closed", () => {
    expect(page).not.toMatch(/name="productSlug"/);
    expect(contact(false)).toMatch(/name="productSlug"/);
    expect(turkishPageProblems(page, CONTACT_PAGE, open)).toEqual([]);
    expect(turkishPageProblems(contact(false), CONTACT_PAGE, open)).toEqual([]);
    expect(turkishPageProblems(goodTurkishPage(CONTACT_PAGE), CONTACT_PAGE)).toEqual([]);
    expect(turkishPageProblems(page, CONTACT_PAGE)).toEqual([`${CONTACT_PAGE}: holds a form`]);
    expect(turkishPageProblems(withForm("/support", leadForm()), "/support", open)).toEqual(["/support: holds a form"]);
    expect(turkishPageProblems(withForm(LIFEOS, leadForm()), LIFEOS, open).join()).toMatch(/empty deletion form/);
  });

  it.each<[string, string, RegExp]>([
    ["no form at all", goodTurkishPage(CONTACT_PAGE), own],
    ["the form of the consulting page", withForm(CONTACT_PAGE, leadForm(true, "partnership")), own],
    ["the deletion form", withForm(CONTACT_PAGE, form("lifeos")), own],
    ["the form twice", withForm(CONTACT_PAGE, leadForm() + leadForm()), holds],
    ["a name filled in", page.replace('autoComplete="name"', 'autoComplete="name" value="Ayşe"'), own],
    ["the trap filled in", page.replace('value=""/>', 'value="x"/>'), own],
    ["the box ticked", page.replace('type="checkbox"', 'type="checkbox" checked=""'), own],
    ["a message filled in", page.replace("</textarea>", "Merhaba</textarea>"), own],
    ["markup in a choice", page.replace(/(name="intent"[\s\S]*?)<\/select>/, "$1<b>x</b></select>"), own],
    ["a form with a target", page.replace("<form ", '<form action="/x" '), own],
    ["a form that sends by GET", page.replace('method="post"', 'method="get"'), own],
    ["a hidden field", inForm('<input type="hidden" name="id">'), own],
    ["a missing field", page.replace(/<input [^>]*name="company"[^>]*>/, ""), own],
    ["a second text area", inForm("<textarea></textarea>"), own],
    ["a choice that is not closed", inForm("<select>"), holds],
    ["another choice made", page.replace(' selected=""', "").replace('value="partnership"', 'value="partnership" selected=""'), own],
    ["two choices made", page.replace('value="partnership"', 'value="partnership" selected=""'), own],
    ["a choice of its own", page.replace('<option value="privacy">', '<option value="visitor-778">x</option><option value="privacy">'), own],
    ["a product chosen", contact(false).replace('value="lifeos"', 'value="lifeos" selected=""'), own],
    ["no product list while the studio is closed", contact(false).replace(/<select [^>]*name="productSlug"[\s\S]*?<\/select>/, ""), own],
    ["a frame", inForm("<iframe></iframe>"), holds],
    ["a second button with a value", inForm('<button name="token" value="x">x</button>'), own],
    ["a value on the button", page.replace('type="submit"', 'type="submit" name="a" value="x"'), own],
    ["no button to send", page.replace(/<button type="submit"[\s\S]*?<\/button>/, ""), own],
    ["a text to write in", inForm("<div contenteditable>x</div>"), own],
    ["an embedded document", inForm("<object></object>"), own],
    ["a field beside it", page.replace("<h1>", "<input><h1>"), holds],
    ["the form outside the main text", goodTurkishPage(CONTACT_PAGE).replace("<footer>", () => `<footer>${leadForm()}`), own],
    ["somebody's address in the form", inForm("<p>ayse@example.com</p>"), /e-mail address outside|own empty contact form/],
    // A form nobody can see or use (second reader, 2026-12-25).
    ["the form in a comment", around("<!--", "-->"), damaged],
    ["the form in a template", around("<template>", "</template>"), damaged],
    ["the form in a noscript", around("<noscript>", "</noscript>"), damaged],
    ["the form in a hidden box", around("<div hidden>", "</div>"), damaged],
    ["the form in a box that takes no input", around('<div class="x"inert="">', "</div>"), damaged],
    ["the form in a switched-off group", around("<fieldset disabled>", "</fieldset>"), damaged],
    ["a field in a comment", page.replace(/<input [^>]*name="company"[^>]*>/, "<!--$&-->"), damaged],
    ["the button in a comment", page.replace(/<button type="submit"[\s\S]*?<\/button>/, "<!--$&-->"), damaged],
    ["the end of the form in its middle", page.replace(/<div><label [^>]*>Konu/, "</form >$&"), damaged],
    ["labels without a text", page.replace(/(<label [^>]*>)[^<]+/g, "$1"), damaged],
    ["no text beside the box to tick", page.replace(/(name="consent"\/><span>)[\s\S]*?(<\/span>)/, "$1$2"), damaged],
    ["the same id twice", page.replace(/-email"/g, '-name"'), damaged],
    // One more control, also in a shape the first rule did not know.
    ["a text to write in, without a space", inForm('<div class="x"contenteditable="">x</div>'), damaged],
    ["a text to write in, with a slash", inForm("<div/contenteditable>x</div>"), damaged],
    ["a control of its own kind", inForm('<my-field name="phone"></my-field>'), damaged],
    ["an old frame", inForm("<frame>"), damaged],
    ["a link that looks like the button", inForm('<a href="/x">Gönder</a>'), damaged],
    ["a greeting", inForm("<p>Merhaba Ayşe Yılmaz, 0532 000 00 00</p>"), damaged],
    ["a product that is a number of a visitor", contact(false).replace('value="lifeos"', 'value="visitor-778"'), damaged],
    ["a product with somebody's number", contact(false).replace(">LifeOS<", ">Ayşe Yılmaz, 0532 000 00 00<"), damaged],
    ["a product twice", contact(false).replace(/<option value="lifeos">[^<]*<\/option>/, "$&$&"), damaged],
  ])("refuses %s", (_name, html, problem) => {
    expect(html).not.toBe(page);
    expect(turkishPageProblems(html, CONTACT_PAGE, open).join("\n")).toMatch(problem);
  });

  it("with the group on, the file is the page with its form; with it off, there is none", () => {
    const { app, pages } = build();
    const options = { pages, isPlain: plainPrerender, ...open };
    expect(listTurkishAddresses(app, { ...options, groups: ["legal", "products"] }).map(({ url }) => url)).not.toContain(CONTACT_PAGE);
    const out = temp();
    writeTurkishAddresses(app, out, listTurkishAddresses(app, { ...options, groups: ["contact"] }));
    expect(htmlFiles(out)).toEqual(["contact.html"]);
    expect(readFileSync(path.join(out, "contact.html"), "utf8").replace(/<nav [\s\S]*?<\/nav>/, "")).toBe(page);
    expect(() => listTurkishAddresses(app, { ...options, formsOpen: false, groups: ["contact"] })).toThrow(/contact: holds a form$/);
  });

  it("the page the rehearsal makes up is accepted too, so the group can be switched on", () => {
    for (const formsOpen of [true, false]) expect(turkishPageProblems(turkishPage(CONTACT_PAGE, formsOpen), CONTACT_PAGE, { formsOpen })).toEqual([]);
  });
});

// scripts/ops/cut-over-rehearse.mjs makes its candidate with the forms open. It must stop where the real build stops.
describe("the rehearsal of the cut-over makes these files as the real build does", () => {
  it("open: the form is in both files of the deletion pages; closed: in none", () => {
    for (const formsOpen of [true, false]) {
      const out = temp();
      const built = buildTurkish(out, formsOpen);
      const withForms = htmlFiles(out).filter((f) => /<form\b/.test(readFileSync(path.join(out, f), "utf8"))).sort();
      expect(withForms).toEqual(formsOpen ? [LIFEOS, MOTION].flatMap((url) => [`${READY_DIR}${url}.html`, `${url.slice(1)}.html`]).concat(turkishAddresses().includes(CONTACT_PAGE) ? ["contact.html"] : []).sort() : []);
      expect(built.map((p) => p.url).sort()).toEqual([...new Set([...Object.keys(TURKISH_STATIC_PAGES), ...turkishAddresses()])].sort());
    }
  });

  it("stops at a page the real build refuses, also at the two that stopped it before", () => {
    expect(() => buildTurkish(temp(), false, (url) => turkishPage(url, true))).toThrow(/lifeos: holds a form\n.*motion: holds a form$/);
    expect(() => buildTurkish(temp(), true, (url) => turkishPage(url, false))).toThrow(/lifeos: the forms are open and it does not hold/);
    expect(() => buildTurkish(temp(), true, (url, on) => turkishPage(url, on).replace('type="email"', 'type="email" value="x"'))).toThrow(/exactly its own empty deletion form/);
  });
});
