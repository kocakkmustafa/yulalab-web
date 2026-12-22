// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { LeadForm } from "@/components/contact/LeadForm";
import { StudioApplicationForm } from "@/components/studio/StudioApplication";
import { STUDIO_QUALIFIERS } from "@/lib/studio";
import tr from "../messages/tr.json";
import en from "../messages/en.json";

/**
 * YL-072: what a person is told when an intake check refuses or is down. Every
 * refusal that editing a field cannot cure names the address to write to, in
 * the page's language, inside a live region, and keyboard focus is not lost.
 * (The deletion form already had this: account-deletion-request-form.test.tsx.)
 */
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));
vi.mock("@/lib/forms/use-altcha-proof", () => ({
  useAltchaProof: () => ({ warm: () => {}, take: () => undefined, reset: () => {} }),
}));

const MESSAGES = { tr, en };
const KINDS = ["contact", "studio"] as const;
type Kind = (typeof KINDS)[number];
type Lang = keyof typeof MESSAGES;

function mount(kind: Kind, locale: Lang) {
  const view = render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {kind === "contact" ? <LeadForm products={[]} studioEnabled={false} /> : <StudioApplicationForm open />}
    </NextIntlClientProvider>,
  );
  const form = view.container.querySelector("form")!;
  const fill = (name: string, value: string) =>
    fireEvent.change(form.querySelector(`[name="${name}"]`)!, { target: { value } });
  fill("name", "Test Person");
  fill("email", "person@example.com");
  fill(kind === "contact" ? "message" : "problem", "A question.");
  if (kind === "studio") for (const q of STUDIO_QUALIFIERS) fill(q.id, q.options[0].value);
  fireEvent.click(form.querySelector('input[type="checkbox"]')!);
  return { ...view, form, button: form.querySelector<HTMLButtonElement>('button[type="submit"]')! };
}

/** Submits from the button; a browser drops focus when the focused button is disabled, jsdom does not. */
async function submit(view: ReturnType<typeof mount>, status: number, body: unknown) {
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  view.button.focus();
  await act(async () => { fireEvent.submit(view.form); });
  expect(view.button.disabled).toBe(true);
  view.button.blur();
  await act(async () => { answer(new Response(JSON.stringify(body), { status })); });
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const REFUSALS: Array<[string, number, unknown, string, string]> = [
  ["quota reached", 429, { error: "rate_limited", contact: "support@yulalab.com" }, "rateLimited", "rate"],
  ["intake closed", 503, { error: "not_accepting_submissions" }, "closed", "closed"],
  ["ALTCHA down", 503, { error: "challenge_unavailable" }, "unavailable", "server"],
  ["database down", 503, { error: "storage_unavailable" }, "uncertain", "uncertain"],
  ["origin refused", 403, { error: "origin" }, "generic", "server"],
];

describe.each(KINDS)("%s form", (kind) => {
  describe.each(["tr", "en"] as const)("in %s", (locale) => {
    it.each(REFUSALS)("%s: says so, names the address, is announced, and focus returns", async (_label, status, body, leadKey, studioKey) => {
      const view = mount(kind, locale);
      await submit(view, status, body);
      const errors: Record<string, string> =
        kind === "contact" ? MESSAGES[locale].leadForm.errors : MESSAGES[locale].studio.form.errors;
      const text = errors[kind === "contact" ? leadKey : studioKey];
      const region = screen.getAllByRole(kind === "contact" ? "status" : "alert")
        .find((node) => node.textContent?.includes(text));
      expect(region, `no live region says: ${text}`).toBeTruthy();
      expect(region!.querySelector("a")?.getAttribute("href")).toBe("mailto:support@yulalab.com");
      expect(view.button.disabled).toBe(false);
      expect(document.activeElement).toBe(view.button);
      // Focus speech may cut the live region off, so the button carries the reason too.
      expect(document.getElementById(view.button.getAttribute("aria-describedby")!)?.textContent).toContain(text);
      expect((view.form.querySelector('[name="email"]') as HTMLInputElement).value).toBe("person@example.com");
    });
  });

  it("a mistake in a field stays a mistake in a field: no address beside it", async () => {
    const view = mount(kind, "en");
    await submit(view, 400, { error: "email" });
    expect(view.form.textContent).toContain((kind === "contact" ? en.leadForm : en.studio.form).errors.email);
    expect(view.form.querySelector('a[href^="mailto:"]')).toBeNull();
  });

  it("does not pull focus away from where the person has moved meanwhile", async () => {
    const view = mount(kind, "en");
    const link = view.form.querySelector<HTMLAnchorElement>("a[href]")!;
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    await act(async () => { fireEvent.submit(view.form); });
    link.focus();
    await act(async () => { answer(new Response("{}", { status: 429 })); });
    expect(view.form.querySelector('a[href^="mailto:"]')).not.toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it("the same consent error twice is announced twice: the live region gets new content (YL-072b)", async () => {
    const view = mount(kind, "en");
    fireEvent.click(view.form.querySelector('input[type="checkbox"]')!); // untick
    const text = (kind === "contact" ? en.leadForm : en.studio.form).errors.consent;
    await act(async () => { fireEvent.submit(view.form); });
    const announced = () => [...view.form.querySelectorAll('[role="status"] *, [role="alert"] *')].find((node) => node.textContent === text)!;
    const first = announced();
    await act(async () => { fireEvent.submit(view.form); });
    const second = announced();
    expect(second).not.toBe(first); // an unchanged node is silent
    expect(first.isConnected).toBe(false);
    expect(second.closest(kind === "contact" ? '[role="status"]' : '[role="alert"]')).not.toBeNull();
    expect(document.getElementById(view.button.getAttribute("aria-describedby")!)?.textContent).toContain(text);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("the confirmation box has a name (YL-072b)", async () => {
    const view = mount(kind, "tr");
    await submit(view, 201, { receiptId: "YL-0000ABCD" });
    const name = kind === "contact" ? tr.leadForm.sentEyebrow : tr.studio.form.sentTitle;
    const box = screen.getByRole("status", { name, description: /YL-0000ABCD/ });
    expect(document.activeElement).toBe(box);
  });

  it("after success focus is on the confirmation, not lost with the removed form", async () => {
    const view = mount(kind, "en");
    await submit(view, 201, { receiptId: "YL-0000ABCD" });
    const confirmation = screen.getByRole("status");
    expect(confirmation.textContent).toContain("YL-0000ABCD");
    expect(document.activeElement).toBe(confirmation);
  });
});
