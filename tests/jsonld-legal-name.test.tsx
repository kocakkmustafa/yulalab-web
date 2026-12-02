import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { JsonLd } from "@/components/common/JsonLd";

// WEB-116 PR-A2: the legal name "Yula Lab" (founder decision 2026-12-02, WEB-026 p1) is published in the
// Organization node, and adding that one property leaves the Burun Farkı record untouched.
type Node = Record<string, unknown> & { "@type"?: string; name?: string };

function graphAt(now: Date): Node[] {
  const html = renderToStaticMarkup(<JsonLd now={now} />);
  return JSON.parse(html.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, ""))["@graph"] as Node[];
}

// A day before the registry's earliest surface expiry: the record is still valid (same device as
// tests/jsonld-burunfarki.test.tsx), so the product nodes are emitted.
function validNow(): Date {
  const record = publicRegistry.find((r) => r.slug === "burunfarki");
  const earliest = Math.min(...(record?.surfaces ?? []).map((s) => Date.parse(s.expiresAt as string)));
  expect(Number.isFinite(earliest)).toBe(true);
  return new Date(earliest - 24 * 3600 * 1000);
}

describe("JSON-LD legal name (WEB-026 p1, WEB-116 PR-A2)", () => {
  it("states the legal name \"Yula Lab\" on the Organization, equal to company.legalName", () => {
    const org = graphAt(validNow()).find((n) => n["@type"] === "Organization")!;
    expect(org).toBeDefined();
    expect(org.legalName).toBe("Yula Lab");
    expect(org.legalName).toBe(company.legalName);
  });

  it("never publishes the old all-caps spelling anywhere in the graph", () => {
    expect(JSON.stringify(graphAt(validNow()))).not.toContain("YULA Lab");
  });

  it("keeps the REL-03 record: the postal address is the country only", () => {
    const org = graphAt(validNow()).find((n) => n["@type"] === "Organization")!;
    expect(org.address).toEqual({ "@type": "PostalAddress", addressCountry: "TR" });
  });

  it("leaves the Burun Farkı record unchanged: category, platform and web URL from the project data, no legalName", () => {
    const bf = projects.find((p) => p.slug === "burunfarki");
    const webUrl = bf?.links.find((l) => l.kind === "web")?.href;
    expect(webUrl).toBeTruthy();
    const node = graphAt(validNow()).find((n) => n.name === bf?.name && n["@type"] === "SoftwareApplication")!;
    expect(node).toBeDefined();
    expect(node.applicationCategory).toBe("SportsApplication");
    expect(node.operatingSystem).toBe("Web");
    expect(node.url).toBe(webUrl);
    expect(node).not.toHaveProperty("legalName");
  });

  it("puts legalName on the Organization only, never on a product or the website node", () => {
    const others = graphAt(validNow()).filter((n) => n["@type"] !== "Organization");
    expect(others.length).toBeGreaterThan(0);
    for (const node of others) expect(node).not.toHaveProperty("legalName");
  });
});
