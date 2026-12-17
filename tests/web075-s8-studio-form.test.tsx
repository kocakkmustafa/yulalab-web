// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { StudioApplicationForm, studioErrorKey } from "@/components/studio/StudioApplication";
import en from "../messages/en.json";

vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("@/lib/analytics/client", () => ({ track: vi.fn() }));
vi.mock("@/lib/forms/use-altcha-proof", () => ({
  useAltchaProof: () => ({ warm: () => {}, take: () => undefined, reset: () => {} }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (open: boolean) =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <StudioApplicationForm open={open} />
    </NextIntlClientProvider>,
  );

describe("StudioApplicationForm refusals (WEB-075 slice 8)", () => {
  it("shows the closed card with a working contact alternative when applications are closed", () => {
    const view = mount(false);
    expect(view.container.querySelector("form")).toBeNull();
    expect(view.getByRole("heading", { name: en.studio.form.closedTitle })).toBeTruthy();
    expect(view.getByRole("link", { name: en.studio.form.closedAltLink }).getAttribute("href")).toBe("/contact");
  });

  it("refuses to send without consent and without a complete application, and never calls the network", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const view = mount(true);
    const form = view.container.querySelector("form")!;

    // Consent box left unticked: the form is noValidate, so the component must enforce it.
    await act(async () => void fireEvent.submit(form));
    expect(within(form).getByRole("alert").textContent).toBe(en.studio.form.errors.consent);

    // Consent given but nothing filled in: every missing answer is named.
    fireEvent.click(within(form).getByRole("checkbox"));
    await act(async () => void fireEvent.submit(form));
    const alert = within(form).getByRole("alert").textContent ?? "";
    expect(alert).toContain(en.studio.form.errors.name);
    expect(alert).toContain(en.studio.form.errors.email);
    expect(alert).toContain(en.studio.form.errors.problem);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("studioErrorKey", () => {
  it("maps the route's error envelope to the copy this form has", () => {
    expect(studioErrorKey(undefined, 429)).toBe("rate");
    expect(studioErrorKey("challenge", 403)).toBe("challenge");
    expect(studioErrorKey("whatever", 503)).toBe("closed");
    expect(studioErrorKey("name", 400)).toBe("name");
    expect(studioErrorKey("email", 400)).toBe("email");
    expect(studioErrorKey("company", 400)).toBe("company-long");
    expect(studioErrorKey("message", 400)).toBe("problem-long");
    expect(studioErrorKey("studio_not_accepting_submissions", 409)).toBe("closed");
    expect(studioErrorKey("not_accepting_submissions", 409)).toBe("closed");
    expect(studioErrorKey("boom", 500)).toBe("server");
  });
});
