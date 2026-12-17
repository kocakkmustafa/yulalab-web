// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/data/notes", () => ({
  notes: [
    { slug: "both", kind: "changelog", date: "2026-01-01", title: { tr: "Başlık", en: "Title" }, body: { tr: "Gövde", en: "Body" } },
    { slug: "en-only", kind: "changelog", date: "2026-01-02", title: { tr: "", en: "English title" }, body: { tr: "", en: "English body" } },
    { slug: "tr-only", kind: "changelog", date: "2026-01-03", title: { tr: "Sadece", en: "" }, body: { tr: "Sadece gövde", en: "" } },
    { slug: "blank", kind: "changelog", date: "2026-01-04", title: { tr: "", en: "" }, body: { tr: "", en: "" } },
    { slug: "an-article", kind: "article", date: "2026-01-05", title: { tr: "x", en: "x" }, body: { tr: "x", en: "x" } },
  ],
}));

const theme = { preference: "system", ready: true, sessionOnly: false, choose: vi.fn() };
vi.mock("@/components/theme/ThemeProvider", () => ({ useTheme: () => theme }));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));

import { Scene2Difference } from "@/components/landing/Scene2Difference";
import { Scene4Engineering } from "@/components/landing/Scene4Engineering";
import { Scene5Lab } from "@/components/landing/Scene5Lab";
import { Scene6Trust } from "@/components/landing/Scene6Trust";
import { ThemeControl } from "@/components/theme/ThemeControl";

const t = ((key: string, values?: Record<string, string>) =>
  values ? `${key}(${Object.values(values).join("|")})` : key) as never;
const ts = ((key: string) => `status:${key}`) as never;

afterEach(() => {
  cleanup();
  theme.preference = "system";
  theme.ready = true;
  theme.sessionOnly = false;
  theme.choose.mockClear();
});

describe("Scene2Difference", () => {
  it("tags the record-backed pair as a capability with its source and the others as vision", () => {
    render(<Scene2Difference t={t} ts={ts} />);
    const pairs = document.querySelectorAll("[data-scene2-pair]");
    expect(pairs).toHaveLength(3);
    const first = pairs[0]!;
    expect(first.querySelector("[data-scene2-badge]")?.textContent).toBe("scene2.tagCapability");
    expect(first.querySelector("[data-scene2-source]")?.textContent).toBe("scene2.sourceLabel(LifeOS|status:live)");
    for (const vision of [pairs[1]!, pairs[2]!]) {
      expect(vision.querySelector("[data-scene2-badge]")?.textContent).toBe("scene2.tagVision");
      expect(vision.querySelector("[data-scene2-source]")).toBeNull();
    }
  });
});

describe("Scene4Engineering", () => {
  it("shows the record sentence for three principles and a no-record cell for the fourth", () => {
    render(<Scene4Engineering t={t} ts={ts} lang="en" locale="en" studioOpen={false} />);
    const items = document.querySelectorAll("[data-scene4-principle]");
    expect(items).toHaveLength(4);
    expect(items[0]!.querySelector("[data-scene4-source]")?.getAttribute("data-scene4-source")).toBe("projects/lifeos");
    expect(items[1]!.querySelector("[data-scene4-source]")?.getAttribute("data-scene4-source")).toBe("projects/braavolabs");
    expect(items[3]!.querySelector("[data-scene4-tag]")?.getAttribute("data-scene4-tag")).toBe("none");
    expect(within(items[3] as HTMLElement).getByText("scene4.noRecord")).toBeTruthy();
    expect(within(items[3] as HTMLElement).getByText("scene4.tagNone")).toBeTruthy();
    expect(within(items[0] as HTMLElement).getByText("scene4.tagCapability")).toBeTruthy();
    // Same language as the page: nothing is marked.
    expect(items[0]!.querySelector("[lang]")).toBeNull();
  });

  it("marks record text that is not in the page language, and keeps it left-to-right on an RTL page", () => {
    const { unmount } = render(<Scene4Engineering t={t} ts={ts} lang="en" locale="de" studioOpen={false} />);
    const span = document.querySelector("[data-scene4-source] span[lang]");
    expect(span?.getAttribute("lang")).toBe("en");
    expect(span?.getAttribute("dir")).toBeNull();
    unmount();
    render(<Scene4Engineering t={t} ts={ts} lang="tr" locale="ar" studioOpen={false} />);
    const rtl = document.querySelector("[data-scene4-source] span[lang]");
    expect(rtl?.getAttribute("lang")).toBe("tr");
    expect(rtl?.getAttribute("dir")).toBe("ltr");
  });

  it("links to the studio when it is open and to transparency otherwise, under the locale prefix", () => {
    const { unmount } = render(<Scene4Engineering t={t} ts={ts} lang="tr" locale="en" studioOpen />);
    expect(document.querySelector('[data-scene4-link="studio"]')?.getAttribute("href")).toBe("/en/studio");
    expect(document.querySelector('[data-scene4-link="transparency"]')).toBeNull();
    unmount();
    render(<Scene4Engineering t={t} ts={ts} lang="tr" locale="tr" studioOpen={false} />);
    expect(document.querySelector('[data-scene4-link="transparency"]')?.getAttribute("href")).toBe("/transparency");
    expect(document.querySelector('[data-scene4-link="studio"]')).toBeNull();
    expect(document.querySelector('[data-scene4-link="operating-system"]')?.getAttribute("href")).toBe("/operating-system");
  });
});

describe("Scene6Trust", () => {
  it("cites only the sources each line rests on", () => {
    render(<Scene6Trust t={t} ts={ts} locale="en" />);
    const line = (id: string) => document.querySelector(`[data-scene6-line="${id}"]`) as HTMLElement;
    // Record and privacy page: both sources with a separator.
    expect(line("protection.lifeos").querySelector("[data-scene6-source]")?.getAttribute("data-scene6-source")).toBe("projects/lifeos");
    expect(line("protection.lifeos").querySelector("[data-scene6-privacy]")?.getAttribute("href")).toBe("/en/privacy/lifeos");
    expect(line("protection.lifeos").querySelector('[aria-hidden="true"]')).not.toBeNull();
    // Privacy page only.
    expect(line("protection.braavolabs").querySelector("[data-scene6-source]")).toBeNull();
    expect(line("protection.braavolabs").querySelector('[aria-hidden="true"]')).toBeNull();
    expect(line("control.lifeos").querySelector("[data-scene6-privacy]")).not.toBeNull();
    // Record only.
    expect(line("control.braavolabs").querySelector("[data-scene6-privacy]")).toBeNull();
    expect(line("control.braavolabs").querySelector("[data-scene6-source]")?.textContent).toBe("scene6.srcRecord");
    // Several products: names the rest of the portfolio, labelled as records.
    const others = line("protection.others");
    expect(others.querySelector("strong")?.textContent).toMatch(/\w+, \w+/);
    expect(others.querySelector("[data-scene6-source]")?.getAttribute("data-scene6-source")).toBe("projects");
    expect(others.querySelector("[data-scene6-source]")?.textContent).toBe("scene6.srcRecords");
  });

  it("lists every product with a translated status and quotes no result", () => {
    render(<Scene6Trust t={t} ts={ts} locale="tr" />);
    const stages = document.querySelectorAll("[data-scene6-stage]");
    expect(stages.length).toBeGreaterThan(3);
    for (const stage of stages) {
      expect(stage.textContent).toContain("status:");
    }
    expect(document.querySelector('[data-scene6-result="none"]')?.textContent).toBe("scene6.rows.result.body");
  });
});

describe("Scene5Lab", () => {
  it("fills 'what we did' from a note and says 'not written yet' for the other fields", () => {
    render(<Scene5Lab t={t} locale="en" />);
    const entry = document.querySelector('[data-scene5-entry="both"]') as HTMLElement;
    expect(entry.querySelector('[data-scene5-note-link="both"]')?.textContent).toBe("Title");
    expect(entry.querySelector('[data-scene5-field="did"] dd')?.textContent).toBe("Body");
    expect(entry.querySelector('[data-scene5-field="question"] dd')?.getAttribute("data-scene5-empty")).toBe("true");
    expect(entry.querySelector("[data-scene5-no-translation]")).toBeNull();
    expect(document.querySelector('[data-scene5-entry="an-article"]')).toBeNull();
  });

  it("labels text that exists only in the other language instead of inventing a translation", () => {
    render(<Scene5Lab t={t} locale="tr" />);
    const entry = document.querySelector('[data-scene5-entry="en-only"]') as HTMLElement;
    const notes = [...entry.querySelectorAll("[data-scene5-no-translation]")].map((n) => n.textContent);
    expect(notes).toEqual(["scene5.onlyEn(scene5.partTitle)", "scene5.onlyEn(scene5.partBody)"]);
    expect(entry.querySelector("[data-scene5-note-link]")?.getAttribute("lang")).toBe("en");
    const reverse = document.querySelector('[data-scene5-entry="tr-only"]') as HTMLElement;
    expect(reverse.querySelector("[data-scene5-no-translation]")).toBeNull();
  });

  it("shows an empty title marker and no link for a note with nothing written", () => {
    render(<Scene5Lab t={t} locale="en" />);
    const entry = document.querySelector('[data-scene5-entry="blank"]') as HTMLElement;
    expect(entry.querySelector("[data-scene5-note-link]")).toBeNull();
    expect(within(entry.querySelector("h3") as HTMLElement).getByText("scene5.empty")).toBeTruthy();
    expect(entry.querySelector("[data-scene5-no-translation]")).toBeNull();
    const tr = document.querySelector('[data-scene5-entry="tr-only"]') as HTMLElement;
    expect(tr.querySelector("[data-scene5-note-link]")?.getAttribute("lang")).toBe("tr");
  });
});

describe("ThemeControl", () => {
  it("offers the three choices in the page language and reports a valid selection", () => {
    render(<ThemeControl />);
    const select = screen.getByLabelText("Appearance") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["System", "Light", "Dark"]);
    expect(select.disabled).toBe(false);
    fireEvent.change(select, { target: { value: "dark" } });
    expect(theme.choose).toHaveBeenCalledWith("dark");
    expect(document.querySelector(".theme-control-symbol")).toBeNull();
  });

  it("shows a symbol per preference in compact mode and disables the select until ready", () => {
    const symbol = () => document.querySelector(".theme-control-symbol")?.textContent;
    theme.ready = false;
    const { rerender } = render(<ThemeControl compact />);
    expect(symbol()).toBe("◐");
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
    theme.preference = "light";
    rerender(<ThemeControl compact />);
    expect(symbol()).toBe("☼");
    theme.preference = "dark";
    rerender(<ThemeControl compact />);
    expect(symbol()).toBe("☾");
  });

  it("announces a session-only choice politely and ignores values outside the three", () => {
    theme.sessionOnly = true;
    render(<ThemeControl />);
    expect(screen.getByRole("status").textContent).toBe("This choice applies to this tab.");
    const select = screen.getByLabelText("Appearance") as HTMLSelectElement;
    const bogus = document.createElement("option");
    bogus.value = "sepia";
    select.append(bogus);
    fireEvent.change(select, { target: { value: "sepia" } });
    expect(theme.choose).not.toHaveBeenCalled();
  });
});
