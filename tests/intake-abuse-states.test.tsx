// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, configure, fireEvent, render, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { LeadForm } from "@/components/contact/LeadForm";
import { AccountDeletionRequestForm } from "@/components/legal/AccountDeletionRequestForm";
import { StudioApplicationForm } from "@/components/studio/StudioApplication";
import { DELETION_REQUEST_TIMEOUT_MS } from "@/lib/forms/deletion-request";
import { LEAD_SUBMISSION_TIMEOUT_MS } from "@/lib/forms/lead-submission";
import { PROOF_MAX_AGE_MS } from "@/lib/forms/use-altcha-proof";
import { STUDIO_QUALIFIERS } from "@/lib/studio";
import en from "../messages/en.json";
import tr from "../messages/tr.json";

/**
 * YL-072: every state of the automatic check and of a refusal, once through each
 * of the three public forms, with the real hook and the real solver; only the
 * network is staged. Each state is a sentence in a live region, the button always
 * has a name, nothing asks the person to solve anything, and the text they typed
 * survives. Where focus goes and the texts of the other languages are in
 * intake-abuse-forms.test.tsx and account-deletion-request-form.test.tsx; layout,
 * right to left and reduced motion need a browser: e2e/deletion-form.spec.ts.
 */
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));

// Real key derivation runs here: a busy machine must not decide the result.
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 20_000 });

const MESSAGES = { tr, en };
type Lang = keyof typeof MESSAGES;
const MAIL = "support@yulalab.com";
const SECRET = "test-only-altcha-states-key-0123456789abcdef-0123456789";
const KINDS = ["contact", "studio", "deletion"] as const;
type Kind = (typeof KINDS)[number];
const PATH: Record<Kind, string> = { contact: "/api/leads", studio: "/api/leads", deletion: "/api/data-request" };
const PURPOSE: Record<Kind, string> = { contact: "lead", studio: "lead", deletion: "data_request" };
const texts = (kind: Kind, lang: Lang) => {
  const m = MESSAGES[lang];
  return kind === "contact" ? m.leadForm : kind === "studio" ? m.studio.form : m.accountDeletion;
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
/** Signed like the server's, but cheap (about 16 attempts), so the suite does not depend on the machine. */
const challenge = async (kind: Kind) =>
  json(200, await createChallenge({
    algorithm: "PBKDF2/SHA-256",
    cost: 1_000,
    keyLength: 32,
    keyPrefix: "0",
    deriveKey,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    data: { purpose: PURPOSE[kind] },
    hmacSignatureSecret: SECRET,
  }));
const solved = async (proof: unknown) => {
  const { challenge: signed, solution } = JSON.parse(atob(String(proof)));
  return (await verifySolution({ challenge: signed, solution, deriveKey, hmacSignatureSecret: SECRET })).verified;
};

type Answer = () => Response | Promise<Response>;
/** `check` answers GET /api/challenge, `answers` the posts in order (the last one repeats). */
function network(kind: Kind, check: Answer, ...answers: Answer[]) {
  const asked: Array<{ url: string; init?: RequestInit }> = [];
  const posts: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/challenge")) {
      asked.push({ url, init });
      return check();
    }
    expect(url).toBe(PATH[kind]);
    posts.push(JSON.parse(String(init!.body)));
    return answers[Math.min(posts.length, answers.length) - 1]();
  }));
  return { asked, posts };
}

function mount(kind: Kind, lang: Lang = "en") {
  const view = render(
    <NextIntlClientProvider locale={lang} messages={MESSAGES[lang]}>
      {kind === "contact" ? <LeadForm products={[]} studioEnabled={false} />
        : kind === "studio" ? <StudioApplicationForm open />
        : <AccountDeletionRequestForm product="lifeos" locale={lang} />}
    </NextIntlClientProvider>,
  );
  const form = view.container.querySelector("form")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  fill("email", "person@example.com");
  if (kind !== "deletion") {
    fill("name", "Test Person");
    fill(kind === "contact" ? "message" : "problem", "A question.");
    fireEvent.click(form.querySelector('input[type="checkbox"]')!);
  }
  if (kind === "studio") for (const q of STUDIO_QUALIFIERS) fill(q.id, q.options[0].value);
  const live = () => [...view.container.querySelectorAll('[role="status"], [role="alert"]')];
  return {
    ...view,
    form,
    field,
    button: form.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    /** What a screen reader is told: the live regions, nothing else. */
    heard: () => live().map((node) => node.textContent).join(" ").trim(),
    /** The element that holds the message, to see whether a repeated one is new. */
    message: (text: string) => live().flatMap((node) => [...node.querySelectorAll("*")]).find((node) => node.textContent?.startsWith(text)),
    send: () => act(async () => { fireEvent.submit(form); }),
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(KINDS)("%s form", (kind) => {
  const t = texts(kind, "en");
  const errors = t.errors as Record<string, string>;
  const accepted = () => (kind === "deletion" ? json(202, { status: "submitted" }) : json(201, { receiptId: "YL-0000ABCD" }));
  const refusedCheck = kind === "deletion" ? errors.challenge : en.altcha.refused;

  it.each(["tr", "en"] as const)("check running (%s): says it is sending, posts nothing yet, asks the person for nothing", async (lang) => {
    let issue!: (response: Response) => void;
    const net = network(kind, () => new Promise<Response>((resolve) => { issue = resolve; }), accepted);
    const view = mount(kind, lang);
    const controls = view.form.querySelectorAll("input, select, textarea, button, a").length;
    await view.send();
    await waitFor(() => expect(net.asked).toHaveLength(1));
    expect(net.posts).toHaveLength(0);
    expect(view.heard()).toBe(texts(kind, lang).sending);
    expect([view.form, view.button].some((el) => el.getAttribute("aria-busy") === "true")).toBe(true);
    expect(view.button.disabled || view.button.getAttribute("aria-disabled") === "true").toBe(true);
    await view.send(); // Enter again: nothing new is asked or sent
    expect(view.button.textContent).toBe(texts(kind, lang).sending);
    // No puzzle, no widget, no frame: the form has the controls it had before.
    expect(view.form.querySelectorAll("input, select, textarea, button, a")).toHaveLength(controls);
    expect(view.container.querySelector("iframe, canvas, [data-altcha]")).toBeNull();
    issue(await challenge(kind));
    await waitFor(() => expect(view.container.querySelector("form")).toBeNull());
    expect([net.asked.length, net.posts.length]).toEqual([1, 1]);
  });

  it("solved: the proof goes along, the outcome is heard", async () => {
    const net = network(kind, () => challenge(kind), accepted);
    const view = mount(kind);
    fireEvent.focus(view.field("email"));
    await view.send();
    await waitFor(() => expect(view.container.querySelector("form")).toBeNull());
    expect(await solved(net.posts[0].altcha)).toBe(true);
    expect(view.heard()).toContain(kind === "contact" ? en.leadForm.sentEyebrow : (t as { sentTitle: string }).sentTitle);
  });

  it("the check tells the server its purpose and nothing else, and leaves nothing in the browser", async () => {
    const net = network(kind, () => challenge(kind), accepted);
    const view = mount(kind);
    fireEvent.focus(view.field("email"));
    await view.send();
    await waitFor(() => expect(net.posts).toHaveLength(1));
    expect(net.asked).toHaveLength(1);
    const { url, init } = net.asked[0];
    expect(url).toBe(`/api/challenge?purpose=${PURPOSE[kind]}`);
    const { signal, ...rest } = init!;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(rest).toEqual({ method: "GET", cache: "no-store", credentials: "omit" });
    // The proof is the signed challenge and its answer: no field, no device, no time of typing.
    const proof = JSON.parse(atob(String(net.posts[0].altcha)));
    expect(Object.keys(proof).sort()).toEqual(["challenge", "solution"]);
    expect(Object.keys(proof.challenge).sort()).toEqual(["parameters", "signature"]);
    expect(Object.keys(proof.challenge.parameters).sort()).toEqual(
      ["algorithm", "cost", "data", "expiresAt", "keyLength", "keyPrefix", "nonce", "salt"],
    );
    expect(Object.keys(proof.solution).sort()).toEqual(["counter", "derivedKey"]);
    expect([document.cookie, localStorage.length, sessionStorage.length]).toEqual(["", 0, 0]);
  });

  it("expired while the form sat open: solved again by itself, the person sees only 'sending'", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const encoded = vi.spyOn(globalThis, "btoa"); // the last step of a solved round
    const net = network(kind, () => challenge(kind), accepted);
    const view = mount(kind);
    fireEvent.focus(view.field("email"));
    await waitFor(() => expect(encoded).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    vi.setSystemTime(Date.now() + PROOF_MAX_AGE_MS + 1);
    await view.send();
    await waitFor(() => expect(net.posts).toHaveLength(1));
    expect(net.asked).toHaveLength(2);
    expect(await solved(net.posts[0].altcha)).toBe(true);
    expect(JSON.parse(atob(String(net.posts[0].altcha))).challenge.parameters.expiresAt).toBeGreaterThan(Date.now() / 1000);
    expect(view.heard()).not.toContain(refusedCheck);
  });

  it.each([
    ["no answer", () => Promise.reject(new TypeError("offline"))],
    ["an error", () => json(500, { error: "boom" })],
    ["too many challenges", () => json(429, { error: "rate_limited" })],
  ])("failed (%s): sent without a proof, the server's refusal is heard with the address, and the next try carries one", async (_label, broken) => {
    let up = false;
    const net = network(
      kind,
      () => (up ? challenge(kind) : (broken as Answer)()),
      () => { up = true; return json(403, { error: "challenge", contact: MAIL }); }, // the check is back by now
      accepted,
    );
    const view = mount(kind);
    fireEvent.focus(view.field("email"));
    await view.send();
    await waitFor(() => expect(view.heard()).toContain(refusedCheck));
    expect(net.posts[0]).not.toHaveProperty("altcha");
    expect(view.message(refusedCheck)!.querySelector("a")!.getAttribute("href")).toMatch(/^mailto:support@yulalab\.com(\?|$)/);
    expect(view.field("email").value).toBe("person@example.com");
    expect(view.button.disabled).toBe(false);
    expect(view.button.textContent).toBe(t.submit);
    await view.send();
    await waitFor(() => expect(net.posts).toHaveLength(2));
    expect(await solved(net.posts[1].altcha)).toBe(true);
  });

  const TOO_LARGE = { contact: errors.tooLarge, studio: errors.server, deletion: errors.generic }[kind];
  const TOO_MANY = { contact: errors.rateLimited, studio: errors.rate, deletion: errors.rateLimited }[kind];
  it.each([
    ["body too large", 413, { error: "too_large" }, TOO_LARGE, kind !== "contact"],
    ["body too slow", 408, { error: "timeout" }, kind === "studio" ? errors.server : errors.generic, true],
    ["too many", 429, { error: "rate_limited", contact: MAIL }, TOO_MANY, true],
  ])("%s: heard, the text survives, and the same refusal again is heard again", async (_label, status, body, text, address) => {
    const net = network(kind, () => json(503, { error: "challenge_unavailable" }), () => json(status, body));
    const view = mount(kind);
    await view.send();
    await waitFor(() => expect(view.heard()).toContain(text));
    const first = view.message(text)!;
    expect(first.querySelector("a") !== null).toBe(address);
    expect(view.field("email").value).toBe("person@example.com");
    await view.send();
    await waitFor(() => expect(net.posts).toHaveLength(2));
    await waitFor(() => expect(view.heard()).toContain(text));
    expect(view.message(text)).not.toBe(first); // an unchanged node is silent
    expect(first.isConnected).toBe(false);
  });

  it.each([
    ["no connection", () => Promise.reject(new TypeError("offline"))],
    ["not our answer", () => new Response("<html>502</html>", { status: 502 })],
  ])("server away (%s): the outcome is called unknown, with the address, and the text survives", async (_label, answer) => {
    network(kind, () => json(503, { error: "challenge_unavailable" }), answer as Answer);
    const view = mount(kind);
    await view.send();
    await waitFor(() => expect(view.heard()).toContain(errors.uncertain));
    expect(view.message(errors.uncertain)!.querySelector("a")!.getAttribute("href")).toMatch(/^mailto:support@yulalab\.com(\?|$)/);
    expect(view.field("email").value).toBe("person@example.com");
  });

  it("server away (never answers): the wait ends", async () => {
    vi.useFakeTimers();
    const net = network(kind, () => json(503, { error: "challenge_unavailable" }), () => new Promise<Response>(() => {}));
    const view = mount(kind);
    fireEvent.focus(view.field("email"));
    await vi.dynamicImportSettled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await view.send();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(net.posts).toHaveLength(1);
    expect(view.heard()).toBe(t.sending);
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.max(LEAD_SUBMISSION_TIMEOUT_MS, DELETION_REQUEST_TIMEOUT_MS) + 10); });
    expect(view.heard()).toContain(errors.uncertain);
    expect(view.button.disabled).toBe(false);
  });
});
