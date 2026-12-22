// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LeadForm } from "@/components/contact/LeadForm";
import { StudioApplicationForm } from "@/components/studio/StudioApplication";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { isProcessLocale } from "@/i18n/process-locale";
import { CURRENT_NOTICE_VERSION } from "@/lib/consent";
import { STUDIO_QUALIFIERS } from "@/lib/studio";

/**
 * YL-066: both forms in every page language. What a person reads (labels,
 * consent, each refusal, the confirmation) comes from the catalogue of the
 * page, success is shown only for a real acceptance, and the request says both
 * the process language and the page language.
 */
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));
vi.mock("@/lib/forms/use-altcha-proof", () => ({
  useAltchaProof: () => ({ warm: () => {}, take: () => undefined, reset: () => {} }),
}));

type Tree = { [key: string]: string & Tree };
const load = (locale: string): Tree =>
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8"));
const en = load("en");
const KINDS = ["contact", "studio"] as const;
type Kind = (typeof KINDS)[number];
const textsOf = (tree: Tree, kind: Kind): Tree => (kind === "contact" ? tree.leadForm : tree.studio.form);

function mount(kind: Kind, locale: Locale, messages: Tree) {
  const missing: string[] = [];
  const view = render(
    <NextIntlClientProvider locale={locale} messages={messages} onError={(error) => missing.push(error.message)}>
      {kind === "contact" ? <LeadForm products={[]} studioEnabled={false} /> : <StudioApplicationForm open />}
    </NextIntlClientProvider>,
  );
  const form = view.container.querySelector("form")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  const text = kind === "contact" ? "message" : "problem";
  fill("name", "Test Person");
  fill("email", "person@example.com");
  fill(text, "A question.");
  if (kind === "studio") for (const q of STUDIO_QUALIFIERS) fill(q.id, q.options[0].value);
  fireEvent.click(field("consent"));
  return { ...view, form, field, fill, text, missing, button: form.querySelector<HTMLButtonElement>('button[type="submit"]')! };
}
type View = ReturnType<typeof mount>;

async function submit(view: View, answer: () => Promise<Response>) {
  const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(answer);
  vi.stubGlobal("fetch", fetched);
  view.button.focus();
  await act(async () => { fireEvent.submit(view.form); });
  return fetched;
}
const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Every answer that is not an acceptance: what comes back, and the text each form has for it. */
const REFUSALS: Array<[string, () => Promise<Response>, string, string]> = [
  ["closed", json(503, { error: "not_accepting_submissions" }), "closed", "closed"],
  ["too many", json(429, { error: "rate_limited" }), "rateLimited", "rate"],
  ["refused", json(403, { error: "origin" }), "generic", "server"],
  ["check down", json(503, { error: "challenge_unavailable" }), "unavailable", "server"],
  ["server error", json(500, { error: "boom" }), "uncertain", "uncertain"],
  ["lost connection", async () => { throw new TypeError("network"); }, "uncertain", "uncertain"],
  ["200 is no acceptance", json(200, { receiptId: "YL-1" }), "uncertain", "uncertain"],
  ["201 without a receipt", json(201, {}), "uncertain", "uncertain"],
];
/** Answers about one field: the field that gets the focus. */
const FIELD_ANSWERS: Array<[string, string, string, string, string]> = [
  ["name", "name", "name", "name", "name"],
  ["email", "email", "email", "email", "email"],
  ["message", "message", "message", "problem-long", "problem"],
];

describe.each(SUPPORTED_LOCALES)("forms on a %s page", (locale) => {
  const messages = load(locale);

  describe.each(KINDS)("%s", (kind) => {
    const texts = textsOf(messages, kind);

    it("speaks the page language, says which one to the server, and confirms only then", async () => {
      const view = mount(kind, locale, messages);
      expect(view.container.querySelector('[role="status"][tabindex]')).toBeNull();
      for (const name of ["name", "email", "company", view.text]) {
        expect(view.form.querySelector(`label[for="${view.field(name).id}"]`)?.textContent).toBe(texts[kind === "studio" && name === "problem" ? "problem" : name]);
      }
      const version = kind === "contact" && locale === "ar" ? `\u2066${CURRENT_NOTICE_VERSION}\u2069` : CURRENT_NOTICE_VERSION;
      const consent = texts.consent.replace("{version}", version);
      expect(view.field("consent").closest("label")!.textContent).toContain(consent);
      expect(view.button.textContent).toBe(texts.submit);
      const note = view.form.querySelector("[data-reply-language]");
      expect(note?.textContent ?? null).toBe(isProcessLocale(locale) ? null : texts.replyLanguageNote);

      const fetched = await submit(view, json(201, { receiptId: "YL-0000ABCD" }));
      const body = JSON.parse(String(fetched.mock.calls[0][1].body));
      expect(body.displayLocale).toBe(locale);
      expect(body.locale).toBe(locale === "tr" ? "tr" : "en");
      const done = view.container.querySelector('[role="status"]')!;
      expect(done.textContent).toContain(kind === "contact" ? texts.sentBody : texts.sentTitle);
      expect(done.querySelector("bdi")?.textContent).toBe("YL-0000ABCD");
      expect(view.container.querySelector("form")).toBeNull();
      expect(view.missing).toEqual([]);
    });

    it.each(REFUSALS)("%s: says it in the page language, names the address, keeps the text", async (_label, answer, leadKey, studioKey) => {
      const view = mount(kind, locale, messages);
      await submit(view, answer);
      const region = view.form.querySelector(kind === "contact" ? '[id$="-outcome"]' : '[role="alert"]')!;
      expect(region.textContent).toContain(texts.errors[kind === "contact" ? leadKey : studioKey]);
      expect(region.querySelector("a")?.getAttribute("href")).toBe("mailto:support@yulalab.com");
      expect(view.field(view.text).value).toBe("A question.");
      expect(view.field("email").value).toBe("person@example.com");
      expect(view.button.disabled).toBe(false);
      expect(view.missing).toEqual([]);
    });

    it.each(FIELD_ANSWERS)("a wrong %s: says so and leads to the field", async (error, _l, leadKey, studioKey, studioField) => {
      const view = mount(kind, locale, messages);
      await submit(view, json(400, { error }));
      const wrong = view.field(kind === "contact" ? leadKey : studioField);
      expect(document.activeElement).toBe(wrong);
      expect(wrong.getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(wrong.getAttribute("aria-describedby")!)?.textContent)
        .toBe(texts.errors[kind === "contact" ? leadKey : studioKey]);
      // The sentence stands at the field, where the focus is, and in the live region.
      expect(wrong.parentElement!.querySelector("[data-field-error]")).not.toBeNull();
      expect(view.form.querySelector(kind === "contact" ? '[role="status"]' : '[role="alert"]')!.textContent).toContain(texts.errors[kind === "contact" ? leadKey : studioKey]);
      expect(view.form.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
      expect(view.missing).toEqual([]);
    });

    it("without consent nothing is sent, and the box is where it leads", async () => {
      const view = mount(kind, locale, messages);
      fireEvent.click(view.field("consent"));
      const fetched = await submit(view, json(201, { receiptId: "x" }));
      expect(fetched).not.toHaveBeenCalled();
      expect(view.form.textContent).toContain(texts.errors.consent);
      expect(document.activeElement).toBe(view.field("consent"));
    });

    it("Enter in a field leads to the wrong one too", async () => {
      const view = mount(kind, locale, messages);
      fireEvent.click(view.field("consent"));
      view.field("name").focus();
      await act(async () => { fireEvent.submit(view.form); });
      expect(document.activeElement).toBe(view.field("consent"));
    });

    it("has its own sentences: none of them is the English one", () => {
      if (locale === "en") return;
      const own = textsOf(messages, kind);
      const english = textsOf(en, kind);
      for (const key of ["consent", "consentLink", "submit", "sending", "replyLanguageNote"]) expect(own[key], key).not.toBe(english[key]);
      for (const key of Object.keys(english.errors)) expect(own.errors[key], key).not.toBe(english.errors[key]);
    });

    it("fits a narrow phone and a right-to-left page", () => {
      const view = mount(kind, locale, messages);
      const trap = view.field("website").parentElement!;
      // `left` would push an Arabic page 9999px wide; the start side never scrolls.
      expect(trap.style.insetInlineStart).toBe("-9999px");
      expect(trap.style.left).toBe("");
      expect(trap.getAttribute("aria-hidden")).toBe("true");
      // Below 16px iOS zooms into the field on focus.
      for (const el of view.form.querySelectorAll('input:not([type="checkbox"]):not([name="website"]), select, textarea')) {
        expect(el.className).toContain("text-base");
        expect(el.className).toContain("w-full");
      }
      expect(view.field("email").getAttribute("dir")).toBe("ltr");
    });
  });
});

it("several wrong answers at once: the focus goes to the first one in the form", async () => {
  const view = mount("studio", "en", en);
  view.fill("email", "nope");
  view.fill("problem", "");
  await submit(view, json(201, { receiptId: "x" }));
  expect(document.activeElement).toBe(view.field("email"));
  expect([...view.form.querySelectorAll('[aria-invalid="true"]')].map((el) => el.getAttribute("name"))).toEqual(["email", "problem"]);
  // Each field is described by its own sentence, not by the whole list.
  expect(document.getElementById(view.field("problem").getAttribute("aria-describedby")!)?.textContent).toBe(en.studio.form.errors.problem);
});

/** Safari gives a clicked button no focus: the page's <main tabindex="-1"> around the form has it. */
describe.each(KINDS)("%s: a click that leaves the focus on <main>", (kind) => {
  const send = async (answer: () => Promise<Response>) => {
    const view = mount(kind, "en", en);
    view.container.tabIndex = -1;
    vi.stubGlobal("fetch", vi.fn(answer));
    view.container.focus();
    expect(document.activeElement).toBe(view.container);
    await act(async () => { fireEvent.submit(view.form); });
    return view;
  };

  it("leads to the confirmation, to the wrong field, or back to the button", async () => {
    let view = await send(json(201, { receiptId: "YL-0000ABCD" }));
    expect(document.activeElement).toBe(view.container.querySelector('[role="status"]'));
    cleanup();
    view = await send(json(400, { error: "email" }));
    expect(document.activeElement).toBe(view.field("email"));
    cleanup();
    view = await send(json(429, { error: "rate_limited" }));
    expect(document.activeElement).toBe(view.button);
  });
});

it("the focus ring of the send button does not take its black text colour", () => {
  expect(mount("contact", "en", en).button.style.outlineColor).toBe("var(--yula-focus)");
});
