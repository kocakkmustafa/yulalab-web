// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Footer } from "@/components/layout/Footer";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { FOOTER_LEGAL_NAV, FOOTER_TRUST_NAV } from "@/components/layout/nav-config";

vi.mock("@/i18n/navigation", () => ({ Link: "a" }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));
vi.mock("@/components/layout/FooterWordmark", () => ({ FooterWordmark: () => <i data-testid="wordmark" /> }));

afterEach(cleanup);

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
    for (const a of external) {
      expect(a.rel).toBe("noreferrer");
      expect(["X", "LinkedIn", "Instagram"]).toContain(a.getAttribute("aria-label"));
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
    expect(container.textContent).toContain(`©${new Date().getFullYear()} Yula Lab`);
    expect(container.textContent).toContain(`${company.legalName}. footer.rights`);
    expect(container.textContent).toContain("header.doors");
    expect(container.querySelector('[data-testid="wordmark"]')).not.toBeNull();
  });
});
