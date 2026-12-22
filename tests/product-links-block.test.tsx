// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProductLinksBlock } from "@/components/projects/ProductLinksBlock";
import { publicRegistry } from "@/data/public-registry";
import { validateRecord, visibleDeleteAccountUrl } from "@/lib/public-registry";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import type { ProductPublicRecord } from "@/lib/types";

vi.mock("@/i18n/navigation", () => ({
  Link: (props: ComponentProps<"a">) => <a {...props} />,
}));
afterEach(cleanup);

/**
 * WEB-072: the access links of a product page come from the registry record only. A delete-account link
 * exists only for a product that has both an address and a source for it; frozen Motion apps get none.
 */
const LABELS = { support: "Support", privacy: "Privacy", deleteAccount: "Delete account" };
const record = (slug: string) => publicRegistry.find((r) => r.slug === slug)!;
const base = (): ProductPublicRecord => ({ ...record("lifeos") });
// The library helper still dates the outside address (kept for other callers); the block no longer uses it.
const INSIDE = new Date("2026-12-10T12:00:00+03:00");
const LAST_DAY = new Date("2027-02-20T23:30:00+03:00");
const AFTER = new Date("2027-02-21T00:30:00+03:00");

describe("ProductLinksBlock", () => {
  it("shows support, privacy and delete-account from the record", () => {
    render(<ProductLinksBlock record={record("lifeos")} labels={LABELS} />);
    expect(screen.getByTestId("access-support").getAttribute("href")).toBe("/support#lifeos");
    expect(screen.getByTestId("access-privacy").getAttribute("href")).toBe("/privacy/lifeos");
    expect(screen.getByTestId("access-delete-account").getAttribute("href")).toBe("/delete-account/lifeos");
    expect(screen.getByTestId("access-delete-account").getAttribute("target")).toBeNull();
  });

  it("leads to the product's own questions, or to the plain support page when it has none (YL-028)", () => {
    const own: Record<string, string> = { lifeos: "/support#lifeos", braavolabs: "/support#braavolabs", ostinato: "/support#ostinato" };
    for (const entry of publicRegistry.filter((r) => r.supportUrl === "/support")) {
      const { unmount } = render(<ProductLinksBlock record={entry} labels={LABELS} />);
      expect(screen.getByTestId("access-support").getAttribute("href"), entry.slug).toBe(own[entry.slug] ?? "/support");
      unmount();
    }
  });

  it("points an outside delete-account address at the own-site 308 alias, in the same tab (WEB-180-B)", () => {
    render(<ProductLinksBlock record={record("braavolabs")} labels={LABELS} />);
    const link = screen.getByTestId("access-delete-account");
    expect(link.getAttribute("href")).toBe("/delete-account/braavolabs");
    expect(link.getAttribute("target")).toBeNull();
  });

  it("shows no delete-account link when the record has none, and invents none", () => {
    const { deleteAccountUrl: _url, deleteAccountSource: _source, ...rest } = base();
    void _url;
    void _source;
    render(<ProductLinksBlock record={rest} labels={LABELS} />);
    expect(screen.queryByTestId("access-delete-account")).toBeNull();
    expect(screen.getByTestId("access-support")).toBeTruthy();
  });

  it("renders the same block whatever the date: no clock decides the delete-account link", () => {
    const html = () => render(<ProductLinksBlock record={record("braavolabs")} labels={LABELS} />).container.innerHTML;
    const real = Date.now;
    try {
      const out = ["2026-12-10", "2027-01-19", "2027-01-20", "2031-06-01"].map((d) => {
        Date.now = () => new Date(`${d}T12:00:00+03:00`).getTime();
        const h = html();
        cleanup();
        return h;
      });
      expect(new Set(out).size).toBe(1);
      expect(out[0]).toContain('href="/delete-account/braavolabs"');
    } finally {
      Date.now = real;
    }
  });

  it("an outside address with no own-site alias is not shown", () => {
    render(<ProductLinksBlock record={{ ...record("lifeos"), deleteAccountUrl: "https://example.org/x" }} labels={LABELS} />);
    expect(screen.queryByTestId("access-delete-account")).toBeNull();
  });

  it("an own-site delete-account route does not lapse with a date", () => {
    render(<ProductLinksBlock record={record("lifeos")} labels={LABELS} />);
    expect(screen.getByTestId("access-delete-account").getAttribute("href")).toBe("/delete-account/lifeos");
  });

  it("renders nothing without a record", () => {
    const { container } = render(<ProductLinksBlock record={undefined} labels={LABELS} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("delete-account addresses in the public registry", () => {
  it("exist only for LifeOS, Braavolabs and Ostinato; the frozen Motion apps get no new field", () => {
    const withLink = publicRegistry.filter((r) => r.deleteAccountUrl !== undefined).map((r) => r.slug).sort();
    expect(withLink).toEqual(["braavolabs", "lifeos", "ostinato"]);
    for (const slug of ["gravita", "lissom", "jablab", "choreia"]) {
      expect(record(slug).deleteAccountUrl, slug).toBeUndefined();
      expect(record(slug).deleteAccountSource, slug).toBeUndefined();
    }
  });

  it("every address has a source and the whole registry still validates", () => {
    for (const r of publicRegistry.filter((x) => x.deleteAccountUrl !== undefined)) {
      expect(r.deleteAccountSource?.trim().length, `${r.slug} source`).toBeGreaterThan(0);
    }
    for (const r of publicRegistry) expect(validateRecord(r), r.slug).toEqual([]);
  });

  it("an own-site address points at a page that exists in this repository", () => {
    for (const r of publicRegistry) {
      const url = r.deleteAccountUrl;
      if (!url || !url.startsWith("/")) continue;
      const page = path.join(process.cwd(), "src", "app", "[locale]", ...url.split("/").filter(Boolean), "page.tsx");
      expect(fs.existsSync(page), `${r.slug}: ${page}`).toBe(true);
    }
  });

  it("the Braavolabs address is the one in the dated readback source", () => {
    const r = record("braavolabs");
    expect(r.deleteAccountSource).toContain("2026-12-04");
    expect(r.deleteAccountSource).toContain("https://www.braavolabs.com/legal/account-deletion");
  });

  it("the Braavolabs address carries the same dates as the web surface's readback", () => {
    const r = record("braavolabs");
    const web = r.surfaces.find((s) => s.kind === "web")!;
    expect(r.deleteAccountVerifiedAt).toBe(web.verifiedAt);
    expect(r.deleteAccountExpiresAt).toBe(web.expiresAt);
  });

  it("an outside address needs both dates; an own-site route needs none", () => {
    const outside = record("braavolabs");
    const { deleteAccountVerifiedAt: _v, ...noVerified } = outside;
    const { deleteAccountExpiresAt: _e, ...noExpires } = outside;
    void _v;
    void _e;
    expect(validateRecord(noVerified).join(" ")).toMatch(/deleteAccountVerifiedAt/);
    expect(validateRecord(noExpires).join(" ")).toMatch(/deleteAccountExpiresAt/);
    expect(validateRecord({ ...outside, deleteAccountExpiresAt: "2027-1-19" }).join(" ")).toMatch(/deleteAccountExpiresAt/);
    expect(validateRecord(record("lifeos"))).toEqual([]);
  });

  it("visibleDeleteAccountUrl: outside address only inside its window", () => {
    const r = record("braavolabs");
    expect(visibleDeleteAccountUrl(r, INSIDE)).toBe(r.deleteAccountUrl);
    expect(visibleDeleteAccountUrl(r, LAST_DAY)).toBe(r.deleteAccountUrl);
    expect(visibleDeleteAccountUrl(r, AFTER)).toBeUndefined();
    const { deleteAccountExpiresAt: _e, ...noExpires } = r;
    void _e;
    expect(visibleDeleteAccountUrl(noExpires, INSIDE)).toBeUndefined();
    expect(visibleDeleteAccountUrl(record("gravita"), INSIDE)).toBeUndefined();
  });

  it.each([
    ["javascript:alert(1)"],
    ["http://www.braavolabs.com/legal/account-deletion"],
    ["//evil.example/path"],
    ["relative/path"],
    [""],
    ["https://exa mple.com"],
  ])("validateRecord rejects the address %j", (url) => {
    const errors = validateRecord({ ...base(), deleteAccountUrl: url, deleteAccountSource: "src/app/x" });
    expect(errors.join(" ")).toMatch(/deleteAccountUrl/);
  });

  it("validateRecord rejects an address without a source, and a source without an address", () => {
    expect(validateRecord({ ...base(), deleteAccountSource: "   " }).join(" ")).toMatch(/missing deleteAccountSource/);
    const { deleteAccountUrl: _url, ...noUrl } = base();
    void _url;
    expect(validateRecord(noUrl).join(" ")).toMatch(/deleteAccountUrl/);
  });
});

describe("footer.navDeleteAccount in the fourteen catalogs", () => {
  it.each(SUPPORTED_LOCALES)("%s has a non-empty label", (locale) => {
    const messages = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as {
      footer: Record<string, string>;
    };
    expect(messages.footer.navDeleteAccount?.trim().length, locale).toBeGreaterThan(0);
    if (locale !== "en") expect(messages.footer.navDeleteAccount).not.toBe("Delete account");
  });
});
