// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProductLinksBlock } from "@/components/projects/ProductLinksBlock";
import { publicRegistry } from "@/data/public-registry";
import { validateRecord } from "@/lib/public-registry";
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

describe("ProductLinksBlock", () => {
  it("shows support, privacy and delete-account from the record", () => {
    render(<ProductLinksBlock record={record("lifeos")} labels={LABELS} />);
    expect(screen.getByTestId("access-support").getAttribute("href")).toBe("/support");
    expect(screen.getByTestId("access-privacy").getAttribute("href")).toBe("/privacy/lifeos");
    expect(screen.getByTestId("access-delete-account").getAttribute("href")).toBe("/delete-account/lifeos");
    expect(screen.getByTestId("access-delete-account").getAttribute("target")).toBeNull();
  });

  it("opens an outside delete-account address in a new tab without leaking the opener", () => {
    render(<ProductLinksBlock record={record("braavolabs")} labels={LABELS} />);
    const link = screen.getByTestId("access-delete-account");
    expect(link.getAttribute("href")).toBe("https://www.braavolabs.com/legal/account-deletion");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows no delete-account link when the record has none, and invents none", () => {
    const { deleteAccountUrl: _url, deleteAccountSource: _source, ...rest } = base();
    void _url;
    void _source;
    render(<ProductLinksBlock record={rest} labels={LABELS} />);
    expect(screen.queryByTestId("access-delete-account")).toBeNull();
    expect(screen.getByTestId("access-support")).toBeTruthy();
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
