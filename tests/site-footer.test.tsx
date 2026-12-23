// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Footer } from "@/components/layout/Footer";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { FOOTER_LEGAL_NAV, FOOTER_TRUST_NAV } from "@/components/layout/nav-config";

// Drop `prefetch` like the real Link does, so it never reaches the DOM.
vi.mock("@/i18n/navigation", () => ({
  Link: ({ prefetch: _prefetch, ...rest }: { prefetch?: boolean } & Record<string, unknown>) => <a {...rest} />,
}));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/components/layout/FooterWordmark", () => ({ FooterWordmark: () => <i data-testid="wordmark" /> }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2031-06-15T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Written out here on purpose: the component reads its labels from a table, so the expectation must not.
const EXPECTED_SOCIAL_LABEL: Record<string, string> = { x: "X", linkedin: "LinkedIn", instagram: "Instagram" };

const hrefs = (root: ParentNode) => Array.from(root.querySelectorAll("a")).map((a) => a.getAttribute("href"));

describe("Footer (WEB-075)", () => {
  it("links every project, every legal page and the static security file", () => {
    const { container } = render(<Footer studioEnabled={false} />);
    const all = hrefs(container);
    for (const p of projects) expect(all).toContain(`/projects/${p.slug}`);
    for (const l of FOOTER_LEGAL_NAV) expect(all).toContain(l.href);
    for (const t of FOOTER_TRUST_NAV) expect(all).toContain(t.href);
    expect(all).toContain("/contact");
    expect(all).toContain(`mailto:${company.contact.email}`);
  });

  it("has the way back to the choice in the legal list only while something is counted or measured (YL-079)", () => {
    const html = (env: Record<string, string>) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const { container, unmount } = render(<Footer studioEnabled={false} />);
      const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("[data-measurement-choice]"));
      const found = { markup: container.innerHTML, links: links.map((a) => [a.getAttribute("href"), a.textContent, a.closest("ul")?.innerHTML.includes("/privacy")]) };
      unmount();
      vi.unstubAllEnvs();
      return found;
    };
    const off = html({});
    expect(off.links).toEqual([]);
    expect(off.markup).not.toContain("opt-out");
    expect(html({ NEXT_PUBLIC_ATTRIBUTION_ENABLED: "0", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "true" }).markup).toBe(off.markup);
    for (const name of ["NEXT_PUBLIC_ATTRIBUTION_ENABLED", "NEXT_PUBLIC_FIELD_SPEED_ENABLED"]) {
      expect(html({ [name]: "1" }).links).toEqual([["/api/events/opt-out?lang=en", "Visit count and speed measurement", true]]);
    }
  });

  it("shows the studio link only when the studio is enabled", () => {
    const off = render(<Footer studioEnabled={false} />);
    expect(hrefs(off.container)).not.toContain("/studio");
    off.unmount();
    const on = render(<Footer studioEnabled />);
    expect(hrefs(on.container)).toContain("/studio");
  });

  it("opens social links in a new tab with rel=noreferrer and a proper-name label", () => {
    const { container } = render(<Footer studioEnabled={false} />);
    const external = Array.from(container.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'));
    expect(external.map((a) => a.getAttribute("href")).sort()).toEqual(Object.values(company.socials).sort());
    for (const a of external) expect(a.rel).toBe("noreferrer");
    const label = (href: string) => external.find((a) => a.getAttribute("href") === href)?.getAttribute("aria-label");
    for (const [key, href] of Object.entries(company.socials)) {
      expect(EXPECTED_SOCIAL_LABEL[key], `${key} has a literal expectation`).toBeDefined();
      expect(label(href), key).toBe(EXPECTED_SOCIAL_LABEL[key]);
    }
  });

  it("keeps the e-mail address whole in text with a break opportunity after the @", () => {
    const { container } = render(<Footer studioEnabled={false} />);
    const mail = container.querySelector<HTMLAnchorElement>('a[href^="mailto:"]') as HTMLAnchorElement;
    expect(mail.textContent).toBe(company.contact.email);
    expect(mail.querySelector("wbr")).not.toBeNull();
    expect(mail.firstChild?.textContent?.endsWith("@")).toBe(true);
  });

  it("prints the current year, the legal name and uses header labels for the doors entry", () => {
    const { container } = render(<Footer studioEnabled={false} />);
    expect(container.textContent).toContain("©2031 Yula Lab");
    expect(container.textContent).toContain(`${company.legalName}. footer.rights`);
    expect(container.textContent).toContain("header.doors");
    expect(container.querySelector('[data-testid="wordmark"]')).not.toBeNull();
  });

  it.each(["UTC", "Europe/Istanbul", "America/Los_Angeles", "Pacific/Kiritimati"])("changes the year at midnight in Istanbul on a machine in %s (YL-038b)", (zone) => {
    const machineZone = process.env.TZ;
    try {
      process.env.TZ = zone;
      const year = (now: string) => {
        vi.setSystemTime(new Date(now));
        const { container, unmount } = render(<Footer studioEnabled={false} />);
        const found = /©(\d+)/.exec(container.textContent ?? "")?.[1];
        unmount();
        return found;
      };
      expect([year("2026-12-31T20:59:59.999Z"), year("2026-12-31T21:00:00.000Z")]).toEqual(["2026", "2027"]);
    } finally {
      if (machineZone === undefined) delete process.env.TZ; else process.env.TZ = machineZone;
    }
  });
});
