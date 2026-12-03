// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { LeadForm } from "@/components/contact/LeadForm";
import { StudioApplicationForm } from "@/components/studio/StudioApplication";
import tr from "../messages/tr.json";

/**
 * WEB-130: without JavaScript, and before hydration, a browser submits a form
 * with no method as a GET: name, email and message would land in the address
 * bar, history, server log and Referer. The two forms therefore render with
 * method="post" and a DISABLED submit button (a disabled default button also
 * blocks implicit submission by Enter); the button is enabled only once React
 * has hydrated. `renderToString` is exactly the HTML a JavaScript-less browser
 * receives.
 */
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));

type Kind = "lead" | "studio";
const KINDS: Kind[] = ["lead", "studio"];
const NOW = new Date("2026-10-19T12:00:00Z");

const element = (kind: Kind) => (
  <NextIntlClientProvider locale="tr" messages={tr} now={NOW} timeZone="UTC">
    {kind === "lead" ? (
      <LeadForm products={[{ slug: "lifeos", name: "LifeOS" }]} mailConfigured studioEnabled={false} />
    ) : (
      <StudioApplicationForm open />
    )}
  </NextIntlClientProvider>
);

const serverDocument = (kind: Kind) => new DOMParser().parseFromString(`<body>${renderToString(element(kind))}</body>`, "text/html");

let root: Root | null = null;
afterEach(() => {
  cleanup();
  if (root) {
    const mounted = root;
    root = null;
    act(() => mounted.unmount());
  }
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe.each(KINDS)("%s form without JavaScript", (kind) => {
  it("is served as a POST form whose only way to submit is a disabled button", () => {
    const form = serverDocument(kind).querySelector("form");
    expect(form).not.toBeNull();
    expect(form!.getAttribute("method")).toBe("post");
    expect(form!.getAttribute("action")).toBeNull();
    // Every control that could submit (a <button> defaults to submit) is disabled; nothing carries a formaction.
    const submitters = [...form!.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:not([type=button]):not([type=reset]), input[type=submit], input[type=image]")];
    expect(submitters).toHaveLength(1);
    expect(submitters[0].hasAttribute("disabled")).toBe(true);
    expect(form!.querySelector("[formaction], [formmethod]")).toBeNull();
  });

  it("does not fire a submit when the button is clicked in the served HTML", () => {
    const doc = serverDocument(kind);
    document.body.innerHTML = doc.body.innerHTML;
    const form = document.querySelector("form")!;
    const submitted = vi.fn((event: Event) => event.preventDefault());
    form.addEventListener("submit", submitted);
    form.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    expect(submitted).not.toHaveBeenCalled();
  });

  it("enables the button after hydration, without a hydration mismatch", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const container = document.createElement("div");
    document.body.appendChild(container);
    container.innerHTML = renderToString(element(kind));
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
    await act(async () => {
      root = hydrateRoot(container, element(kind));
    });
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
    expect(container.querySelector("form")!.getAttribute("method")).toBe("post");
    expect(errors.mock.calls.map((call) => String(call[0])).filter((text) => /hydrat|did not match/i.test(text))).toEqual([]);
  });

  it("is enabled in an ordinary client render (the existing form tests rely on it)", () => {
    const view = render(element(kind));
    expect(view.container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
  });
});
