import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/data/projects", () => ({ projects: [
  { slug: "fresh", name: "Fresh", primaryCtaKind: "web", links: [{ kind: "web", href: "https://fresh.example/" }], short: { en: "Fresh app" } },
  { slug: "expired", name: "Expired", links: [{ kind: "web", href: "https://expired.example/" }], short: { en: "Old app" } },
  { slug: "research", name: "Research", links: [{ kind: "web", href: "https://research.example/" }], short: { en: "Research" } },
] }));
vi.mock("@/data/public-registry", () => ({ publicRegistry: [
  { slug: "fresh", lifecycle: "live", surfaces: [{ url: "https://fresh.example", status: "live", expiresAt: "2026-10-20" }] },
  { slug: "expired", lifecycle: "live", surfaces: [{ url: "https://expired.example", status: "live", expiresAt: "2026-10-18" }] },
  { slug: "research", lifecycle: "research", surfaces: [{ url: "https://research.example", status: "live", expiresAt: "2026-10-20" }] },
] }));

import { JsonLd } from "@/components/common/JsonLd";

describe("structured publication claims", () => {
  const graph = () => JSON.parse(renderToStaticMarkup(<JsonLd now={new Date("2026-10-19T12:00:00Z")} />).replace(/^<script[^>]*>/, "").replace(/<\/script>$/, ""))["@graph"];
  // WEB-025: a registered live listing is a standing fact, so a lapsed
  // verification window no longer drops the application node (it used to vanish
  // silently); research products without a live surface still never appear.
  it("keeps registered live applications, including one whose confirmation lapsed, and excludes research", () => {
    expect(graph().filter((node: Record<string, unknown>) => node["@type"] === "SoftwareApplication").map((node: { name: string }) => node.name)).toEqual(["Fresh", "Expired"]);
  });
  it("does not publish an unverified free USD offer", () => {
    expect(JSON.stringify(graph())).not.toMatch(/"offers"|"price"|"priceCurrency"/);
  });
  it("still emits the application node after the next date boundary, next to Organization and WebSite", () => {
    const value = renderToStaticMarkup(<JsonLd now={new Date("2026-10-21T12:00:00Z")} />);
    expect(value).toContain("SoftwareApplication");
    expect(value).toContain("Organization");
    expect(value).toContain("WebSite");
  });
});
