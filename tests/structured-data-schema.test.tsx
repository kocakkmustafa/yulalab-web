import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { JsonLd, buildStructuredData, serializeJsonLd } from "@/components/common/JsonLd";
import { company } from "@/data/company";
import { productShowcase } from "@/data/product-showcase";
import { publicRegistry } from "@/data/public-registry";

type Node = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Local structural validator for the JSON-LD graph (WEB-025; no network, no new
 * dependency). It encodes the schema.org / Google SoftwareApplication
 * requirements that matter for rich results: name, applicationCategory from the
 * Google list, operatingSystem, absolute https URLs, Offer price as a numeric
 * string with an ISO-4217 currency, and a typed Organization with contactPoint.
 */
const CATEGORIES = new Set([
  "GameApplication", "SocialNetworkingApplication", "TravelApplication", "ShoppingApplication",
  "SportsApplication", "LifestyleApplication", "BusinessApplication", "DesignApplication",
  "DeveloperApplication", "DriverApplication", "EducationalApplication", "HealthApplication",
  "FinanceApplication", "SecurityApplication", "BrowserApplication", "CommunicationApplication",
  "DesktopEnhancementApplication", "EntertainmentApplication", "MultimediaApplication",
  "HomeApplication", "UtilitiesApplication", "ReferenceApplication", "MobileApplication",
]);
const isHttps = (value: unknown) => typeof value === "string" && /^https:\/\/[^\s"<>]+$/.test(value);

function validate(graph: Node[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const node of graph) {
    if (node["@id"]) {
      if (ids.has(node["@id"])) errors.push(`duplicate @id ${node["@id"]}`);
      ids.add(node["@id"]);
    }
  }
  const org = graph.find((n) => n["@type"] === "Organization");
  if (!org) errors.push("no Organization");
  else {
    for (const key of ["name", "url", "email", "logo"]) if (!org[key]) errors.push(`Organization.${key} missing`);
    if (!Array.isArray(org.contactPoint) || org.contactPoint.length === 0) errors.push("Organization.contactPoint missing");
    for (const cp of org.contactPoint ?? []) {
      if (cp["@type"] !== "ContactPoint" || !cp.contactType || !cp.email) errors.push("ContactPoint needs @type, contactType, email");
    }
  }
  if (!graph.some((n) => n["@type"] === "WebSite")) errors.push("no WebSite");
  for (const app of graph.filter((n) => n["@type"] === "SoftwareApplication")) {
    const where = `SoftwareApplication ${app.name}`;
    if (!app.name) errors.push(`${where}: name`);
    if (!CATEGORIES.has(app.applicationCategory)) errors.push(`${where}: applicationCategory ${app.applicationCategory}`);
    if (!app.operatingSystem) errors.push(`${where}: operatingSystem`);
    if (!isHttps(app.url)) errors.push(`${where}: url`);
    if (!isHttps(app.installUrl)) errors.push(`${where}: installUrl`);
    if (app.publisher?.["@id"] !== org?.["@id"]) errors.push(`${where}: publisher does not reference the Organization`);
    for (const offer of app.offers ?? []) {
      if (offer["@type"] !== "Offer") errors.push(`${where}: offer @type`);
      if (!/^\d+(\.\d{2})?$/.test(offer.price ?? "")) errors.push(`${where}: offer price ${offer.price}`);
      if (!/^[A-Z]{3}$/.test(offer.priceCurrency ?? "")) errors.push(`${where}: offer currency`);
      if (offer.availability !== "https://schema.org/InStock") errors.push(`${where}: offer availability`);
      if (offer.priceSpecification && !/^P\d+[MY]$/.test(offer.priceSpecification.billingDuration ?? "")) errors.push(`${where}: billingDuration`);
    }
  }
  return errors;
}

const graphAt = (iso: string) => buildStructuredData(new Date(iso))["@graph"] as Node[];
const apps = (graph: Node[]) => graph.filter((n) => n["@type"] === "SoftwareApplication");

describe("structured data schema (local validator)", () => {
  it.each(["2026-12-01T12:00:00Z", "2027-01-16T12:00:00Z", "2027-01-18T12:00:00Z", "2027-06-01T12:00:00Z"])("is valid at %s", (iso) => {
    expect(validate(graphAt(iso))).toEqual([]);
  });

  it("states a support contact point and the legal name \"Yula Lab\" (WEB-026, founder decision 2026-12-02)", () => {
    const org = graphAt("2026-12-01T12:00:00Z").find((n) => n["@type"] === "Organization")!;
    expect(org.contactPoint[0].email).toBe(company.contact.email);
    expect(org.legalName).toBe("Yula Lab");
    expect(org.legalName).toBe(company.legalName);
  });

  it("emits one SoftwareApplication per registered live or beta product, never research", () => {
    const expected = publicRegistry
      .filter((r) => (r.lifecycle === "live" || r.lifecycle === "beta") && r.surfaces.some((s) => s.status === "live" || s.status === "beta"))
      .map((r) => r.slug)
      .sort();
    const got = apps(graphAt("2026-12-01T12:00:00Z")).map((a) => a["@id"].replace(/^.*\/projects\/([a-z0-9-]+)#app$/, "$1")).sort();
    expect(got).toEqual(expected);
    for (const slug of got) expect(["gravita", "lissom", "jablab", "choreia"]).not.toContain(slug);
  });

  it("emits exactly three SoftwareApplication nodes: LifeOS, Braavolabs and Ostinato (id6794717868)", () => {
    const nodes = apps(graphAt("2026-12-01T12:00:00Z"));
    expect(nodes).toHaveLength(3);
    expect(nodes.map((a) => a.name).sort()).toEqual(["Braavolabs", "LifeOS", "Ostinato"]);
    expect(nodes.map((a) => a["@id"]).sort()).toEqual([
      "https://yulalab.com/projects/braavolabs#app",
      "https://yulalab.com/projects/lifeos#app",
      "https://yulalab.com/projects/ostinato#app",
    ]);
    const ostinato = nodes.find((a) => a.name === "Ostinato")!;
    expect(ostinato.installUrl).toBe("https://apps.apple.com/app/id6794717868");
    expect(ostinato.url).toBe("https://yulalab.com/projects/ostinato");
  });

  it("keeps the application nodes after the 2027-01-17 verification window lapses, and drops only the offers", () => {
    const before = apps(graphAt("2027-01-16T12:00:00Z"));
    const after = apps(graphAt("2027-06-01T12:00:00Z"));
    expect(after.map((a) => a.name)).toEqual(before.map((a) => a.name));
    expect(before.length).toBeGreaterThan(0);
    const lifeosBefore = before.find((a) => a.name === "LifeOS")!;
    expect(lifeosBefore.offers?.length).toBeGreaterThan(0);
    for (const app of after.filter((a) => registryHasLapsedSurface(a.name))) expect(app.offers).toBeUndefined();
  });

  it("offers only restate the displayed showcase prices and never invent one", () => {
    const lifeos = apps(graphAt("2026-12-01T12:00:00Z")).find((a) => a.name === "LifeOS")!;
    const prices = lifeos.offers.map((o: Node) => o.price);
    const shown = productShowcase.lifeos.price!;
    expect(prices).toContain(shown.monthly.USD.toFixed(2));
    expect(prices).toContain(shown.yearly!.USD.toFixed(2));
    expect(prices).toContain("0");
    for (const price of prices) expect(["0", shown.monthly.USD.toFixed(2), shown.yearly!.USD.toFixed(2)]).toContain(price);
  });

  it("links the store listing as installUrl and sameAs, and the product page as url", () => {
    const lifeos = apps(graphAt("2026-12-01T12:00:00Z")).find((a) => a.name === "LifeOS")!;
    expect(lifeos.installUrl).toMatch(/^https:\/\/apps\.apple\.com\//);
    expect(lifeos.sameAs).toEqual([lifeos.installUrl]);
    expect(lifeos.url).toBe("https://yulalab.com/projects/lifeos");
  });
});

describe("JSON-LD output escaping (DNT-GUV-08)", () => {
  it("escapes <, > and & so no string can close the script element", () => {
    const separators = String.fromCharCode(0x2028, 0x2029);
    const value = { a: "</script><script>alert(1)</script>", b: "x & y > z", c: separators };
    const out = serializeJsonLd(value);
    expect(out).not.toMatch(/[<>&]/);
    expect(out).not.toContain(String.fromCharCode(0x2028));
    expect(out).not.toContain(String.fromCharCode(0x2029));
    expect(JSON.parse(out)).toEqual(value);
  });

  it("the rendered script holds exactly one closing tag and parses back to the graph", () => {
    const html = renderToStaticMarkup(<JsonLd now={new Date("2026-12-01T12:00:00Z")} />);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const body = html.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
    expect(body).not.toMatch(/[<>]/);
    expect(JSON.parse(body)).toEqual(JSON.parse(JSON.stringify(buildStructuredData(new Date("2026-12-01T12:00:00Z")))));
  });
});

function registryHasLapsedSurface(name: string): boolean {
  const record = publicRegistry.find((r) => r.slug === name.toLowerCase());
  return Boolean(record?.surfaces.some((s) => s.expiresAt && s.expiresAt < "2027-06-01"));
}
