// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { LeadForm } from "@/components/contact/LeadForm";
import { StudioApplicationForm } from "@/components/studio/StudioApplication";
import { STUDIO_QUALIFIERS } from "@/lib/studio";
import { createAltchaChallenge, verifyAltchaPayload, type AltchaPurpose } from "@/server/altcha";
import tr from "../messages/tr.json";
import en from "../messages/en.json";

/**
 * WEB-127: the forms with the REAL proof hook and the REAL solver, the network
 * replaced by a stub that answers like the two server states:
 *   flag off -> GET /api/challenge = 503 challenge_unavailable
 *   flag on  -> GET /api/challenge = a real signed challenge
 * and POST /api/leads is whatever the case needs. A posted proof is checked by
 * the real `verifyAltchaPayload`. (The other form suites mock the hook to the
 * flag-off contract; see tests/lead-form.test.tsx.)
 */
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));

// Not secrets: throwaway strings that exist only inside this test file.
const ENV = { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "test-only-altcha-form-key-0123456789abcdef-0123456789" };
vi.setConfig({ testTimeout: 30_000 });

type Call = { url: string; method: string; body?: Record<string, unknown> };

function ledger() {
  const spent = new Set<string>();
  const client = {
    query: async (_sql: string, params?: unknown[]) => {
      if (!params) return { rowCount: 0 };
      const key = String(params[0]);
      if (spent.has(key)) return { rowCount: 0 };
      spent.add(key);
      return { rowCount: 1 };
    },
    release: () => undefined,
  };
  return { db: { connect: async () => client } as never };
}

/** A network where `/api/challenge` is on or off and `/api/leads` answers per call. */
function network(options: { flag: "on" | "off"; leads: (call: Call, index: number) => Response }) {
  const calls: Call[] = [];
  let posts = 0;
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const call: Call = { url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    if (url.startsWith("/api/challenge")) {
      if (options.flag === "off") {
        return new Response(JSON.stringify({ error: "challenge_unavailable" }), { status: 503 });
      }
      const purpose = new URL(url, "https://yulalab.test").searchParams.get("purpose") as AltchaPurpose;
      return new Response(JSON.stringify(await createAltchaChallenge(purpose, { env: ENV })), { status: 200 });
    }
    return options.leads(call, posts++);
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    calls,
    challenges: () => calls.filter((c) => c.url.startsWith("/api/challenge")),
    posts: () => calls.filter((c) => c.url === "/api/leads"),
  };
}

const accepted = (id = "YL-0000ABCD") => new Response(JSON.stringify({ receiptId: id }), { status: 201 });
const refused = (contact?: string) =>
  new Response(JSON.stringify(contact ? { error: "challenge", contact } : { error: "challenge" }), { status: 403 });

function renderLead(locale: "tr" | "en" = "tr") {
  const view = render(
    <NextIntlClientProvider locale={locale} messages={locale === "tr" ? tr : en}>
      <LeadForm intent="partnership" studioEnabled={false} products={[]} />
    </NextIntlClientProvider>,
  );
  const form = view.container.querySelector("form")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const fill = () => {
    fireEvent.change(field("name"), { target: { value: "Ada Example" } });
    fireEvent.change(field("email"), { target: { value: "ada@example.com" } });
    fireEvent.change(field("message"), { target: { value: "merhaba" } });
    if (!(within(form).getByRole("checkbox") as HTMLInputElement).checked) fireEvent.click(within(form).getByRole("checkbox"));
  };
  return { ...view, form, field, fill };
}

function renderStudio() {
  const view = render(
    <NextIntlClientProvider locale="tr" messages={tr}>
      <StudioApplicationForm open />
    </NextIntlClientProvider>,
  );
  const form = view.container.querySelector("form")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const fill = () => {
    fireEvent.change(field("name"), { target: { value: "Ada Example" } });
    fireEvent.change(field("email"), { target: { value: "ada@example.com" } });
    fireEvent.change(field("problem"), { target: { value: "A sample project with no private data." } });
    for (const q of STUDIO_QUALIFIERS) fireEvent.change(field(q.id), { target: { value: q.options[0].value } });
    if (!(within(form).getByRole("checkbox") as HTMLInputElement).checked) fireEvent.click(within(form).getByRole("checkbox"));
  };
  return { ...view, form, field, fill };
}

// The key derivation is real: on a loaded machine it takes longer than the default second.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("lead form: ALTCHA flag off (the server answers 503)", () => {
  it("asks once on the first interaction, never again, and posts without a proof", async () => {
    const net = network({ flag: "off", leads: () => accepted() });
    const view = renderLead();
    expect(net.calls).toHaveLength(0); // reading the page asks for nothing

    fireEvent.focus(view.field("name"));
    await waitFor(() => expect(net.challenges()).toHaveLength(1));
    fireEvent.focus(view.field("email"));
    view.fill();
    await act(async () => { await Promise.resolve(); });

    fireEvent.submit(view.form);
    await waitFor(() => expect(net.posts()).toHaveLength(1));
    expect(net.posts()[0].body).not.toHaveProperty("altcha");
    expect(net.challenges()).toHaveLength(1);
    expect(await screen.findByText(/YL-0000ABCD/)).toBeTruthy();
  });

  it("a submit with no earlier focus still goes through (the first answer settles it)", async () => {
    const net = network({ flag: "off", leads: () => accepted() });
    const view = renderLead();
    view.fill();
    fireEvent.submit(view.form);
    await waitFor(() => expect(net.posts()).toHaveLength(1));
    expect(net.posts()[0].body).not.toHaveProperty("altcha");
  });
});

describe("lead form: ALTCHA flag on", () => {
  it("solves while the person types and posts a proof the server accepts", async () => {
    const net = network({ flag: "on", leads: () => accepted() });
    const view = renderLead();
    fireEvent.focus(view.field("name"));
    view.fill();
    fireEvent.submit(view.form);

    await waitFor(() => expect(net.posts()).toHaveLength(1));
    const proof = net.posts()[0].body!.altcha;
    expect(typeof proof).toBe("string");
    expect(await verifyAltchaPayload(proof, "lead", ledger().db, { env: ENV })).toEqual({ ok: true });
    expect(net.challenges()).toHaveLength(1);
    expect(net.challenges()[0].url).toBe("/api/challenge?purpose=lead");
  });

  it("a submit that comes before any focus waits for the work and still carries a proof", async () => {
    const net = network({ flag: "on", leads: () => accepted() });
    const view = renderLead();
    view.fill();
    fireEvent.submit(view.form);
    await waitFor(() => expect(net.posts()).toHaveLength(1));
    expect(await verifyAltchaPayload(net.posts()[0].body!.altcha, "lead", ledger().db, { env: ENV })).toEqual({ ok: true });
  });

  it("a refusal names the address and the next focus prepares a fresh proof for the retry", async () => {
    const net = network({
      flag: "on",
      leads: (_call, index) => (index === 0 ? refused("support@yulalab.com") : accepted("YL-RETRY001")),
    });
    const view = renderLead();
    fireEvent.focus(view.field("name"));
    view.fill();
    fireEvent.submit(view.form);

    const status = await screen.findByText(tr.altcha.refused, { exact: false });
    const mail = within(status).getByRole("link", { name: "support@yulalab.com" });
    expect(mail.getAttribute("href")).toBe("mailto:support@yulalab.com");
    // The draft is kept.
    expect(view.field("message").value).toBe("merhaba");
    const first = net.posts()[0].body!.altcha;

    fireEvent.focus(view.field("message"));
    await waitFor(() => expect(net.challenges()).toHaveLength(2));
    fireEvent.submit(view.form);
    await waitFor(() => expect(net.posts()).toHaveLength(2));
    const second = net.posts()[1].body!.altcha;
    expect(typeof second).toBe("string");
    expect(second).not.toBe(first); // a spent proof is never sent twice
    expect(await screen.findByText(/YL-RETRY001/)).toBeTruthy();
  });

  it("shows the address the server sent, and only if it looks like an address", async () => {
    network({ flag: "on", leads: () => refused("hello@example.org") });
    const view = renderLead();
    view.fill();
    fireEvent.submit(view.form);
    const mail = await screen.findByRole("link", { name: "hello@example.org" });
    expect(mail.getAttribute("href")).toBe("mailto:hello@example.org");
  });

  it("falls back to the printed address when the refusal carries no usable one", async () => {
    network({
      flag: "on",
      leads: () => new Response(JSON.stringify({ error: "challenge", contact: "javascript:alert(1)" }), { status: 403 }),
    });
    const view = renderLead();
    view.fill();
    fireEvent.submit(view.form);
    const mail = await screen.findByRole("link", { name: "support@yulalab.com" });
    expect(mail.getAttribute("href")).toBe("mailto:support@yulalab.com");
  });

  it("a failed challenge request does not block the post: the server decides", async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (url.startsWith("/api/challenge")) throw new TypeError("offline");
        return accepted();
      }),
    );
    const view = renderLead();
    fireEvent.focus(view.field("name"));
    view.fill();
    fireEvent.submit(view.form);
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/leads")).toHaveLength(1));
    expect(calls.find((c) => c.url === "/api/leads")!.body).not.toHaveProperty("altcha");
  });

  it("unmounting while the work runs stops it and posts nothing", async () => {
    const net = network({ flag: "on", leads: () => accepted() });
    const view = renderLead();
    fireEvent.focus(view.field("name"));
    view.unmount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(net.posts()).toHaveLength(0);
  });
});

describe("studio application: the same proof, the same refusal", () => {
  it("posts a proof the server accepts when the flag is on", async () => {
    const net = network({ flag: "on", leads: () => accepted() });
    const view = renderStudio();
    fireEvent.focus(view.field("name"));
    view.fill();
    fireEvent.submit(view.form);
    await waitFor(() => expect(net.posts()).toHaveLength(1));
    expect(net.posts()[0].body).toMatchObject({ intent: "studio" });
    expect(await verifyAltchaPayload(net.posts()[0].body!.altcha, "lead", ledger().db, { env: ENV })).toEqual({ ok: true });
  });

  it("posts nothing extra when the flag is off", async () => {
    const net = network({ flag: "off", leads: () => accepted() });
    const view = renderStudio();
    fireEvent.focus(view.field("name"));
    view.fill();
    fireEvent.submit(view.form);
    await waitFor(() => expect(net.posts()).toHaveLength(1));
    expect(net.posts()[0].body).not.toHaveProperty("altcha");
  });

  it("a 403 refusal shows the way to e-mail", async () => {
    network({ flag: "on", leads: () => refused("support@yulalab.com") });
    const view = renderStudio();
    view.fill();
    fireEvent.submit(view.form);
    const item = await screen.findByText(tr.altcha.refused, { exact: false });
    expect(within(item).getByRole("link", { name: "support@yulalab.com" }).getAttribute("href")).toBe(
      "mailto:support@yulalab.com",
    );
  });
});

describe("without JavaScript", () => {
  it.each([
    ["lead form", (
      <NextIntlClientProvider locale="tr" messages={tr}>
        <LeadForm intent="partnership" studioEnabled={false} products={[]} />
      </NextIntlClientProvider>
    )],
    ["studio application", (
      <NextIntlClientProvider locale="tr" messages={tr}>
        <StudioApplicationForm open />
      </NextIntlClientProvider>
    )],
  ])("the server-rendered %s carries a noscript e-mail path", (_name, element) => {
    const html = renderToStaticMarkup(element);
    const noscript = /<noscript>([\s\S]*?)<\/noscript>/.exec(html);
    expect(noscript).not.toBeNull();
    expect(noscript![1]).toContain(tr.altcha.noscript);
    expect(noscript![1]).toContain('href="mailto:support@yulalab.com"');
  });
});
