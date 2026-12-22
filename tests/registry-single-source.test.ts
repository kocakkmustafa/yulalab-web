import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { siteDate } from "@/lib/public-registry";

// YL-022 slice c: "one record, one truth". The registry (src/data/public-registry.ts)
// is the source; every other place that restates a fact from it must fail loudly
// when it drifts. Already guarded elsewhere and NOT repeated here:
//   - card status / primary button / store host / research has no store link
//     (product-cards-all-locales.test.ts, hand table);
//   - appstore/playstore link in ProjectConfig equals the surface URL, slug sets match
//     (registry-projectconfig-sync.test.ts);
//   - committed public/portfolio-registry.json equals the export of the source
//     (registry-export-withheld.test.ts + `pnpm verify:claims`);
//   - earliest expiry pinned in docs/operations/registry-expiry.md (registry-expiry-doc.test.ts).
// What this file adds: README table, the reverse direction of the store-link sync,
// support/privacy/delete-account routes and mail, and the "a date alone is not
// evidence" rule.
const ROOT = join(__dirname, "..");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");

describe("README product table follows the registry", () => {
  const rows = readme
    .split("\n")
    .filter((l) => /^\| `[a-z0-9-]+`\s*\|/.test(l))
    .map((l) => l.split("|").map((c) => c.trim()))
    .map((c) => ({ slug: c[1].replaceAll("`", ""), status: c[3] }));

  it("has exactly one row per registry record", () => {
    expect(rows.map((r) => r.slug).sort()).toEqual(publicRegistry.map((r) => r.slug).sort());
  });

  it.each(publicRegistry.map((r) => [r.slug, r] as const))("%s: README status matches the lifecycle and store surface", (slug, record) => {
    const row = rows.find((r) => r.slug === slug)!;
    const word = { live: /^Live\b/, beta: /^Beta\b/, research: /^Coming soon\b/ }[record.lifecycle as "live" | "beta" | "research"];
    expect(word, `${slug}: no README wording known for lifecycle ${record.lifecycle}`).toBeTruthy();
    expect(row.status, `${slug}: README says "${row.status}", registry says ${record.lifecycle}`).toMatch(word);
    const hasLiveIos = record.surfaces.some((s) => s.kind === "ios" && s.status === "live");
    if (/App Store/.test(row.status)) expect(hasLiveIos, `${slug}: README names the App Store, registry has no live ios surface`).toBe(true);
  });
});

describe("store links: registry surface and ProjectConfig agree in both directions", () => {
  const KIND = { ios: "appstore", android: "playstore" } as const;
  const HOST = { ios: "apps.apple.com", android: "play.google.com" } as const;

  it.each(publicRegistry.map((r) => [r.slug, r] as const))("%s", (slug, record) => {
    const project = projects.find((p) => p.slug === slug)!;
    for (const kind of ["ios", "android"] as const) {
      const surface = record.surfaces.find((s) => s.kind === kind);
      const link = project.links.find((l) => l.kind === KIND[kind]);
      if (surface?.status === "live" && surface.url) {
        expect(new URL(surface.url).host, `${slug} ${kind} host`).toBe(HOST[kind]);
        expect(link?.href, `${slug}: live ${kind} surface has no ${KIND[kind]} link in ProjectConfig`).toBe(surface.url);
      } else {
        // not live (or no address): no button may point at a store
        expect(link?.href ?? null, `${slug}: ${KIND[kind]} link without a live ${kind} surface`).toBeNull();
      }
    }
  });
});

describe("support, privacy and delete-account links resolve to real routes and one mailbox", () => {
  const route = (path: string) => join(ROOT, "src/app/[locale]", ...path.split("/").filter(Boolean));

  it.each(publicRegistry.map((r) => [r.slug, r] as const))("%s", (slug, record) => {
    for (const [field, url] of [
      ["supportUrl", record.supportUrl],
      ["privacyUrl", record.privacyUrl],
      ["deleteAccountUrl", record.deleteAccountUrl],
    ] as const) {
      if (!url || !url.startsWith("/")) continue; // outside https address: dated window, checked by validateRecord
      expect(existsSync(join(route(url), "page.tsx")), `${slug}.${field} ${url} has no page under src/app/[locale]`).toBe(true);
    }
  });

  it("every ProjectConfig names the same support mailbox as the support page", () => {
    const supportPage = readFileSync(join(ROOT, "src/app/[locale]/support/page.tsx"), "utf8");
    expect(projects.filter((p) => p.contactEmail).length, "contactEmail fields vanished; the check would pass empty").toBeGreaterThanOrEqual(2);
    for (const p of projects) {
      if (!p.contactEmail) continue;
      expect(supportPage, `${p.slug}: contactEmail ${p.contactEmail} is not on the support page`).toContain(p.contactEmail);
    }
  });
});

describe("scripts/release/store-manifest.json restates the registry's store rows", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "scripts/release/store-manifest.json"), "utf8")) as {
    entries: { product: string; surface: string; url: string; verifiedAt: string; expiresAt: string }[];
  };
  const appId = (u: string) => u.match(/id\d+/)?.[0];

  it("every manifest row has a registry surface with the same store id and the same dates", () => {
    for (const e of manifest.entries) {
      const surface = publicRegistry.find((r) => r.slug === e.product)?.surfaces.find((x) => x.kind === e.surface);
      expect(surface, `${e.product}/${e.surface}: no such registry surface`).toBeTruthy();
      expect(appId(e.url), `${e.product}/${e.surface} store id`).toBe(appId(surface!.url));
      expect([e.verifiedAt, e.expiresAt], `${e.product}/${e.surface} dates differ from the registry`).toEqual([surface!.verifiedAt, surface!.expiresAt]);
    }
  });

  it("every live registry surface has a manifest row", () => {
    for (const r of publicRegistry)
      for (const s of r.surfaces.filter((x) => x.status === "live"))
        expect(manifest.entries.some((e) => e.product === r.slug && e.surface === s.kind), `${r.slug}/${s.kind} missing in manifest`).toBe(true);
  });
});

describe("a date alone is not evidence (WEB-195/214/228, roadmap §9 YL-022)", () => {
  // Largest verification window in the registry at 2026-12-22 (store/claim rows are 60
  // days, the web surface and delete-account link 46). A longer window means the end
  // date was moved without a new check.
  const MAX_WINDOW_DAYS = 60;
  const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
  const today = siteDate(new Date());

  type Dated = { label: string; verifiedAt: string; expiresAt: string; evidence: string[] };
  const dated: Dated[] = publicRegistry.flatMap((r) => [
    ...r.surfaces
      .filter((s) => s.verifiedAt && s.expiresAt) // includes the coming-soon android row: its 404 readback is dated evidence too
      .map((s) => ({ label: `${r.slug}/${s.kind}`, verifiedAt: s.verifiedAt, expiresAt: s.expiresAt, evidence: [s.source] })),
    ...r.claims.map((c) => ({
      label: `${r.slug}/${c.id}`,
      verifiedAt: c.verifiedAt,
      expiresAt: c.expiresAt,
      evidence: [c.buildOrCommit ?? "", c.source],
    })),
    ...(r.deleteAccountVerifiedAt && r.deleteAccountExpiresAt
      ? [{ label: `${r.slug}/deleteAccount`, verifiedAt: r.deleteAccountVerifiedAt, expiresAt: r.deleteAccountExpiresAt, evidence: [r.deleteAccountSource ?? ""] }]
      : []),
  ]);

  it("finds every dated entry (guards the collector itself)", () => {
    // 5 dated surfaces (braavolabs web+ios, lifeos ios+android, ostinato ios),
    // 4 claims, 1 delete-account link
    expect(dated).toHaveLength(10);
  });

  it.each(dated.map((d) => [d.label, d] as const))("%s: window is bounded and the evidence cites the verification day", (_l, d) => {
    expect(d.verifiedAt <= today, `${d.label}: verifiedAt ${d.verifiedAt} is in the future`).toBe(true);
    expect(d.expiresAt > d.verifiedAt, `${d.label}: expiresAt must be after verifiedAt`).toBe(true);
    expect(days(d.verifiedAt, d.expiresAt), `${d.label}: window longer than ${MAX_WINDOW_DAYS} days; expiresAt was extended without a new check`).toBeLessThanOrEqual(MAX_WINDOW_DAYS);
    // Moving verifiedAt forward must come with new evidence text: the readback or
    // build the entry points at has to carry that same day.
    expect(
      d.evidence.some((e) => e.includes(d.verifiedAt)),
      `${d.label}: verifiedAt ${d.verifiedAt} is not named in its source/buildOrCommit; a date moved without new evidence`,
    ).toBe(true);
  });

  it("registry updatedAt is not older than any date it carries", () => {
    for (const r of publicRegistry) {
      const latest = [...dated.filter((d) => d.label.startsWith(`${r.slug}/`)).map((d) => d.verifiedAt)].sort().pop();
      if (latest) expect(r.updatedAt >= latest, `${r.slug}: updatedAt ${r.updatedAt} < verifiedAt ${latest}`).toBe(true);
    }
  });
});
